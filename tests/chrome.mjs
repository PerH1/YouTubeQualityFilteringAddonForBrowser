import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve, join} from 'node:path';
import {pathToFileURL} from 'node:url';

const playwright = process.env.YQF_PLAYWRIGHT_PATH
  ? await import(pathToFileURL(process.env.YQF_PLAYWRIGHT_PATH))
  : await import('playwright');
const profile = await mkdtemp(join(tmpdir(), 'yqf-chrome-'));
const root = resolve(import.meta.dirname, '..');
const context = await playwright.chromium.launchPersistentContext(profile, {
  channel: 'chromium', headless: true,
  args: ['--disable-extensions-except=' + root, '--load-extension=' + root]
});

const home = 'https://www.youtube.com/';
const card = (tag, id, channel, title, handle) =>
  '<' + tag + ' id="card-' + id + '"><div id="details"><a id="video-title" href="/watch?v=' + id + '">' +
  title + '</a><ytd-channel-name><a href="/@' + handle + '">' + channel + '</a></ytd-channel-name></div></' + tag + '>';
const shell = html => '<!doctype html><style>body{display:block;color:black} ytd-rich-item-renderer,ytd-video-renderer,ytd-compact-video-renderer{display:block;min-height:44px}</style>' + html;
const wait = (page, selector) => page.locator(selector).first().waitFor({state: 'attached', timeout: 20000});
const hidden = async (page, id) => {
  await wait(page, '#card-' + id + '.yqf-hide');
  assert.equal(await page.locator('#card-' + id).isVisible(), false);
};

