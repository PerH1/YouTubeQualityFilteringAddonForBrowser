(() => {
  const {settings, channelList, channelToken, adGuardVideoFilter} = YQF;
  const $ = id => document.getElementById(id);
  const local = chrome.storage.local;
  const toggles = ['enabled','aiSpam','clickbait','hideShorts','showScores','prioritize','ollama','factCheck','blockFalse'];
  const OLLAMA = 'http://127.0.0.1/*';
  const FACT = 'https://factchecktools.googleapis.com/*';
  let config = settings();
  let until = 0;
  let foundModels = [];
  let revealTimer;

  async function send(message) {
    const reply = await chrome.runtime.sendMessage(message);
    if (!reply?.ok) throw new Error(reply?.error || 'Tillägget svarade inte.');
    return reply.data;
  }

  function run(action, success = '') {
    const status = $('status');
    status.classList.remove('error');
    return Promise.resolve().then(action).then(text => { status.textContent = typeof text === 'string' ? text : success; }).catch(error => {
      status.classList.add('error');
      status.textContent = error.message;
    });
  }

  function apply(value, refreshLists = false) {
    config = settings(value);
    for (const id of toggles) $(id).checked = config[id];
    $('mode').textContent = config.enabled ? 'Filtret är aktivt' : 'Filtret är avstängt';
    $('threshold').value = config.threshold;
    $('thresholdValue').textContent = config.threshold + ' / 100';
    $('homeColumns').value = String(config.homeColumns);
    if (refreshLists) for (const id of ['blocked','trusted']) $(id).value = config[id].join('\n');
    renderModels();
  }

  function renderModels() {
    const names = new Set([config.model, ...foundModels].filter(Boolean));
    const select = $('model');
    select.replaceChildren(new Option('Välj modell', ''), ...[...names].map(name => new Option(name, name)));
    select.value = config.model;
  }

  function drawCounts(counts = {}) {
    $('analyzed').textContent = (counts.analyzed || 0).toLocaleString('sv-SE');
    $('blockedCount').textContent = (counts.blocked || 0).toLocaleString('sv-SE');
  }

  function drawReveal() {
    clearTimeout(revealTimer);
    const remaining = until - Date.now();
    $('reveal').textContent = remaining > 0 ? 'Dölj filtrerade igen' : 'Visa filtrerade i 10 minuter';
    if (remaining > 0) revealTimer = setTimeout(drawReveal, remaining + 20);
  }

  const save = (patch, replace = false) => send({type: 'settings', patch, replace});
  async function loadModels() {
    foundModels = await send({type: 'models'});
    renderModels();
    return foundModels.length ? 'Hittade ' + foundModels.length + ' lokala modeller.' : 'Ollama svarar. Installera en lokal modell.';
  }

  for (const id of toggles) $(id).addEventListener('change', () => {
    const checked = $(id).checked;
    // The permission request must start inside the click/change gesture.
    const permission = id === 'ollama' && checked ? chrome.permissions.request({origins: [OLLAMA]}) : Promise.resolve(true);
    run(async () => {
      if (!(await permission)) {
        $(id).checked = false;
        throw new Error('Åtkomst till localhost godkändes inte.');
      }
      await save({[id]: checked});
      if (id === 'ollama' && checked) return loadModels();
    }, 'Sparat.');
  });

  $('threshold').addEventListener('input', () => { $('thresholdValue').textContent = $('threshold').value + ' / 100'; });
  $('threshold').addEventListener('change', () => run(() => save({threshold: Number($('threshold').value)}).then(() => ''), 'Sparat.'));
  $('homeColumns').addEventListener('change', () => {
    const value = $('homeColumns').value;
    const homeColumns = value === 'auto' || value === 'youtube' ? value : Number(value);
    run(() => save({homeColumns}), 'Sparat.');
  });
  $('model').addEventListener('change', () => run(() => save({model: $('model').value}).then(() => ''), 'Modellen är sparad.'));
  $('loadModels').addEventListener('click', () => {
    const permission = chrome.permissions.request({origins: [OLLAMA]});
    run(async () => {
      if (!(await permission)) throw new Error('Åtkomst till localhost godkändes inte.');
      return loadModels();
    });
  });
  $('reveal').addEventListener('click', () => run(async () => {
    await local.set({revealUntil: Date.now() < until ? 0 : Date.now() + 600000});
    return 'Svartlistade kanaler förblir dolda.';
  }));
  $('saveLists').addEventListener('click', () => run(async () => {
    const blocked = $('blocked').value.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
    const trusted = $('trusted').value.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
    if (blocked.some(entry => !channelToken(entry)) || trusted.some(entry => !channelToken(entry) || channelToken(entry).startsWith('name:'))) {
      throw new Error('Kontrollera kanaladresserna. Vitlistan kräver @handle, kanal-ID eller kanal-URL.');
    }
    const value = await save({blocked: channelList(blocked), trusted: channelList(trusted, true)});
    apply(value, true);
  }, 'Kanallistorna är sparade.'));

  $('saveKey').addEventListener('click', () => {
    const key = $('factKey').value.trim();
    if (!key || key.length > 200) { run(() => { throw new Error('Ange en giltig API-nyckel.'); }); return; }
    const permission = chrome.permissions.request({origins: [FACT]});
    run(async () => {
      if (!(await permission)) throw new Error('Åtkomst till Google godkändes inte.');
      await local.set({factKey: key});
      $('factKey').value = '';
      $('factKey').placeholder = 'Nyckeln är sparad';
    }, 'Google Fact Check är anslutet.');
  });
  $('removeKey').addEventListener('click', () => run(async () => {
    await local.remove('factKey');
    await chrome.permissions.remove({origins: [FACT]});
    $('factKey').value = '';
    $('factKey').placeholder = 'Valfri, sparas lokalt';
  }, 'Google Fact Check är frånkopplat.'));

  function download(name, text, type) {
    const uri = URL.createObjectURL(new Blob([text], {type}));
    const link = document.createElement('a');
    link.href = uri;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(uri), 1000);
  }

  async function filterHistory() {
    const {counts, filterLog} = await local.get(['counts', 'filterLog']);
    const history = {...filterLog};
    for (const [id, flags] of Object.entries(counts?.recent || {})) {
      if ((flags & 2) && !history[id]) history[id] = {reason: 'Tidigare filtrering. Orsak saknas.'};
    }
    return history;
  }

  $('export').addEventListener('click', () => run(() => {
    download('youtube-quality-filter.json', JSON.stringify({version: 1, settings: config}, null, 2), 'application/json');
  }, 'Inställningarna är exporterade.'));
  $('exportLog').addEventListener('click', () => run(async () => {
    const history = await filterHistory();
    download('youtube-filtreringslogg.json', JSON.stringify(history, null, 2), 'application/json');
  }, 'Filtreringsloggen är exporterad.'));
  $('exportAdGuard').addEventListener('click', () => run(async () => {
    const history = await filterHistory();
    download('youtube-quality-filter-adguard.txt', adGuardVideoFilter(Object.keys(history)), 'text/plain');
  }, 'AdGuard-listan är exporterad.'));
  $('import').addEventListener('click', () => $('file').click());
  $('file').addEventListener('change', () => {
    const file = $('file').files[0];
    $('file').value = '';
    if (!file) return;
    run(async () => {
      if (file.size > 500000) throw new Error('Inställningsfilen är för stor.');
      let data;
      try { data = JSON.parse(await file.text()); } catch { throw new Error('Filen innehåller ogiltig JSON.'); }
      if (data?.version !== 1 || typeof data.settings !== 'object' || !Array.isArray(data.settings?.blocked) ||
          !Array.isArray(data.settings?.trusted)) throw new Error('Filen har inte tilläggets inställningsformat.');
      const next = settings(data.settings);
      if (next.ollama && !(await chrome.permissions.contains({origins: [OLLAMA]}))) next.ollama = false;
      apply(await save(next, true), true);
    }, 'Inställningarna har importerats.');
  });
  $('reset').addEventListener('click', () => {
    if (!confirm('Återställa filter och kanallistor till standard?')) return;
    run(async () => {
      apply(await save({}, true), true);
      await local.remove('revealUntil');
    }, 'Standardinställningarna är återställda.');
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.settings) {
      const editing = ['blocked', 'trusted'].some(id => $(id).value !== config[id].join('\n'));
      apply(changes.settings.newValue, !editing);
    }
    if (changes.counts) drawCounts(changes.counts.newValue);
    if (changes.revealUntil) { until = changes.revealUntil.newValue || 0; drawReveal(); }
  });

  $('origin').value = chrome.runtime.getURL('').replace(/\/$/, '');
  run(async () => {
    const data = await local.get(['settings','counts','revealUntil','factKey']);
    apply(data.settings, true);
    drawCounts(data.counts);
    until = data.revealUntil || 0;
    drawReveal();
    if (data.factKey) $('factKey').placeholder = 'Nyckeln är sparad';
  });
})();
