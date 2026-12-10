import assert from 'node:assert/strict';
import {test} from 'node:test';

test('Ollama-bedömningen sparar kanalens identiteter och återanvänder videoanalysen', async () => {
  const values = {settings: {ollama: true, model: 'lokal'}};
  let onMessage;
  let analysisCalls = 0;
  globalThis.chrome = {
    storage: {local: {
      get: async keys => Object.fromEntries([keys].flat().map(key => [key, values[key]])),
      set: async entries => Object.assign(values, entries)
    }},
    permissions: {contains: async () => true},
    runtime: {
      getURL: () => 'chrome-extension://test/',
      onMessage: {addListener: listener => { onMessage = listener; }}
    }
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    if (url.endsWith('/api/tags')) return Response.json({models: [{name: 'lokal'}]});
    assert.ok(url.endsWith('/api/chat'));
    analysisCalls++;
    const content = JSON.stringify({risk: 78, reason: 'Misstänkt fabricering', aiDisclosure: '', claims: []});
    return new Response(JSON.stringify({done: true, message: {content}}) + '\n');
  };
  try {
    await import('../background.js');
    const analyze = channel => new Promise(resolve => onMessage({
      type: 'analyze', id: 'gbcdefghijk', title: 'Testvideo', channel
    }, {url: 'https://www.youtube.com/'}, resolve));
    const channelId = 'UC1234567890123456789012';
    const first = await analyze([channelId]);
    assert.equal(first.data.source, 'ollama');
    assert.ok(first.data.elapsedMs >= 0);
    assert.equal(values.channelRatings['id:' + channelId].score, 22);
    const second = await analyze([channelId, 'https://www.youtube.com/@kanalen']);
    assert.equal(second.data.source, 'cache');
    assert.equal(second.data.elapsedMs, undefined);
    assert.equal(values.channelRatings['handle:@kanalen'].videoId, 'gbcdefghijk');
    assert.equal(analysisCalls, 1);
  } finally {
    globalThis.fetch = realFetch;
    delete globalThis.chrome;
  }
});
