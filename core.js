(() => {
  const ID = /^[\w-]{11}$/;
  const CHANNEL_ID = /^UC[\w-]{22}$/;
  const blocked = [
    'Sveriges Television', 'SVT', 'SVT Nyheter', 'SVT Sport', 'SVT Play', 'SVT Nyhetskoll',
    'SVT Nyhetstecken', 'SVT Barn', 'SVT1', 'SVT2',
    'UCG-Et3jfinzlQql4uEYjAVw', 'UCAKwqVkGkGvvCpx5sLxh5tA', '@svt', '@svtnyhetskoll',
    'TV4', 'TV4 Nyheterna', 'TV4Nyheterna', 'TV4 Play', 'TV4 Sport', 'Nyhetsmorgon', 'TV4 Nyhetsmorgon',
    '@tv4', '@tv4nyheterna', '@nyhetsmorgon', 'UCORLbI_fwmG7hxurck_WmIg',
    'UCyRDvl5au7MCMmu6iFUHAPw', 'UCvKaCKM0F5NE8K88bKcyklQ',
    'Aftonbladet', 'Aftonbladet TV', 'AftonbladetTV', '@aftonbladettv', 'UC7QxZdogxV1gloaOBO02wiw',
    'Dagens Nyheter', 'DN', '@DagensNyheterDN', 'UCJXfbDrhFskU3ImODCaWr1A'
  ];
  const trusted = [
    '@reuters', '@associatedpress', '@nasa', '@mit', '@stanford', '@ieee', '@naturevideochannel',
    '@sciencemagazine', '@cern', '@europeanspaceagency', '@google', '@microsoft',
    'UC7c8mE90qCtu11z47U0KErg', '/user/NatureVideoChannel', '/user/ScienceMag',
    '/user/StanfordUniversity', '/user/MITNewsOffice'
  ];
  const defaults = {
    enabled: true, threshold: 40, aiSpam: true, clickbait: true, hideShorts: false, showScores: true,
    prioritize: true, homeColumns: 'auto', blocked, trusted, ollama: false, model: '', factCheck: false, blockFalse: true
  };
  const clean = (value, limit = 200) =>
    typeof value === 'string' ? value.trim().slice(0, limit) : '';
  const norm = value => clean(value).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

  function channelToken(value) {
    value = clean(value);
    if (!value) return null;
    if (CHANNEL_ID.test(value)) return 'id:' + value;
    if (/^@[\p{L}\p{N}_.·-]+$/u.test(value)) return 'handle:' + value.toLowerCase();
    if (/^(?:https?:\/\/|\/)/i.test(value)) {
      try {
        const url = new URL(value, 'https://www.youtube.com');
        if (!['www.youtube.com', 'youtube.com', 'm.youtube.com'].includes(url.hostname)) return null;
        const path = decodeURIComponent(url.pathname).split('/').filter(Boolean);
        if (path[0]?.startsWith('@')) return channelToken(path[0]);
        if (path[0] === 'channel' && CHANNEL_ID.test(path[1])) return 'id:' + path[1];
        if (['user', 'c'].includes(path[0]) && path[1]) return path[0] + ':' + path[1].toLowerCase();
      } catch { return null; }
      return null;
    }
    const name = norm(value);
    return name ? 'name:' + name : null;
  }

  function channelList(values, identityOnly = false) {
    if (!Array.isArray(values)) return [];
    const seen = new Set();
    return values.slice(0, 1000).map(value => clean(value)).filter(value => {
      const token = channelToken(value);
      if (!token || seen.has(token) || (identityOnly && token.startsWith('name:'))) return false;
      seen.add(token);
      return true;
    });
  }

  function settings(value = {}) {
    value = value && typeof value === 'object' ? value : {};
    const result = {...defaults};
    for (const key of Object.keys(defaults)) {
      if (typeof defaults[key] === 'boolean' && typeof value[key] === 'boolean') result[key] = value[key];
    }
    if (Number.isFinite(value.threshold)) result.threshold = Math.max(0, Math.min(80, Math.round(value.threshold)));
    if (value.homeColumns === 'auto' || value.homeColumns === 'youtube' ||
        (Number.isInteger(value.homeColumns) && value.homeColumns >= 2 && value.homeColumns <= 10)) {
      result.homeColumns = value.homeColumns;
    } else if (value.compactHome === false) {
      result.homeColumns = 'youtube';
    }
    result.model = clean(value.model, 128);
    result.blocked = channelList(Array.isArray(value.blocked) ? value.blocked : blocked);
    result.trusted = channelList(Array.isArray(value.trusted) ? value.trusted : trusted, true);
    return result;
  }

  function compile(config) {
    return {
      blocked: new Set(config.blocked.map(channelToken)),
      trusted: new Set(config.trusted.map(channelToken))
    };
  }

  function videoFromUrl(href) {
    try {
      const url = new URL(href, 'https://www.youtube.com');
      if (url.origin !== 'https://www.youtube.com') return null;
      const shorts = url.pathname.startsWith('/shorts/');
      const id = shorts ? url.pathname.split('/')[2] : url.pathname === '/watch' ? url.searchParams.get('v') : null;
      return ID.test(id || '') ? {id, shorts} : null;
    } catch { return null; }
  }

  function channelIdentities(entries) {
    return [...new Set(entries.map(channelToken).filter(token => token?.startsWith('id:') || token?.startsWith('handle:')))];
  }

  function channelRating(ai, videoId) {
    if (!ID.test(videoId)) return null;
    if (ai.risk < 70 && !ai.aiDisclosure) return null;
    const reason = ai.aiDisclosure ? 'Videon anges vara AI-genererad: ”' + ai.aiDisclosure + '”' : ai.reason;
    return reason ? {score: Math.min(39, 100 - ai.risk), reason, videoId} : null;
  }

  function assess(video, config, lists = compile(config), channelRatings = {}) {
    const identity = [...(video.identities || []), video.channelUrl, video.channelId].map(channelToken).filter(Boolean);
    const name = channelToken(video.channel);
    const blocked = identity.some(token => lists.blocked.has(token)) || Boolean(name && lists.blocked.has(name));
    const trusted = identity.some(token => lists.trusted.has(token) && !token.startsWith('name:'));
    if (blocked) return {hidden: 'Blockerad kanal', hard: true, trusted: false, score: null, factors: []};

    const factors = [];
    let score = 70;
    let risk = 0;
    let groups = 0;
    function signal(points, label) {
      score += points;
      factors.push({points, label});
    }
    function negative(points, label) {
      signal(-points, label);
      risk += points;
      groups++;
    }

    const title = clean(video.title, 500);
    if (trusted) signal(15, 'Kanalidentiteten finns på vitlistan');
    if (config.clickbait) {
      const bait = /you won.t believe|what happens next|they don.t want you to know|shocking truth|secret they|du kommer inte tro|vad som hände sen|de vill inte att du ska veta|chockerande sanning|det här måste du se/iu;
      if (bait.test(title)) negative(17, 'Lockfras i rubriken');
      const letters = title.match(/\p{L}/gu) || [];
      if (/[!?]{3,}/.test(title) || (letters.length >= 15 && letters.filter(c => /\p{Lu}/u.test(c)).length / letters.length > 0.8)) {
        negative(9, 'Överdriven interpunktion eller versaler');
      }
    }
    if (config.aiSpam) {
      if (video.repeats >= 2) negative(video.repeats >= 4 ? 25 : 17, 'Flera olika video-ID med likartad rubrik');
      if (video.burst >= 5) {
        signal(-12, 'Flera likartade uppladdningar med nära publiceringstid');
        risk += 12;
        if (!(video.repeats >= 2)) groups++;
      }
      if (video.ai?.risk > 35 && video.ai.reason) negative(Math.min(25, Math.round(video.ai.risk / 4)), 'Ollama: ' + video.ai.reason);
    }
    if (video.description) {
      if (/https?:\/\/[^\s]+/iu.test(video.description)) factors.push({points: 0, label: 'Beskrivningen innehåller länkar som kan granskas'});
      else if (/\b(studie|study|forskare|researchers|experts|experter)\b/iu.test(title + ' ' + video.description)) {
        negative(5, 'Påstående om forskning utan länkar i beskrivningen');
      }
    }
    const verifiedFalse = config.factCheck && video.verdict?.status === 'false';
    const rating = config.aiSpam && !trusted && identity.map(token => channelRatings[token]).filter(Boolean)
      .reduce((lowest, entry) => !lowest || entry.score < lowest.score ? entry : lowest, null);
    if (rating) signal(rating.score - score, 'Ollama-bedömning av kanalen: ' + rating.reason);
    if (verifiedFalse) {
      signal(-score, 'Källgranskat felaktigt påstående');
    }
    const assessed = Boolean(title || trusted || verifiedFalse || rating);
    score = assessed ? Math.min(100, Math.max(0, score)) : null;
    const hidden = video.shorts && config.hideShorts ? 'Shorts är dolda'
      : verifiedFalse && config.blockFalse ? 'Källgranskat felaktigt påstående'
      : rating ? 'Kanal filtrerad efter AI-bedömning'
      : !trusted && groups >= 2 && risk >= 25 && score < config.threshold ? 'Flera signaler om låg kvalitet' : '';
    const status = verifiedFalse ? 'Källgranskat felaktigt'
      : rating ? 'AI-bedömd kanal'
      : config.factCheck && video.verdict?.status === 'uncertain' ? 'Osäkra påståenden'
      : groups >= 2 || (video.ai?.risk > 35 && video.ai.claims?.some(claim => claim.concern)) ? 'Misstänkt innehåll'
      : assessed ? 'Preliminär bedömning' : 'Ej analyserad';
    const confidence = verifiedFalse ? 'Manuellt källgranskad'
      : rating ? 'Preliminär bedömning utifrån en video'
      : !assessed ? 'Saknar underlag' : trusted || groups >= 3 || video.ai ? 'Måttlig säkerhet i bedömningen' : 'Låg säkerhet i bedömningen';
    return {score, factors, hidden, trusted, status, confidence, rating};
  }

  function grade(score) {
    if (score === null) return 'Ej analyserad';
    if (score >= 80) return 'Hög trovärdighet';
    if (score >= 60) return 'Normal kvalitet';
    if (score >= 40) return 'Osäker kvalitet';
    if (score >= 20) return 'Misstänkt låg kvalitet';
    return 'Mycket låg kvalitet';
  }

  function repeatKey(title) {
    const key = norm(title).replace(/\b\d+\b/g, '#');
    return key.length >= 24 && key.split(' ').length >= 5 ? key : '';
  }

  function recentHours(text) {
    const match = clean(text).match(/(?:för\s+)?(\d+)\s+(minutes?|hours?|days?|minuter?|timmar?|dag(?:ar)?)(?:\s+(?:ago|sedan))?/iu);
    if (!match) return Infinity;
    const unit = match[2].toLowerCase();
    return Number(match[1]) * (/^min/.test(unit) ? 1 / 60 : /^h|^t/.test(unit) ? 1 : 24);
  }

  function claimCandidates(...texts) {
    const markers = /\b(?:är|var|har|hade|blev|visar|orsakar|is|was|were|has|causes|shows|increased)\b/iu;
    return [...new Set(texts.flatMap(text => clean(text, 5000).split(/(?<=[.!?])\s+|\n+/u))
      .map(sentence => sentence.trim()).filter(sentence => sentence.length >= 16 && sentence.length <= 350 &&
        !sentence.endsWith('?') && markers.test(sentence)))].slice(0, 5);
  }

  function adGuardVideoFilter(ids) {
    const cards = ':is(ytd-rich-item-renderer,ytd-video-renderer,ytd-grid-video-renderer,ytd-compact-video-renderer,ytd-playlist-video-renderer,yt-lockup-view-model,ytd-reel-item-renderer,ytm-shorts-lockup-view-model)';
    const rules = [...new Set(ids)].filter(id => typeof id === 'string' && ID.test(id)).sort().map(id =>
      'youtube.com##' + cards + ':has(a[href="/watch?v=' + id + '"],a[href^="/watch?v=' + id + '&"],a[href="/shorts/' + id + '"],a[href^="/shorts/' + id + '?"])');
    return ['! Title: YouTube Quality Filter – dolda videor', '! För AdGuards webbläsartillägg', ...rules].join('\n') + '\n';
  }

  globalThis.YQF = {ID, CHANNEL_ID, defaults, clean, channelToken, channelList, channelIdentities, channelRating, settings, compile, videoFromUrl, assess, grade, repeatKey, recentHours, claimCandidates, adGuardVideoFilter};
})();
