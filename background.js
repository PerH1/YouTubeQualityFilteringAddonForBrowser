import './core.js';
import {OLLAMA_PERMISSION, FACT_PERMISSION, models, analyze, evidenceUrl, searchClaims} from './analysis.js';
const {ID, CHANNEL_ID, settings, channelToken, channelIdentities, channelRating, clean} = globalThis.YQF;
const local = chrome.storage.local;
const has = origin => chrome.permissions.contains({origins: [origin]});
let writes = Promise.resolve();
let active;
let coolUntil = 0;
const DAY = 86400000;

function update(key, mutate) {
  const write = writes.then(async () => {
    const data = (await local.get(key))[key];
    const value = mutate(data);
    await local.set({[key]: value});
    return value;
  });
  writes = write.catch(() => {});
  return write;
}

function cacheEntry(cache, key, value, limit) {
  const next = {...cache, [key]: value};
  const keys = Object.keys(next).sort((a, b) => next[b].at - next[a].at);
  for (const old of keys.slice(limit)) delete next[old];
  return next;
}

async function doAnalysis(message, config) {
  if (!config.enabled || !config.ollama || !config.model || !(await has(OLLAMA_PERMISSION))) {
    throw new Error('Aktivera Ollama och välj en modell i kontrollpanelen.');
  }
  const input = {
    title: clean(message.title, 500), description: clean(message.description, 2000),
    transcript: clean(message.transcript, 5000)
  };
  if (!input.title) throw new Error('Videons rubrik saknas.');
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(input)));
  const fingerprint = Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, '0')).join('');
  const key = 'v2:' + message.id + ':' + config.model + ':' + fingerprint;
  const cached = (await local.get('aiCache')).aiCache?.[key];
  if (cached && Date.now() - cached.at < 14 * DAY) return {result: cached.result, source: 'cache'};
  if (active?.key === key) return active.promise;
  if (active) throw new Error('Ollama analyserar redan en video. Försök igen när analysen är klar.');
  if (Date.now() < coolUntil && !message.manual) throw new Error('Ollama väntar efter ett anslutningsfel.');
  const promise = (async () => {
    try {
      const start = Date.now();
      const result = await analyze(config.model, input);
      const now = Date.now();
      await update('aiCache', cache => {
        const fresh = Object.fromEntries(Object.entries(cache || {}).filter(([, entry]) => now - entry.at < 14 * DAY));
        return cacheEntry(fresh, key, {at: now, result}, 350);
      });
      return {result, source: 'ollama', elapsedMs: now - start};
    } catch (error) {
      coolUntil = Date.now() + 60000;
      throw new Error(error.name === 'TypeError' || error.name === 'TimeoutError'
        ? 'Ollama svarade inte i tid. Kontrollera tjänsten och den valda modellen.' : error.message);
    } finally { active = null; }
  })();
  active = {key, promise};
  return promise;
}

