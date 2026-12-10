import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import '../core.js';
import {analyze, evidenceUrl, models, searchClaims} from '../analysis.js';

const {settings, assess, grade, videoFromUrl, repeatKey} = globalThis.YQF;

test('Antal videor per rad sparas och respekterar den gamla inställningen', () => {
  assert.equal(settings({compactHome: false}).homeColumns, 'youtube');
  assert.equal(settings({compactHome: true}).homeColumns, 'auto');
  assert.equal(settings({compactHome: false, homeColumns: 8}).homeColumns, 8);
  assert.equal(settings({homeColumns: 100}).homeColumns, 'auto');
  assert.equal(settings({homeColumns: '6'}).homeColumns, 'auto');
});

test('Manifest V3, refererade filer och minsta grundbehörighet', async () => {
  const manifest = JSON.parse(await readFile('manifest.json', 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, ['storage']);
  assert.deepEqual(manifest.content_scripts[0].matches, ['https://www.youtube.com/*']);
  for (const file of [manifest.background.service_worker, manifest.action.default_popup,
    ...manifest.content_scripts[0].js, ...manifest.content_scripts[0].css]) await readFile(file);
});

test('Blockerar standardnamn, alternativa namn och verifierade kanal-ID', () => {
  const config = settings({trusted: ['@tv4']});
  for (const channel of ['Sveriges Television', 'SVT', ' SVT   Nyheter ', 'SVT Sport', 'SVT Play',
    'TV4', 'Tv4-nyheterna', 'TV4Nyheterna', 'TV4 Play', 'Nyhetsmorgon', 'Aftonbladet', 'Aftonbladet TV',
    'Dagens Nyheter', 'DN', 'SVT Nyhetskoll']) {
    assert.equal(assess({channel, channelUrl: '/@tv4'}, config).hard, true, channel);
    assert.equal(assess({channel}, config).hard, true, channel);
  }
  for (const channelId of ['UCG-Et3jfinzlQql4uEYjAVw', 'UCAKwqVkGkGvvCpx5sLxh5tA', 'UCORLbI_fwmG7hxurck_WmIg',
    'UC7QxZdogxV1gloaOBO02wiw', 'UCyRDvl5au7MCMmu6iFUHAPw', 'UCvKaCKM0F5NE8K88bKcyklQ', 'UCJXfbDrhFskU3ImODCaWr1A']) {
    assert.equal(assess({channelId, channel: 'Nytt kanalnamn'}, config).hard, true, channelId);
  }
  assert.equal(assess({channelUrl: '/@dagensnyheterdn'}, config).hard, true);
  assert.equal(assess({channel: 'SVT'}, settings({blocked: []})).hidden, '');
});

test('Legitima rubriker och källor utlöser inga dolda videor', () => {
  const subjects = [
    {title: 'SVT intervjuas om sin nya dokumentär', channel: 'Oberoende filmskapare'},
    {title: 'AI-genererad animation för matematikundervisning', channel: 'Lärare i matematik'},
    {title: 'XYZ ABC DEF GHI JKL???', channel: 'DN Musik'},
    {title: 'A new image from Webb', channel: 'NASA', channelUrl: '/@NASA'},
    {title: 'Fullständig rapport från församlingens möte 12', channel: 'Föreningen', repeats: 5, burst: 5},
    {title: 'You won’t believe the view!!!', channel: 'Vandraren'}
  ];
  for (const video of subjects) assert.equal(assess(video, settings()).hidden, '', video.title);
  assert.equal(assess({title: 'Mars', channel: 'NASA', channelUrl: '/@fakeNASA', verified: true}, settings()).trusted, false);
  assert.equal(assess({title: 'Mars', channelUrl: '/@NASA'}, settings()).trusted, true);
});

test('Flera signaler, reglage, osäkerhet och poänggränser', () => {
  const video = {title: "YOU WON'T BELIEVE WHAT HAPPENS NEXT!!!", repeats: 4, burst: 5};
  assert.ok(assess(video, settings()).hidden);
  assert.equal(assess(video, settings({threshold: 0})).hidden, '');
  assert.equal(assess(video, settings({clickbait: false, aiSpam: false})).hidden, '');
  assert.equal(assess({title: 'Simulering', ai: {risk: 100, reason: 'Misstänkt'}}, settings()).hidden, '');
  assert.equal(assess({}, settings()).status, 'Ej analyserad');
  assert.equal(assess({...video, shorts: true}, settings({hideShorts: true})).hidden, 'Shorts är dolda');
  assert.equal(grade(80), 'Hög trovärdighet');
  assert.equal(grade(60), 'Normal kvalitet');
  assert.equal(grade(40), 'Osäker kvalitet');
  assert.equal(grade(20), 'Misstänkt låg kvalitet');
  assert.equal(grade(19), 'Mycket låg kvalitet');
  assert.equal(repeatKey('Fem vanliga förklaringar till resultat nummer 23'), repeatKey('Fem vanliga förklaringar till resultat nummer 12'));
  assert.deepEqual(videoFromUrl('/shorts/abcdefghijk'), {id: 'abcdefghijk', shorts: true});
  assert.equal(videoFromUrl('https://example.com/watch?v=abcdefghijk'), null);
});

test('Faktastatus kräver separat källgranskning och kan blockera en vitlistad källa', () => {
  const video = {title: 'Mars', channelUrl: '/@NASA', verdict: {status: 'false'}};
  assert.equal(assess(video, settings()).hidden, '');
  assert.equal(assess(video, settings({factCheck: true})).status, 'Källgranskat felaktigt');
  assert.ok(assess(video, settings({factCheck: true})).hidden);
  assert.equal(assess(video, settings({factCheck: true, blockFalse: false})).hidden, '');
  assert.equal(assess({...video, verdict: {status: 'uncertain'}}, settings({factCheck: true})).status, 'Osäkra påståenden');
});

test('En AI-bedömning kan filtrera andra videor med samma verifierbara kanalidentitet', () => {
  const {channelRating, channelIdentities, compile} = globalThis.YQF;
  assert.equal(channelRating({risk: 69, reason: 'Osäkert'}, 'abcdefghijk'), null);
  assert.equal(channelRating({risk: 10, aiDisclosure: 'Video skapad med AI'}, 'abcdefghijk').score, 39);
  const rating = channelRating({risk: 80, reason: 'Vilseledande material'}, 'abcdefghijk');
  const channelId = 'UC1234567890123456789012';
  const tokens = channelIdentities([channelId, 'https://www.youtube.com/@kanalen', 'Kanalnamn']);
  const stored = Object.fromEntries(tokens.map(token => [token, rating]));
  const config = settings();
  const rate = (video, options = config) => assess(video, options, compile(options), stored);
  for (const video of [{channelUrl: '/@Kanalen'}, {channelId}]) {
    const result = rate({...video, id: 'bbcdefghijk', title: 'En annan video'});
    assert.equal(result.score, 20);
    assert.ok(result.hidden);
    assert.equal(result.rating.videoId, 'abcdefghijk');
  }
  assert.equal(rate({channel: 'Kanalen'}).hidden, '');
  assert.equal(rate({channelUrl: '/@kanalen'}, settings({trusted: ['@kanalen']})).hidden, '');
  assert.equal(rate({channelUrl: '/@kanalen'}, settings({aiSpam: false})).hidden, '');
});

test('Ollama accepterar installerade lokala modeller och avvisar påhittade citat', async () => {
  const calls = [];
  const stub = async (url, options) => {
    calls.push({url, options});
    if (url.endsWith('/api/tags')) return Response.json({models: [{name: 'lokal'}, {name: 'foo-cloud'}]});
    return new Response(JSON.stringify({done: true, message: {content: JSON.stringify({risk: 300, reason: 'Clickbait', aiDisclosure: 'Video skapad med AI', claims: [
        {quote: 'Solen är en stjärna', concern: ''}, {quote: 'Påhittat citat', concern: 'påhitt'}
      ]})}}) + '\n');
  };
  assert.deepEqual(await models(stub), ['lokal']);
  const result = await analyze('lokal', {title: 'Astronomi', description: '', transcript: 'Solen är en stjärna.'}, stub);
  assert.equal(result.risk, 100);
  assert.equal(result.aiDisclosure, '');
  const disclosed = await analyze('lokal', {title: 'Video skapad med AI', description: '', transcript: ''}, stub);
  assert.equal(disclosed.aiDisclosure, 'Video skapad med AI');
  assert.ok(result.transcriptUsed);
  assert.deepEqual(result.claims.map(claim => claim.quote), ['Solen är en stjärna']);
  assert.ok(calls.every(call => call.url.startsWith('http://127.0.0.1:11434/') && call.options.redirect === 'error'));
  await assert.rejects(() => analyze('foo-cloud', {}, stub), /installerad lokal/);
});

test('Faktsökningen skickar bara påståendet och returnerar källor utan domslut', async () => {
  const rows = await searchClaims('Test av påstående', 'test-key', async url => {
    assert.equal(url.hostname, 'factchecktools.googleapis.com');
    assert.equal(url.searchParams.get('query'), 'Test av påstående');
    assert.equal(url.searchParams.has('videoId'), false);
    return Response.json({claims: [{text: 'En annan formulering', claimReview: [
      {url: 'https://example.org/article', publisher: {name: 'Granskare'}, textualRating: 'False'},
      {url: 'javascript:alert(1)'}
    ]}]});
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, undefined);
  assert.equal(rows[0].source, 'https://example.org/article');
  assert.equal(evidenceUrl('https://someone@example.org/'), '');
});
