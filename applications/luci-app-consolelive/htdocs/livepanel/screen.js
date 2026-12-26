'use strict';

(function () {
  const by = id => document.getElementById(id);
  // Built from the same catalog as LuCI. Pairing must work without a LuCI login.
  const catalogs = {};
  const languages = navigator.languages?.length ? navigator.languages : [navigator.language || 'en'];
  let translations = {};
  for (const language of languages) {
    const tag = language.toLowerCase();
    const base = tag.split('-')[0];
    if (base === 'en') break;
    const key = tag in catalogs ? tag : base === 'zh' && !/^zh-(tw|hk|mo|hant)(-|$)/.test(tag)
      ? 'zh-hans' : base;
    if (Object.prototype.hasOwnProperty.call(catalogs, key)) {
      translations = catalogs[key];
      document.documentElement.lang = key;
      break;
    }
  }
  const _ = text => translations[text] || text;
  document.title = _('ConsoleLive — Live Dashboard');
  by('signal').textContent = _('Waiting to pair');
  by('clock').setAttribute('aria-label', _('Local time'));
  document.querySelector('h1').textContent = _('View chat here');
  by('hint').textContent = _('Checking device address…');
  by('request').textContent = _('Request connection');
  by('manual').textContent = _('I have a code');
  by('retry').textContent = _('Check again');
  document.querySelector('label[for=code]').textContent = _('Enter the 8-digit code from the dashboard');
  by('code').setAttribute('placeholder', _('8 digits'));
  by('submit').textContent = _('Connect to dashboard');
  by('empty').textContent = _('Waiting for messages');
  by('feed').setAttribute('aria-label', _('Recent messages'));
  document.querySelector('.tools [role=group]:first-child').setAttribute('aria-label', _('Reading settings'));
  by('smaller').setAttribute('aria-label', _('Decrease font size'));
  by('larger').setAttribute('aria-label', _('Increase font size'));
  by('dark').textContent = _('Black');
  by('read').setAttribute('title', _('Read new messages with a local Chinese voice only. Use headphones.'));
  by('read').textContent = _('Read aloud');
  document.querySelector('.tools [role=group]:last-child').setAttribute('aria-label', _('Window and connection'));
  by('float').textContent = _('Pop out');
  by('full').textContent = _('Full screen');
  by('leave').textContent = _('Disconnect');
  const samples = [
    _('The picture and sound are clear'),
    _('What a turn!'),
    _('One more round!'),
    _('Can you slow down a bit here?'),
    _('I want to see the next level'),
    _('Those background sounds are great on headphones'),
    _('Which route are you taking today?'),
    _('How does the controller vibration feel?')
  ];

  const form = by('form'), code = by('code'), feed = by('feed');
  const labels = { demo:_('Sample'), bili:_('Bilibili Live'), douyin:_('Douyin'), ext:_('Live Management') };
  const request = by('request'), manual = by('manual'), retry = by('retry');
  const problem = by('problem'), hint = by('hint');
  let token = '', job = 0, generation = 0, wake = null, base = 32, zoom = 0, retryAt = 0;
  let mini = null, voice = null, cursor = 0, spoken = 0;
  const pip = window.documentPictureInPicture;
  const speech = window.speechSynthesis;
  const visibleMini = () => mini && !mini.win.closed && !mini.win.document.hidden;
  const watching = () => !document.hidden || visibleMini();
  const feedback = message => { by('feedback').textContent = message; };
  const fmt = date => [date.getHours(), date.getMinutes()].map(n => ('0' + n).slice(-2)).join(':');

  function signal(text, mode) {
    if (by('signal').textContent !== text) by('signal').textContent = text;
    by('signal').className = mode || '';
  }

  async function send(fields, leaving) {
    const timeout = new AbortController();
    const limit = setTimeout(() => timeout.abort(), 4200);
    try {
      const res = await fetch('/cgi-bin/livepanel', {
        method:'POST', body:JSON.stringify(fields), cache:'no-store', credentials:'omit',
        headers:{'Content-Type':'application/json'}, redirect:'error', referrerPolicy:'no-referrer',
        signal:timeout.signal, keepalive:!!leaving
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'denied');
      return data;
    } finally { clearTimeout(limit); }
  }

  function clear() {
    feed.textContent = '';
    by('empty').hidden = false;
    by('expiry').textContent = '';
    if (mini) {
      mini.feed.textContent = '';
      mini.state.textContent = '';
      mini.empty.hidden = false;
    }
  }

  function silence() {
    const stop = speech && voice;
    spoken = 0;
    voice = null;
    if (stop) speech.cancel();
    by('read').textContent = _('Read aloud');
    by('read').setAttribute('aria-pressed', 'false');
  }

  function localVoices() {
    try {
      return speech.getVoices().filter(v => v.localService === true && /^(zh|cmn)(-|$)/i.test(v.lang));
    } catch { return []; }
  }

  function speak(rows) {
    const last = rows[rows.length - 1];
    const fresh = last && last.id > cursor;
    if (last) cursor = Math.max(cursor, last.id);
    if (!voice) return;
    const selected = localVoices().find(v => v.voiceURI === voice.voiceURI);
    if (!selected) {
      silence();
      feedback(_('Reading stopped. No local Chinese voice is available.'));
      return;
    }
    if (spoken && !rows.some(row => row.id === spoken)) {
      spoken = 0;
      speech.cancel();
    }
    // No backlog, no markup, and no automatic default voice.
    if (!fresh || speech.speaking || speech.pending || /[<>]/.test(last.text)) return;
    const line = new SpeechSynthesisUtterance(Array.from(last.text).slice(0, 64).join(''));
    line.voice = selected;
    line.lang = selected.lang;
    spoken = last.id;
    line.onerror = () => {
      if (spoken !== last.id || !voice) return;
      silence();
      feedback(_('Reading stopped. Check your local Chinese voice.'));
    };
    try { speech.speak(line); } catch { line.onerror(); }
  }

  function closeMini() {
    const current = mini;
    if (!current) return;
    mini = null;
    current.feed.textContent = '';
    current.state.textContent = '';
    if (!current.win.closed) current.win.close();
    by('float').textContent = _('Pop out');
    by('float').setAttribute('aria-pressed', 'false');
  }

  async function toggleMini() {
    if (mini) { closeMini(); syncVisibility(); return; }
    if (!token) return;
    const owner = token;
    const button = by('float');
    button.disabled = true;
    let win;
    try {
      win = await pip.requestWindow({width:440, height:254});
      if (owner !== token || win.closed) { win.close(); return; }
      const doc = win.document;
      doc.documentElement.lang = document.documentElement.lang;
      doc.title = _('ConsoleLive Chat');
      // The new window starts at about:blank. Reuse the trusted, loaded stylesheet.
      const rules = document.querySelector('link[rel=stylesheet]').sheet.cssRules;
      const style = new win.CSSStyleSheet();
      style.replaceSync(Array.from(rules, rule => rule.cssText).join('\n'));
      doc.adoptedStyleSheets = [style];
      doc.body.className = document.body.classList.contains('black') ? 'mini black' : 'mini';
      const top = doc.createElement('header'), title = doc.createElement('strong');
      const state = doc.createElement('span'), stop = doc.createElement('button');
      title.textContent = _('Live Dashboard');
      state.textContent = _('Connecting…');
      stop.textContent = _('Disconnect');
      stop.onclick = leave;
      top.append(title, state, stop);
      const rows = doc.createElement('div'), empty = doc.createElement('div');
      rows.id = 'feed';
      rows.setAttribute('role','log');
      empty.id = 'empty';
      empty.textContent = _('Waiting for messages');
      doc.body.append(top, rows, empty);
      mini = {win, feed:rows, state, empty};
      button.textContent = _('Close pop-out');
      button.setAttribute('aria-pressed', 'true');
      win.addEventListener('pagehide', () => {
        if (mini && mini.win === win) { closeMini(); syncVisibility(); }
      }, {once:true});
      doc.addEventListener('visibilitychange', () => {
        if (mini && mini.win === win) syncVisibility();
      });
      syncVisibility();
    } catch {
      if (win && !win.closed) win.close();
      if (owner === token) feedback(_('Could not open the chat window. Try updating your desktop browser.'));
    } finally { button.disabled = false; }
  }

  function size(delta) {
    // Use the same limit for rendering and controls. Start each step from
    // the visible size, including after a rotation or a large saved default.
    const limit = Math.max(20, Math.min(84, Math.floor(Math.min(innerWidth, innerHeight) / 7)));
    const current = Math.min(limit, Math.max(20, base + zoom));
    const next = Math.min(limit, Math.max(20, current + delta));
    if (delta) zoom = next - base;
    document.documentElement.style.setProperty('--font', next + 'px');
    if (mini && !mini.win.closed)
      mini.win.document.documentElement.style.setProperty('--font', Math.max(16, Math.round(next * .67)) + 'px');
    by('larger').disabled = next >= limit;
    by('smaller').disabled = next <= 20;
  }

  function render(data) {
    by('pair').hidden = true;
    by('board').hidden = false;
    base = data.size || 32;
    size(0);
    signal(data.demo ? _('Sample chat') : data.sources.length ? _('Connected') : _('Waiting for messages…'),
           data.demo ? 'demo' : data.sources.length ? 'good' : '');
    by('expiry').textContent = (data.demo ? _('Demo ends in %d min') : _('Pairing expires in %d min'))
      .replace('%d', () => Math.ceil(data.remain / 60));
    // Only the server's built-in samples have a translation index.
    const rows = data.demo ? data.rows.map(row => row.source === 'demo' && Number.isInteger(row.sample)
      ? { ...row, text:samples[row.sample] || row.text } : row) : data.rows;
    if (!document.hidden) paint(feed, by('empty'), rows);
    if (visibleMini()) {
      mini.state.textContent = by('signal').textContent;
      paint(mini.feed, mini.empty, rows.slice(-5));
    }
    speak(rows);
  }

  function paint(container, empty, items) {
    const doc = container.ownerDocument;
    const ids = new Set(items.map(item => String(item.id)));
    const present = new Set();
    for (const row of Array.from(container.children)) {
      if (!ids.has(row.dataset.id)) row.remove();
      else present.add(row.dataset.id);
    }
    for (const item of items) {
      if (present.has(String(item.id))) continue;
      const row = doc.createElement('div');
      row.className = 'entry';
      row.dataset.id = String(item.id);
      const time = doc.createElement('time');
      time.textContent = fmt(new Date(item.at * 1000));
      const tag = doc.createElement('span');
      tag.className = 'tag ' + item.source;
      tag.textContent = labels[item.source];
      const text = doc.createElement('span');
      text.className = 'line';
      text.textContent = item.text;
      row.append(time);
      if (item.source !== 'demo') row.append(tag);
      row.append(text);
      container.append(row);
    }
    empty.hidden = !!items.length;
  }

  async function stayAwake() {
    if (!document.hidden && token && navigator.wakeLock && !wake) {
      try {
        const lock = await navigator.wakeLock.request('screen');
        if (token && !document.hidden) {
          wake = lock;
          lock.addEventListener('release', () => { if (wake === lock) wake = null; });
        } else await lock.release();
      } catch { /* The browser may not support this display mode. */ }
    }
  }

  function reset(message) {
    generation++;
    clearTimeout(job);
    if (wake) wake.release().catch(() => {});
    wake = null; token = ''; zoom = 0; cursor = 0;
    clear();
    silence();
    closeMini();
    feedback('');
    by('board').hidden = true;
    by('pair').hidden = false;
    code.value = '';
    by('notice').textContent = '';
    problem.textContent = message || '';
    form.hidden = true;
    clearTimeout(retryAt);
    request.hidden = manual.hidden = false;
    request.textContent = _('Request connection');
    hint.textContent = _('Request a connection to show this device address on the router’s Live Dashboard page.');
    signal(_('Waiting to pair'));
  }

  async function poll() {
    const rev = generation;
    if (!token || !watching()) return;
    try {
      const data = await send({ action:'feed', token });
      if (rev !== generation || !watching()) return;
      render(data);
      job = setTimeout(poll, 1800);
    } catch (err) {
      if (rev === generation) reset(_('Disconnected. Check that the dashboard still has chat, then request a new connection.'));
    }
  }

  async function identify() {
    if (window !== window.top || location.protocol !== 'https:') {
      hint.textContent = _('Open this page directly using a trusted HTTPS URL.');
      return;
    }
    const rev = ++generation;
    retry.hidden = true;
    problem.textContent = '';
    hint.textContent = _('Checking device address…');
    try {
      const info = await send({ action:'identify' });
      if (rev !== generation) return;
      hint.textContent = _('Request a connection to show this device address on the router’s Live Dashboard page.');
      by('ip').textContent = info.ip;
      by('ip').hidden = request.hidden = manual.hidden = false;
      code.disabled = by('submit').disabled = false;
    } catch (err) {
      if (rev !== generation) return;
      hint.textContent = err.message === 'stopped'
        ? _('On the router, enable the dashboard under Services → ConsoleLive → Live Dashboard.')
        : _('Cannot reach the dashboard. Join the LAN selected on the router and check the dashboard URL.');
      retry.hidden = false;
    }
  }

  function enterCode(sent) {
    form.hidden = false;
    manual.hidden = true;
    hint.textContent = sent
      ? _('On the router’s Live Dashboard page, check the address below and select Allow and generate code.')
      : _('Check that the code was issued for the address below. Each code works only once.');
    request.hidden = sent;
    signal(sent ? _('Connection requested') : _('Waiting to pair'));
    clearTimeout(retryAt);
    if (sent) retryAt = setTimeout(() => {
      if (token) return;
      request.hidden = false;
      request.textContent = _('Request again');
      signal(_('Waiting to pair'));
      hint.textContent = _('Request again if the device no longer appears on the dashboard, or enter your existing code.');
    }, 120000);
    problem.textContent = by('notice').textContent = code.value = '';
    code.removeAttribute('aria-invalid');
    code.focus();
  }
  retry.onclick = identify;
  manual.onclick = () => enterCode(false);
  request.onclick = async () => {
    const rev = ++generation;
    request.disabled = manual.disabled = code.disabled = by('submit').disabled = true;
    problem.textContent = by('notice').textContent = '';
    try {
      const answer = await send({action:'request'});
      if (rev !== generation) return;
      by('ip').textContent = answer.ip;
      code.disabled = false;
      enterCode(true);
    } catch {
      if (rev === generation)
        problem.textContent = _('Check that chat is ready and no other device is connected. You can also enter the address above manually on the dashboard.');
    } finally {
      request.disabled = manual.disabled = code.disabled = by('submit').disabled = false;
    }
  };

  // maxlength would truncate grouped codes before input fires. Keep leading zeros.
  code.addEventListener('input', () => {
    by('notice').textContent = '';
    code.removeAttribute('aria-invalid');
    if (/\s/.test(code.value)) {
      const caret = code.value.slice(0, code.selectionStart).replace(/\s/g, '').length;
      code.value = code.value.replace(/\s/g, '');
      code.setSelectionRange(caret, caret);
    }
  });
  code.addEventListener('invalid', event => {
    event.preventDefault();
    code.setAttribute('aria-invalid', 'true');
    by('notice').textContent = _('Enter exactly 8 digits.');
    code.focus();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const value = code.value;
    if (!/^[0-9]{8}$/.test(value) || code.disabled) return;
    const rev = ++generation;
    request.disabled = code.disabled = by('submit').disabled = true;
    code.value = '';
    by('notice').textContent = '';
    try {
      const data = await send({ action:'pair', code:value });
      if (rev !== generation) return;
      token = data.token;
      clearTimeout(retryAt);
      if (!document.hidden) {
        render(data);
        stayAwake();
        job = setTimeout(poll, 1800);
      }
    } catch {
      if (rev === generation) {
        by('notice').textContent = _('Pairing failed. Check the address and 8 digits. Request a new code if it expired.');
        request.hidden = false;
        request.textContent = _('Request again');
      }
    } finally {
      request.disabled = code.disabled = by('submit').disabled = false;
      if (!token && rev === generation) code.focus();
    }
  });

  function leave() {
    const old = token;
    reset('');
    if (old) send({ action:'leave', token:old }, true).catch(() => {});
  }
  by('float').hidden = !(pip && pip.requestWindow);
  by('float').onclick = toggleMini;
  function updateVoices() {
    const voices = localVoices();
    by('read').hidden = !window.SpeechSynthesisUtterance || !voices.length;
    if (voice && !voices.some(v => v.voiceURI === voice.voiceURI)) {
      silence();
      feedback(_('Reading stopped. No local Chinese voice is available.'));
    }
  }
  if (speech && speech.getVoices) {
    speech.addEventListener?.('voiceschanged', updateVoices);
    updateVoices();
  }
  by('read').onclick = () => {
    if (voice) { silence(); feedback(''); return; }
    voice = localVoices()[0];
    if (!voice) {
      feedback(_('Install an offline Chinese voice on this device to read messages aloud.'));
      return;
    }
    by('read').textContent = _('Stop reading');
    by('read').setAttribute('aria-pressed', 'true');
    feedback(_('Only new messages will be read. Use headphones so your microphone does not pick them up.'));
  };
  by('leave').onclick = leave;
  by('smaller').onclick = () => size(-4);
  by('larger').onclick = () => size(4);
  window.addEventListener('resize', () => { if (token) size(0); });
  by('dark').onclick = () => {
    const black = document.body.classList.toggle('black');
    by('dark').textContent = black ? _('Dark') : _('Black');
    if (mini && !mini.win.closed) mini.win.document.body.classList.toggle('black', black);
  };
  by('full').hidden = !document.fullscreenEnabled;
  by('full').onclick = () => {
    const action = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
    action.catch(() => {});
  };
  document.addEventListener('fullscreenchange', () => {
    by('full').textContent = document.fullscreenElement ? _('Exit full screen') : _('Full screen');
  });
  function syncVisibility() {
    if (!token) return;
    generation++;
    clearTimeout(job);
    if (document.hidden) {
      feed.textContent = '';
      by('expiry').textContent = '';
    }
    if (mini && !visibleMini()) mini.feed.textContent = '';
    if (!watching()) {
      clear();
      silence();
      feedback('');
    } else { poll(); stayAwake(); }
  }
  document.addEventListener('visibilitychange', syncVisibility);
  window.addEventListener('pagehide', leave);
  const clock = () => { by('clock').textContent = fmt(new Date()); };
  clock(); setInterval(clock, 10000);
  identify();
}());
