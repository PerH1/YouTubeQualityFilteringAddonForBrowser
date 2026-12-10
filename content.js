(() => {
  const {settings, compile, videoFromUrl, assess, grade, repeatKey, recentHours, CHANNEL_ID, channelToken, claimCandidates} = YQF;
  const cards = [
    'ytd-rich-item-renderer', 'ytd-video-renderer', 'ytd-grid-video-renderer', 'ytd-compact-video-renderer',
    'ytd-playlist-video-renderer', 'ytd-reel-item-renderer', 'ytm-shorts-lockup-view-model',
    'yt-lockup-view-model', 'ytd-reel-video-renderer', 'ytd-watch-metadata'
  ].join(',');
  const ownerLinks = 'a[href^="/@"],a[href^="/channel/"],a[href^="/user/"],a[href^="/c/"]';
  const dirty = new Set();
  const tracked = new Set();
  const visible = new Set();
  const view = new WeakMap();
  const meta = new Map();
  const localAi = new Map();
  const automatic = new Set();
  const sessions = new Map();
  const stats = new Map();
  const counted = new Map();
  const metadataQueue = new Set();
  let activeMetadata = 0;
  let metadataTimer;
  let metadataBackoff = 0;
  let activeAuto = false;
  let nextAuto = 0;
  let budget = 0;
  let config = settings();
  let lists = compile(config);
  const defaultIdentityRules = new Set([...lists.blocked, ...lists.trusted]);
  let customIdRules = false;
  let verdicts = {};
  let channelRatings = {};
  let hasRatingsWithoutHandle = false;
  let revealUntil = 0;
  let revealTimer;
  let batchTimer;
  let statsTimer;
  let generation = 0;
  let route = location.href;
  let dialog;
  let shortsNotice;

  async function send(message) {
    const reply = await chrome.runtime.sendMessage(message);
    if (!reply?.ok) throw new Error(reply?.error || 'Tillägget svarade inte.');
    return reply.data;
  }

  function el(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function button(text, fn) {
    const node = el('button', text);
    node.type = 'button';
    node.addEventListener('click', event => { event.stopPropagation(); fn(); });
    return node;
  }

  function outerCard(node) {
    let candidate = node.closest(cards);
    while (candidate?.parentElement?.closest(cards)) candidate = candidate.parentElement.closest(cards);
    return candidate;
  }

  function discover(node) {
    if (!(node instanceof Element) || node.closest('[data-yqf-ui]')) return;
    const owner = outerCard(node);
    if (owner) enqueue(owner);
    else for (const card of node.querySelectorAll(cards)) {
      if (!card.parentElement?.closest(cards)) enqueue(card);
    }
  }

  function enqueue(card) {
    if (!card.isConnected) return;
    dirty.add(card);
    if (!batchTimer) batchTimer = setTimeout(flush, 75);
  }

  function rescan() {
    const columns = config.enabled && location.pathname === '/' ? config.homeColumns : 'youtube';
    const root = document.documentElement;
    root.classList.toggle('yqf-compact-home', columns === 'auto');
    root.classList.toggle('yqf-fixed-home-columns', typeof columns === 'number');
    if (typeof columns === 'number') root.style.setProperty('--yqf-fixed-columns', columns);
    else root.style.removeProperty('--yqf-fixed-columns');
    document.documentElement.classList.toggle('yqf-hide-short-shelves', config.enabled && config.hideShorts && Date.now() >= revealUntil);
    for (const card of tracked) enqueue(card);
    // Initial visit and SPA navigation may already have populated renderers.
    discover(document.body);
  }

  function read(card) {
    const reel = card.matches('ytd-reel-video-renderer');
    const watch = card.matches('ytd-watch-metadata');
    const activeReel = reel && card.hasAttribute('is-active');
    if (reel && !activeReel) return null;
    const link = card.querySelector('a#video-title[href],a#video-title-link[href],a.yt-lockup-metadata-view-model__title[href],a[href^="/watch?"],a[href^="/shorts/"]');
    const video = activeReel || watch ? videoFromUrl(location.href) : link && videoFromUrl(link.href);
    if (!video) return null;
    if (watch && (video.shorts || (card.closest('ytd-watch-flexy')?.getAttribute('video-id') || video.id) !== video.id)) return null;
    const titleNode = card.querySelector('#video-title,#video-title-link,.yt-lockup-metadata-view-model__title,.shortsLockupViewModelHostMetadataTitle,#overlay #video-title,.ytShortsVideoTitleViewModelShortsVideoTitle,h1');
    const owner = [...card.querySelectorAll('ytd-channel-name a,#channel-name a,#text-container a,.yt-content-metadata-view-model__metadata-row a,#channel-info a,yt-reel-channel-bar-view-model a,#owner a')]
      .find(anchor => anchor.matches(ownerLinks));
    const ownerText = card.querySelector('ytd-channel-name #text,#channel-name #text,.yt-content-metadata-view-model__metadata-row:first-child .yt-core-attributed-string')?.textContent?.trim();
    const supplemental = meta.get(video.id)?.value;
    const ai = localAi.get(video.id);
    return {
      ...video, activeReel, watch, title: supplemental?.title || titleNode?.textContent?.trim() || link?.getAttribute('title') || '',
      channel: supplemental?.channel || owner?.textContent?.trim() || ownerText || '',
      channelUrl: owner && channelToken(owner.href) ? owner.href : supplemental?.channelUrl,
      channelId: supplemental?.channelId,
      identities: [supplemental?.channelUrl],
      description: supplemental?.description || card.querySelector('#description-text,.metadata-snippet-text')?.textContent?.trim() || '',
      age: recentHours(card.querySelector('#metadata-line,.yt-content-metadata-view-model__metadata-row:last-child')?.textContent),
      ai: config.ollama && ai?.model === config.model ? ai.result : null, verdict: verdicts[video.id]
    };
  }

  function flush() {
    batchTimer = null;
    for (const card of tracked) if (!card.isConnected) {
      tracked.delete(card);
      visible.delete(card);
      intersection.unobserve(card);
    }
    const work = [...dirty].slice(0, 60);
    const changed = new Set();
    for (const card of work) {
      dirty.delete(card);
      if (!card.isConnected) continue;
      if (!tracked.has(card)) {
        tracked.add(card);
        intersection.observe(card);
      }
      const state = view.get(card) || {};
      const video = config.enabled ? read(card) : null;
      state.video = video;
      view.set(card, state);
      if (video) {
        const channel = channelToken(video.channelUrl || video.channelId || video.channel);
        const title = repeatKey(video.title);
        const key = channel && title ? channel + ':' + title : '';
        if (key) {
          if (!sessions.has(key)) sessions.set(key, new Map());
          if (sessions.size > 2000) sessions.delete(sessions.keys().next().value);
          const cluster = sessions.get(key);
          if (!cluster.has(video.id) || !Number.isFinite(cluster.get(video.id))) {
            cluster.set(video.id, video.age);
            changed.add(key);
          }
          if (cluster.size > 40) cluster.delete(cluster.keys().next().value);
        }
        state.key = key;
      }
    }
    const render = new Set(work);
    if (changed.size) for (const card of tracked) if (changed.has(view.get(card)?.key)) render.add(card);
    for (const card of render) if (card.isConnected) paint(card);
    syncShortsNotice();
    if (dirty.size && !batchTimer) batchTimer = setTimeout(flush, 75);
  }

  function paint(card) {
    const state = view.get(card);
    const video = state?.video;
    let result;
    if (video) {
      const cluster = sessions.get(state.key);
      video.repeats = (cluster?.size || 0) - 1;
      video.burst = cluster && [...cluster.values()].filter(age => age <= 24).length;
      result = assess(video, config, lists, channelRatings);
    }
    const hidden = Boolean(result?.hidden && (result.hard || Date.now() >= revealUntil));
    if (video) record(video, result, hidden && !video.watch);
    card.classList.toggle('yqf-hide', hidden && !video.activeReel && !video.watch);
    card.classList.toggle('yqf-reel-hide', hidden && video.activeReel);
    card.classList.toggle('yqf-priority', Boolean(result?.trusted && config.prioritize && !hidden));
    if (hidden && video.activeReel) card.querySelector('video')?.pause();
    state.result = result;
    if (!video || (hidden && !video.watch)) {
      state.ui?.remove();
      state.ui = null;
      return;
    }
    if (!state.ui?.isConnected) {
      const ui = el('div', '', 'yqf-bar');
      ui.dataset.yqfUi = '';
      const details = button('Kvalitet', () => detailsFor(card));
      details.setAttribute('aria-label', 'Öppna kvalitetsbedömning och kanalåtgärder');
      ui.append(el('span', '◆', 'yqf-trusted'), details);
      ui.firstChild.title = 'Betrodd kanal';
      ui.addEventListener('pointerdown', event => event.stopPropagation());
      const target = card.querySelector('#details,#meta,.yt-lockup-view-model__metadata') || card;
      target.append(ui);
      state.ui = ui;
    }
    const label = config.showScores && result.score !== null ? 'Kvalitet · ' + result.score : 'Kvalitet';
    const indicator = result.hidden ? result.hidden : result.status === 'Misstänkt innehåll' ? 'Misstänkt' : '';
    const buttonLabel = indicator ? label + ' · ' + indicator : label;
    if (state.ui.lastChild.textContent !== buttonLabel) state.ui.lastChild.textContent = buttonLabel;
    state.ui.firstChild.hidden = !result.trusted;
    if ((visible.has(card) || video.activeReel) && !result.hidden && !meta.has(video.id) &&
        (!video.channelUrl || ((customIdRules || (config.aiSpam && hasRatingsWithoutHandle)) &&
          !channelToken(video.channelUrl)?.startsWith('id:')))) queueMetadata(video.id);
    if ((visible.has(card) || video.activeReel) && !result.hidden) autoAnalyze(card, video);
  }

  function syncShortsNotice() {
    const blocked = [...tracked].find(card => card.classList.contains('yqf-reel-hide'));
    if (!blocked) {
      shortsNotice?.remove();
      shortsNotice = null;
      return;
    }
    if (!shortsNotice) {
      shortsNotice = el('aside', '', 'yqf-short-note');
      shortsNotice.dataset.yqfUi = '';
      shortsNotice.append(el('strong', ''), button('Nästa Short', () => {
        const next = document.querySelector('#navigation-button-down button, #navigation-button-down [role="button"]');
        if (next) next.click();
        else {
          const reels = [...document.querySelectorAll('ytd-reel-video-renderer')];
          const index = reels.findIndex(reel => reel.hasAttribute('is-active'));
          reels[index + 1]?.scrollIntoView();
        }
      }), button('Till YouTubes startsida', () => location.assign('/')));
      document.body.append(shortsNotice);
    }
    shortsNotice.firstChild.textContent = view.get(blocked).result.hidden;
  }

  function record(video, result, hidden) {
    const id = video.id;
    const flags = (result.score !== null ? 1 : 0) | (hidden ? 2 : 0);
    const previous = counted.get(id);
    const event = hidden ? {
      title: video.title, channel: video.channel, channelUrl: video.channelUrl,
      channelId: video.channelId, reason: result.hidden, shorts: video.shorts
    } : undefined;
    const signature = event ? JSON.stringify(event) : undefined;
    const combined = (previous?.flags || 0) | flags;
    if (!combined || (combined === previous?.flags && (!signature || signature === previous.signature))) return;
    counted.set(id, {flags: combined, signature: signature || previous?.signature});
    const pending = stats.get(id);
    stats.set(id, {flags: combined, event: event || pending?.event});
    if (counted.size > 2500) counted.delete(counted.keys().next().value);
    if (!statsTimer) statsTimer = setTimeout(flushStats, 600);
  }

  function flushStats() {
    clearTimeout(statsTimer);
    statsTimer = null;
    const entries = [...stats].slice(0, 100).map(([id, {flags, event}]) => {
      stats.delete(id);
      return [id, Boolean(flags & 1), Boolean(flags & 2), event];
    });
    if (entries.length) send({type: 'stats', entries}).catch(() => {});
    if (stats.size) statsTimer = setTimeout(flushStats, 200);
  }

  function playerDetails(html, id) {
    const start = html.indexOf('"videoDetails":');
    if (start < 0) return null;
    const objectStart = html.indexOf('{', start);
    if (objectStart < 0 || objectStart - start > 20) return null;
    let quote = false, escaped = false, depth = 0;
    for (let i = objectStart; i < Math.min(html.length, objectStart + 65000); i++) {
      const char = html[i];
      if (quote) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') quote = false;
      } else if (char === '"') quote = true;
      else if (char === '{') depth++;
      else if (char === '}' && --depth === 0) {
        let data;
        try { data = JSON.parse(html.slice(objectStart, i + 1)); } catch { return null; }
        if (data.videoId !== id) return null;
        const ownerProfile = html.match(/"ownerProfileUrl":("(?:[^"\\]|\\.)*")/u);
        let channelUrl;
        if (ownerProfile) {
          try { channelUrl = JSON.parse(ownerProfile[1]); } catch { /* Optional metadata. */ }
        }
        return {
          title: data.title, channel: data.author, channelId: CHANNEL_ID.test(data.channelId) ? data.channelId : '',
          channelUrl, description: data.shortDescription
        };
      }
    }
    return null;
  }

  async function metadata(id, refresh = false) {
    if (meta.has(id) && (!refresh || meta.get(id).value)) return meta.get(id).promise;
    if (meta.get(id)?.pending) return meta.get(id).promise;
    if (meta.size >= 300) {
      const old = [...meta].find(([, entry]) => !entry.pending);
      if (old) meta.delete(old[0]);
    }
    const entry = {pending: true};
    meta.set(id, entry);
    entry.promise = (async () => {
      try {
        const response = await fetch('/watch?v=' + id, {signal: AbortSignal.timeout(7000)});
        if ([429, 503].includes(response.status)) metadataBackoff = Date.now() + 60000;
        if (response.ok) entry.value = playerDetails(await response.text(), id);
        if (!entry.value && Date.now() >= metadataBackoff) {
          const url = '/oembed?url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + id);
          const fallback = await fetch(url, {signal: AbortSignal.timeout(4500)});
          if (fallback.ok) {
            const data = await fallback.json();
            entry.value = {title: data.title, channel: data.author_name, channelUrl: data.author_url};
          }
        }
      } catch {
        entry.value = null;
      } finally {
        entry.pending = false;
        for (const card of tracked) if (view.get(card)?.video?.id === id) enqueue(card);
      }
      return entry.value;
    })();
    return entry.promise;
  }

  function queueMetadata(id) {
    if (metadataQueue.size < 18 && Date.now() >= metadataBackoff) {
      metadataQueue.add(id);
      if (!metadataTimer) metadataTimer = setTimeout(drainMetadata, 180);
    }
  }

  function drainMetadata() {
    metadataTimer = null;
    if (!config.enabled || !metadataQueue.size || Date.now() < metadataBackoff) {
      metadataQueue.clear();
      return;
    }
    if (activeMetadata >= 2) return;
    const id = metadataQueue.values().next().value;
    metadataQueue.delete(id);
    activeMetadata++;
    metadata(id).finally(() => {
      activeMetadata--;
      if (!metadataTimer && metadataQueue.size) metadataTimer = setTimeout(drainMetadata, 300);
    });
  }

  function transcript(id) {
    if (videoFromUrl(location.href)?.id !== id) return '';
    return [...document.querySelectorAll('ytd-transcript-segment-renderer .segment-text, yt-transcript-segment-view-model .yt-core-attributed-string')]
      .map(node => node.textContent.trim()).join(' ').slice(0, 5000);
  }

  async function analyzeVideo(video, manual) {
    const model = config.model;
    const supplemental = await metadata(video.id, manual);
    const analysis = await send({
      type: 'analyze', id: video.id, manual,
      title: supplemental?.title || video.title,
      description: supplemental?.description || video.description,
      transcript: transcript(video.id),
      channel: [supplemental?.channelId, supplemental?.channelUrl, video.channelId, video.channelUrl, ...video.identities]
    });
    if (localAi.size >= 250) localAi.delete(localAi.keys().next().value);
    localAi.set(video.id, {model, result: analysis.result});
    for (const card of tracked) if (view.get(card)?.video?.id === video.id) enqueue(card);
    return analysis;
  }

  function autoAnalyze(card, video) {
    if (!config.ollama || !config.model || !video.title || activeAuto || budget >= 4 || Date.now() < nextAuto ||
        localAi.get(video.id)?.model === config.model || automatic.has(video.id)) return;
    activeAuto = true;
    const page = generation;
    setTimeout(async () => {
      try {
        if (page !== generation || !config.enabled || !config.ollama || !card.isConnected ||
            view.get(card)?.video?.id !== video.id || (!visible.has(card) && !video.activeReel)) return;
        automatic.add(video.id);
        budget++;
        await analyzeVideo(video, false);
      } catch {
        // The local rules continue when Ollama is busy or unavailable.
      } finally {
        activeAuto = false;
        nextAuto = Date.now() + 12000;
        setTimeout(() => {
          if (config.enabled && config.ollama && budget < 4) for (const target of visible) enqueue(target);
        }, 12000);
      }
    }, 750);
  }

  function detailsFor(card) {
    const {video, result} = view.get(card) || {};
    if (!video || !result) return;
    dialog?.remove();
    dialog = el('dialog', '', 'yqf-dialog');
    const current = dialog;
    current.dataset.yqfUi = '';
    current.addEventListener('close', () => current.remove());
    const feedback = el('p', '', 'yqf-feedback');
    feedback.setAttribute('role', 'status');
    async function run(action, success) {
      feedback.textContent = 'Arbetar…';
      try {
        const message = await action();
        feedback.textContent = typeof message === 'string' ? message : success;
      } catch (error) { feedback.textContent = error.message; }
    }
    current.append(button('Stäng', () => current.close()), el('h2', video.title || 'Video'), el('p', video.channel));
    const level = config.showScores && result.score !== null ? result.score + '/100 · ' + grade(result.score) + ' · ' : '';
    current.append(el('p', level + (result.status || result.hidden) + (result.confidence ? ' · ' + result.confidence : '')));
    if (result.factors.length) {
      const list = el('ul');
      for (const factor of result.factors) list.append(el('li', (factor.points ? (factor.points > 0 ? '+' : '') + factor.points + ' ' : '') + factor.label));
      current.append(list);
    }
    if (result.rating) {
      const sample = el('a', 'Öppna videon som låg till grund för kanalens betyg');
      sample.href = '/watch?v=' + result.rating.videoId;
      sample.target = '_blank';
      sample.rel = 'noopener noreferrer';
      current.append(sample);
    }
    const idEntry = video.channelUrl || video.channelId;
    if (idEntry || video.channel) current.append(button('Blockera kanalen', () =>
      run(() => send({type: 'channel', list: 'blocked', entry: idEntry || video.channel}), 'Kanalen är blockerad.')));
    if (idEntry) current.append(button('Lägg till på vitlistan', () =>
      run(() => send({type: 'channel', list: 'trusted', entry: idEntry}), 'Kanalen har lagts till på vitlistan. Svartlistan har företräde.')));
    const aiPanel = el('section');
    const claimOptions = el('datalist');
    claimOptions.id = 'yqf-claim-options';
    const candidates = claimCandidates(video.title, video.description, transcript(video.id));
    function showClaims(ai) {
      claimOptions.replaceChildren();
      for (const quote of new Set([...(ai?.claims || []).map(claim => claim.quote), ...candidates])) {
        const option = el('option');
        option.value = quote;
        claimOptions.append(option);
      }
    }
    function showAi(ai) {
      aiPanel.replaceChildren(el('h3', 'Lokal AI-bedömning'));
      showClaims(ai);
      if (!ai) { aiPanel.append(el('p', 'Ej analyserad med Ollama.')); return; }
      aiPanel.append(el('p', ai.reason || 'Modellen gav ingen motivering.'),
        el('p', ai.transcriptUsed ? 'Underlag med tillgänglig transkription.' : 'Underlag från rubrik och tillgänglig beskrivning.'));
      if (ai.aiDisclosure) aiPanel.append(el('p', 'AI-produktion anges i videons text: ”' + ai.aiDisclosure + '”'));
      for (const claim of ai.claims) {
        aiPanel.append(el('p', '”' + claim.quote + '”' + (ai.risk > 35 && claim.concern ? ' · Osäkert: ' + claim.concern : '')));
      }
    }
    if (config.ollama) {
      current.append(aiPanel, button('Analysera med Ollama', () =>
        run(async () => {
          const analysis = await analyzeVideo(video, true);
          showAi(analysis.result);
          if (analysis.source === 'cache') return 'Visar en sparad AI-bedömning.';
          const seconds = (analysis.elapsedMs / 1000).toLocaleString('sv-SE', {minimumFractionDigits: 1, maximumFractionDigits: 1});
          return 'AI-bedömningen är klar efter ' + seconds + ' sekunder.';
        })));
      showAi(video.ai);
    }
    if (config.factCheck) {
      showClaims(video.ai);
      const fact = el('section');
      fact.append(el('h3', 'Faktakontroll'), el('p', 'Granska att videon faktiskt gör påståendet och att källan gäller samma sak och sammanhang.'));
      const claim = el('input');
      claim.placeholder = 'Konkret påstående';
      claim.setAttribute('aria-label', claim.placeholder);
      claim.value = video.verdict?.claim || video.ai?.claims?.[0]?.quote || candidates[0] || '';
      claim.setAttribute('list', claimOptions.id);
      const source = el('input');
      source.type = 'url';
      source.placeholder = 'HTTPS-länk till granskad källa';
      source.setAttribute('aria-label', source.placeholder);
      source.value = video.verdict?.source || '';
      const results = el('div');
      function save(status) {
        return run(() => send({type: 'verdict', id: video.id, status, claim: claim.value, source: source.value}),
          status === 'clear' ? 'Bedömningen har tagits bort.' : 'Bedömningen har sparats.');
      }
      fact.append(claimOptions, claim, button('Använd rubriken', () => { claim.value = video.title; }),
        button('Sök publicerade faktagranskningar', () => run(async () => {
          results.replaceChildren();
          const reviews = await send({type: 'factSearch', id: video.id, claim: claim.value});
          for (const review of reviews) {
            const row = el('p', review.claim + ' · ' + review.rating + ' ');
            const link = el('a', review.publisher);
            link.href = review.source;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            row.append(link, button('Använd källa', () => { source.value = review.source; }));
            results.append(row);
          }
          if (!reviews.length) results.append(el('p', 'Inga träffar. Påståendet är fortfarande obekräftat.'));
        }, 'Sökningen är klar.')), results, source);
      if (video.verdict?.source) {
        const link = el('a', 'Öppna sparad källa');
        link.href = video.verdict.source;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        fact.append(link);
      }
      fact.append(button('Markera osäkert', () => save('uncertain')),
        button('Bekräfta källgranskad felaktighet', () => save('false')),
        button('Ta bort bedömning', () => save('clear')));
      current.append(fact);
    }
    current.append(feedback);
    document.body.append(current);
    current.showModal();
  }

  const intersection = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting) { visible.add(entry.target); enqueue(entry.target); }
      else visible.delete(entry.target);
    }
  }, {rootMargin: '100px'});

  const observer = new MutationObserver(records => {
    for (const change of records) {
      const target = change.target instanceof Element ? change.target : change.target.parentElement;
      if (!target || target.closest('[data-yqf-ui]')) continue;
      const owner = outerCard(target);
      if (owner && (change.type !== 'childList' || [...change.addedNodes, ...change.removedNodes]
        .some(node => !(node instanceof Element && node.hasAttribute('data-yqf-ui'))))) enqueue(owner);
      if (!owner) {
        for (const node of change.addedNodes) discover(node);
        for (const node of change.removedNodes) {
          if (node instanceof Element && (node.matches(cards) || node.querySelector(cards)) && !batchTimer) batchTimer = setTimeout(flush, 75);
        }
      }
    }
  });

  function navigate() {
    if (route === location.href) return;
    route = location.href;
    generation++;
    budget = 0;
    automatic.clear();
    metadataQueue.clear();
    dialog?.close();
    rescan();
  }

  function setReveal(value) {
    revealUntil = Number(value) || 0;
    clearTimeout(revealTimer);
    if (revealUntil > Date.now()) revealTimer = setTimeout(rescan, revealUntil - Date.now() + 20);
  }

  function setConfig(value) {
    config = settings(value);
    lists = compile(config);
    customIdRules = [...lists.trusted, ...lists.blocked].some(token => token.startsWith('id:') && !defaultIdentityRules.has(token));
  }

  function setChannelRatings(value) {
    channelRatings = value || {};
    const withHandle = new Set(Object.entries(channelRatings)
      .filter(([id]) => id.startsWith('handle:')).map(([, rating]) => rating.videoId));
    hasRatingsWithoutHandle = Object.entries(channelRatings)
      .some(([id, rating]) => id.startsWith('id:') && !withHandle.has(rating.videoId));
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.settings) {
      const next = settings(changes.settings.newValue);
      if (next.model !== config.model || next.ollama !== config.ollama) {
        automatic.clear(); budget = 0; nextAuto = 0;
      }
      setConfig(next);
    }
    if (changes.verdicts) verdicts = changes.verdicts.newValue || {};
    if (changes.channelRatings) setChannelRatings(changes.channelRatings.newValue);
    if (changes.revealUntil) setReveal(changes.revealUntil.newValue);
    if (changes.settings || changes.verdicts || changes.channelRatings || changes.revealUntil) rescan();
  });

  chrome.storage.local.get(['settings', 'verdicts', 'channelRatings', 'revealUntil']).then(data => {
    setConfig(data.settings);
    verdicts = data.verdicts || {};
    setChannelRatings(data.channelRatings);
    setReveal(data.revealUntil);
    observer.observe(document.body, {
      subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['href', 'title', 'is-active', 'video-id']
    });
    document.addEventListener('yt-navigate-finish', navigate);
    window.addEventListener('popstate', navigate);
    document.addEventListener('play', event => {
      if (event.target instanceof HTMLVideoElement && event.target.closest('.yqf-reel-hide')) event.target.pause();
    }, true);
    rescan();
  });
})();