async function handle(message, sender) {
  const ui = sender.url?.startsWith(chrome.runtime.getURL(''));
  const youtube = sender.url?.startsWith('https://www.youtube.com/');
  if (!ui && !youtube) throw new Error('Ogiltig avsändare.');
  if (message.type === 'models' && ui) {
    if (!(await has(OLLAMA_PERMISSION))) throw new Error('Åtkomst till localhost behöver godkännas.');
    try { return await models(); } catch { throw new Error('Kunde inte nå Ollama på localhost:11434.'); }
  }
  if (message.type === 'settings' && ui) {
    return update('settings', value => settings(message.replace ? message.patch : {...settings(value), ...message.patch}));
  }
  if (message.type === 'channel' && youtube) {
    const list = message.list === 'trusted' ? 'trusted' : 'blocked';
    const entry = clean(message.entry);
    const token = channelToken(entry);
    if (!token || (list === 'trusted' && token.startsWith('name:'))) throw new Error('Kanalidentiteten saknas.');
    return update('settings', value => {
      const config = settings(value);
      config[list].push(entry);
      return settings(config);
    });
  }
  if (message.type === 'stats' && youtube) {
    if (!Array.isArray(message.entries)) return;
    const entries = message.entries.slice(0, 100).filter(entry => Array.isArray(entry) && ID.test(entry[0]));
    await update('counts', previous => {
      const result = previous || {analyzed: 0, blocked: 0, recent: {}};
      for (const [id, analyzed, blocked] of entries) {
        const old = result.recent[id] || 0;
        const flags = (analyzed === true ? 1 : 0) | (blocked === true ? 2 : 0);
        if ((flags & 1) && !(old & 1)) result.analyzed++;
        if ((flags & 2) && !(old & 2)) result.blocked++;
        delete result.recent[id];
        result.recent[id] = old | flags;
      }
      for (const key of Object.keys(result.recent).slice(0, -2500)) delete result.recent[key];
      return result;
    });
    const hidden = entries.filter(([, , blocked, item]) => blocked === true && item && clean(item.reason));
    if (hidden.length) await update('filterLog', previous => {
      const next = {...previous};
      const at = Date.now();
      for (const [id, , , item] of hidden) {
        const old = next[id];
        const channelUrl = clean(item.channelUrl, 350);
        const channelId = clean(item.channelId);
        const entry = {
          reason: clean(item.reason), title: clean(item.title, 500) || old?.title || '',
          channel: clean(item.channel) || old?.channel || '',
          channelUrl: channelIdentities([channelUrl]).length ? channelUrl : old?.channelUrl || '',
          channelId: CHANNEL_ID.test(channelId) ? channelId : old?.channelId || '',
          shorts: item.shorts === true, firstAt: old?.firstAt || at, at
        };
        delete next[id];
        next[id] = entry;
      }
      for (const id of Object.keys(next).slice(0, -2500)) delete next[id];
      return next;
    });
    return null;
  }
  if (!youtube || !ID.test(message.id || '')) throw new Error('Ogiltig åtgärd eller video.');
  const values = await local.get(['settings', 'factKey']);
  const config = settings(values.settings);
  if (message.type === 'analyze') {
    const analysis = await doAnalysis(message, config);
    const rating = channelRating(analysis.result, message.id);
    const identities = channelIdentities(Array.isArray(message.channel) ? message.channel.slice(0, 5) : []);
    if (config.aiSpam && rating && identities.length) {
      await update('channelRatings', previous => {
        const next = {...previous};
        const at = Date.now();
        for (const id of identities) {
          if (!next[id] || rating.score < next[id].score) next[id] = {...rating, at};
        }
        const keys = Object.keys(next).sort((a, b) => next[b].at - next[a].at);
        for (const id of keys.slice(3000)) delete next[id];
        return next;
      });
    }
    return analysis;
  }
  if (!config.enabled || !config.factCheck) throw new Error('Aktivera faktakontroll i kontrollpanelen.');
  if (message.type === 'factSearch') {
    const claim = clean(message.claim, 350);
    if (!values.factKey || !(await has(FACT_PERMISSION))) throw new Error('Anslut Google Fact Check i kontrollpanelen, eller lägg till en källa manuellt.');
    if (claim.length < 12) throw new Error('Ange ett konkret påstående med minst 12 tecken.');
    return searchClaims(claim, values.factKey);
  }
  if (message.type === 'verdict') {
    const claim = clean(message.claim, 350);
    const source = evidenceUrl(clean(message.source, 1500));
    const status = message.status;
    if (status !== 'clear' && (!['false', 'uncertain'].includes(status) || claim.length < 12 || (status === 'false' && !source))) {
      throw new Error('Ange ett konkret påstående och en HTTPS-källa för källgranskade felaktigheter.');
    }
    await update('verdicts', value => {
      const next = {...value};
      if (status === 'clear') delete next[message.id];
      else next[message.id] = {status, claim, source, at: Date.now()};
      return next;
    });
    return null;
  }
  throw new Error('Okänd åtgärd.');
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  handle(message, sender).then(data => respond({ok: true, data}), error => respond({ok: false, error: error.message}));
  return true;
});
