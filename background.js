import './core.js';
import {FACT_PERMISSION, evidenceUrl, searchClaims} from './analysis.js';
const {ID, CHANNEL_ID, settings, channelToken, channelIdentities, clean} = globalThis.YQF;
const local = chrome.storage.local;
const has = origin => chrome.permissions.contains({origins: [origin]});
let writes = Promise.resolve();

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

async function handle(message, sender) {
  const ui = sender.url?.startsWith(chrome.runtime.getURL(''));
  const youtube = sender.url?.startsWith('https://www.youtube.com/');
  if (!ui && !youtube) throw new Error('Ogiltig avsändare.');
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