try {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const origin = new URL(worker.url()).origin.replace('null', 'chrome-extension://' + new URL(worker.url()).hostname);
  console.log('Tilläggets ursprung:', origin);
  const popup = await context.newPage();
  await popup.goto(origin + '/popup.html');
  await popup.getByText('Filtret är aktivt').waitFor();
  const page = await context.newPage();

  if (process.env.YQF_TEST_LIVE) {
    await page.goto(home + 'results?search_query=SVT+Nyhetskoll', {waitUntil: 'domcontentloaded'});
    try { await wait(page, '.yqf-hide,.yqf-bar'); }
    catch (error) {
      console.log('YouTube live:', page.url(), await page.title(), (await page.locator('body').innerText()).slice(0, 360));
      throw error;
    }
    console.log('YouTube live:', await page.title(), await page.locator('.yqf-hide').count(), 'dolda kort');
  }

  await context.route(home + '**', async route => {
    const url = new URL(route.request().url());
    const html = url.pathname === '/watch' ? JSON.stringify({videoDetails: {
      videoId: url.searchParams.get('v'), title: 'Solen är en stjärna', author: 'Kanal',
      channelId: 'UC1234567890123456789012', shortDescription: 'Solen ger oss ljus.'
    }}) : shell('<ytd-browse page-subtype="home"><ytd-rich-grid-renderer style="--ytd-rich-grid-items-per-row:3"><div id="contents">' +
      card('ytd-rich-item-renderer', 'abcdefghijk', 'SVT Nyheter', 'Nyheter', 'svt') +
      card('ytd-rich-item-renderer', 'bbcdefghijk', 'NASA', 'Astronomi i praktiken', 'NASA') +
      card('ytd-rich-item-renderer', 'cbcdefghijk', 'Film', 'AI-genererad animation i undervisningen', 'film') +
      '</div></ytd-rich-grid-renderer></ytd-browse>');
    await route.fulfill({contentType: 'text/html', body: html});
  });
  await page.goto(home);
  await hidden(page, 'abcdefghijk');
  await popup.getByText('Import, export och återställning').click();
  const logged = await popup.evaluate(async () => {
    for (let attempt = 0; attempt < 50; attempt++) {
      const {filterLog} = await chrome.storage.local.get('filterLog');
      if (filterLog?.abcdefghijk?.reason === 'Blockerad kanal') return true;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return false;
  });
  assert.ok(logged);
  const [exported] = await Promise.all([
    popup.waitForEvent('download'),
    popup.getByRole('button', {name: 'Exportera dolda videor för AdGuard'}).click()
  ]);
  const filter = await readFile(await exported.path(), 'utf8');
  const rule = filter.split('\n').find(line => line.startsWith('youtube.com##'));
  assert.ok(rule, 'Förväntade en videoregel i ' + exported.suggestedFilename() + '. Läsdata: ' + JSON.stringify(filter));
  const selection = rule.split('##')[1];
  assert.equal(await page.locator(selection).count(), 1);
  assert.equal(await page.locator(selection).getAttribute('id'), 'card-abcdefghijk');
  await page.setViewportSize({width: 2400, height: 900});
  const homeColumns = () => page.locator('ytd-rich-grid-renderer').evaluate(node =>
    getComputedStyle(node).getPropertyValue('--ytd-rich-grid-items-per-row').trim());
  assert.equal(await homeColumns(), '6');
  const columnPicker = popup.getByLabel('Videor per rad på startsidan');
  for (const [choice, expected] of [['8', '8'], ['2', '2'], ['youtube', '3'], ['auto', '6'], ['5', '5']]) {
    await columnPicker.selectOption(choice);
    await page.waitForFunction(count =>
      getComputedStyle(document.querySelector('ytd-rich-grid-renderer')).getPropertyValue('--ytd-rich-grid-items-per-row').trim() === count,
    expected);
  }
  await popup.reload();
  await popup.waitForFunction(() => document.getElementById('homeColumns').value === '5');
  await wait(page, '#card-bbcdefghijk.yqf-priority');
  assert.ok(await page.locator('#card-bbcdefghijk .yqf-trusted').isVisible());
  assert.ok(await page.locator('#card-cbcdefghijk').isVisible());
  await worker.evaluate(() => chrome.storage.local.set({'channelRatings': {
    'handle:@film': {score: 20, reason: 'Testbetyg', videoId: 'gbcdefghijk', at: Date.now()}
  }}));
  await hidden(page, 'cbcdefghijk');
  await page.evaluate(html => document.body.insertAdjacentHTML('beforeend', html),
    card('ytd-video-renderer', 'hbcdefghijk', 'Film', 'En annan video från samma kanal', 'film'));
  await hidden(page, 'hbcdefghijk');
  await worker.evaluate(() => chrome.storage.local.remove('channelRatings'));
  await page.locator('#card-cbcdefghijk').waitFor({state: 'visible'});
  await page.evaluate(html => document.body.insertAdjacentHTML('beforeend', html),
    card('ytd-video-renderer', 'dbcdefghijk', 'AftonbladetTV', 'Historien', 'aftonbladettv') +
    card('ytd-compact-video-renderer', 'ebcdefghijk', 'Dagens Nyheter', 'Kultur', 'DagensNyheterDN'));
  await hidden(page, 'dbcdefghijk');
  await hidden(page, 'ebcdefghijk');

  await popup.getByRole('checkbox', {name: 'Dölj Shorts'}).check();
  await page.evaluate(() => {
    history.pushState({}, '', '/shorts/fbcdefghijk');
    document.body.insertAdjacentHTML('beforeend', '<ytd-reel-video-renderer is-active><div id="video-title">Kort video</div></ytd-reel-video-renderer>');
    document.dispatchEvent(new Event('yt-navigate-finish'));
  });
  await wait(page, '.yqf-reel-hide');
  assert.equal(await homeColumns(), '3');
  await popup.getByRole('button', {name: 'Visa filtrerade i 10 minuter'}).click();
  await page.locator('.yqf-reel-hide').waitFor({state: 'detached'});
  await hidden(page, 'abcdefghijk');
  await popup.getByRole('button', {name: 'Dölj filtrerade igen'}).click();
  await wait(page, '.yqf-reel-hide');

  await popup.getByText('Faktakontroll', {exact: true}).first().click();
  await popup.getByRole('checkbox', {name: 'Aktivera faktakontroll'}).check();
  const quality = 'Öppna kvalitetsbedömning och kanalåtgärder';
  await page.locator('#card-cbcdefghijk').getByRole('button', {name: quality}).click();
  await page.getByLabel('Konkret påstående').fill('Ett påstående som har granskats');
  await page.getByRole('textbox', {name: 'HTTPS-länk till granskad källa'}).fill('https://example.org/granskning');
  await page.getByRole('button', {name: 'Bekräfta källgranskad felaktighet'}).click();
  await hidden(page, 'cbcdefghijk');
  await page.getByRole('button', {name: 'Stäng', exact: true}).click();
  await page.locator('#card-bbcdefghijk').getByRole('button', {name: quality}).click();
  await page.getByRole('button', {name: 'Blockera kanalen'}).click();
  await hidden(page, 'bbcdefghijk');
  await popup.getByRole('checkbox', {name: 'Aktivera tillägget'}).uncheck();
  await page.locator('.yqf-hide').first().waitFor({state: 'detached'});
  assert.ok(await page.locator('#card-abcdefghijk').isVisible());
  console.log('Chrome: startkort, dynamisk sökning, rekommendationer, Shorts, faktadom, kanalåtgärd och avstängning godkända.');

  if (process.env.YQF_TEST_OLLAMA) {
    const cdp = await context.newCDPSession(popup);
    await cdp.send('Browser.setPermission', {
      permission: {name: 'local-network-access'}, setting: 'granted', origin
    }).catch(() => {});
    await popup.getByText('Lokal AI med Ollama', {exact: true}).click();
    await popup.getByRole('checkbox', {name: 'Aktivera tillägget'}).check();
    await popup.getByRole('checkbox', {name: 'Analysera med Ollama'}).check();
    const model = process.env.YQF_TEST_OLLAMA;
    try { await popup.locator('#model option').filter({hasText: model}).waitFor({state: 'attached', timeout: 10000}); }
    catch (error) {
      console.log('Ollama i kontrollpanelen:', await popup.locator('#status').textContent(),
        await worker.evaluate(() => chrome.permissions.getAll()));
      throw error;
    }
    await popup.locator('#model').selectOption(model);
    await page.evaluate(() => {
      history.pushState({}, '', '/watch?v=gbcdefghijk');
      document.body.replaceChildren();
      document.body.insertAdjacentHTML('beforeend', '<ytd-watch-metadata><h1>Solen är en stjärna</h1></ytd-watch-metadata><ytd-transcript-segment-renderer><span class="segment-text">Solen är en stjärna.</span></ytd-transcript-segment-renderer>');
      document.dispatchEvent(new Event('yt-navigate-finish'));
    });
    await page.getByRole('button', {name: quality}).click();
    const analyzeButton = page.getByRole('button', {name: 'Analysera med Ollama'});
    await analyzeButton.click();
    await page.getByText(/AI-bedömningen är klar efter|Visar en sparad AI-bedömning/).waitFor({timeout: 95000});
    await page.getByText('Underlag med tillgänglig transkription.').waitFor();
    const before = await worker.evaluate(async () => (await chrome.storage.local.get('aiCache')).aiCache);
    await analyzeButton.click();
    await page.getByText('Visar en sparad AI-bedömning.').waitFor({timeout: 10000});
    const after = await worker.evaluate(async () => (await chrome.storage.local.get('aiCache')).aiCache);
    assert.deepEqual(after, before);
    console.log('Ollama i Chrome: transkription, modellanalys och återanvänd cache för samma underlag.');
  }
} finally {
  await context.close();
  await rm(profile, {recursive: true, force: true, maxRetries: 3});
}
