'use strict';
/* سِتر — دفتر ليلي، كل حاجة على الموبايل، مفيش شبكة. */

(function () {
  /* ---------------- قاعدة البيانات ---------------- */

  const DB_NAME = 'noon-diary';
  const DB_VER = 2;
  let db = null;

  function idbOpen() {
    return new Promise(function (res, rej) {
      const r = indexedDB.open(DB_NAME, DB_VER);
      r.onupgradeneeded = function () {
        const d = r.result;
        if (!d.objectStoreNames.contains('pages')) d.createObjectStore('pages', { keyPath: 'date' });
        if (!d.objectStoreNames.contains('audio')) d.createObjectStore('audio', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'key' });
        if (!d.objectStoreNames.contains('photos')) d.createObjectStore('photos', { keyPath: 'id' });
      };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
  }

  function store(name, mode) { return db.transaction(name, mode).objectStore(name); }
  function wrap(r) {
    return new Promise(function (res, rej) {
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
  }
  const idbGet = (s, k) => wrap(store(s, 'readonly').get(k));
  const idbPut = (s, v) => wrap(store(s, 'readwrite').put(v));
  const idbDel = (s, k) => wrap(store(s, 'readwrite').delete(k));
  const idbAll = (s) => wrap(store(s, 'readonly').getAll());

  /* ---------------- التشفير ---------------- */

  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const ITER = 210000;

  async function deriveKey(pin, salt) {
    const base = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: salt, iterations: ITER, hash: 'SHA-256' },
      base,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  async function seal(key, data) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const buf = typeof data === 'string' ? enc.encode(data) : data;
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, key, buf);
    return { iv: iv, ct: ct };
  }

  async function open_(key, iv, ct) {
    return crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(iv) }, key, ct);
  }

  /* ---------------- أدوات ---------------- */

  const $ = (sel) => document.querySelector(sel);

  function el(tag, cls) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    return n;
  }

  function dayKey(d) {
    const x = d || new Date();
    const p = (n) => String(n).padStart(2, '0');
    return x.getFullYear() + '-' + p(x.getMonth() + 1) + '-' + p(x.getDate());
  }

  const dayFmt = new Intl.DateTimeFormat('ar-EG', { weekday: 'long', day: 'numeric', month: 'long' });

  function prettyDate(key) {
    const d = new Date(key + 'T12:00:00');
    return dayFmt.format(d);
  }

  function arDigits(n) {
    return String(n).replace(/[0-9]/g, (c) => '٠١٢٣٤٥٦٧٨٩'[+c]);
  }

  function nightsLabel(n) {
    if (!n) return 'لسه مفيش ليلة';
    if (n === 1) return 'ليلة واحدة';
    if (n === 2) return 'ليلتين';
    if (n <= 10) return arDigits(n) + ' ليالي';
    return arDigits(n) + ' ليلة';
  }

  function fmtDur(s) {
    s = Math.max(0, Math.round(s || 0));
    if (s < 60) {
      if (s === 1) return 'ثانية واحدة';
      if (s === 2) return 'ثانيتين';
      return arDigits(s) + (s <= 10 ? ' ثواني' : ' ثانية');
    }
    const m = Math.floor(s / 60);
    return arDigits(m + ':' + String(s % 60).padStart(2, '0'));
  }

  /* ---------------- الحالة ---------------- */

  const state = {
    key: null,
    dekRaw: null,
    autoLock: 0,
    today: dayKey(),
    pages: new Map(),   // date -> {text, audios:[{id,mime,dur,at}]}
    dates: [],
    viewDate: null,
    current: null,
    busy: false,
    nights: 0,
    frame: 'plain',
    theme: 'light',
    scene: 'none',
    night: false,
    nightAuto: true,
    pad: 'plain',
    padColor: 'paper',
    photoUrls: new Map()
  };

  let pinBuf = '';
  let setupStage = 'choose';
  let firstPin = '';
  let wrongTries = 0;
  let lockedUntil = 0;
  let saveTimer = null;

  /* ---------------- شاشات ---------------- */

  function show(id) {
    ['screen-setup', 'screen-lock', 'screen-home', 'screen-page', 'screen-code'].forEach(function (s) {
      const n = document.getElementById(s);
      if (n) n.hidden = s !== id;
    });
  }

  /* ---------------- لوحة الأرقام ---------------- */

  function buildKeypad(host, onDigit, onErase) {
    host.replaceChildren();
    const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
    keys.forEach(function (k) {
      const b = el('button', 'key');
      b.type = 'button';
      b.textContent = arDigits(k);
      b.dataset.digit = k;
      b.setAttribute('aria-label', arDigits(k));
      b.addEventListener('click', function () { onDigit(k); });
      host.appendChild(b);
    });
    const empty = el('button', 'key ghost');
    empty.type = 'button';
    empty.tabIndex = -1;
    host.appendChild(empty);
    const zero = el('button', 'key');
    zero.type = 'button';
    zero.textContent = arDigits('0');
    zero.dataset.digit = '0';
    zero.setAttribute('aria-label', arDigits('0'));
    zero.addEventListener('click', function () { onDigit('0'); });
    host.appendChild(zero);
    const del = el('button', 'key ghost');
    del.type = 'button';
    del.textContent = 'امسحي';
    del.addEventListener('click', function () { onErase(); });
    host.appendChild(del);
  }

  function paintDots(host, n) {
    const dots = host.querySelectorAll('i');
    dots.forEach(function (d, i) { d.classList.toggle('on', i < n); });
  }

  function say(host, msg) {
    host.textContent = msg || '';
    host.classList.toggle('show', !!msg);
  }

  function shake(node) {
    node.classList.remove('shake');
    void node.offsetWidth;
    node.classList.add('shake');
  }

  /* ---------------- الإعداد ---------------- */

  function initSetup() {
    show('screen-setup');
    pinBuf = '';
    setupStage = 'choose';
    firstPin = '';
    paintDots($('#setup-dots'), 0);
    say($('#setup-error'), '');
    $('#setup-instruction').textContent = 'اختاري ٤ أرقام، وانتي بس اللي تعرفيهم.';
    buildKeypad($('#setup-keypad'), setupDigit, setupErase);
  }

  function setupDigit(d) {
    if (pinBuf.length >= 4) return;
    pinBuf += d;
    paintDots($('#setup-dots'), pinBuf.length);
    if (pinBuf.length === 4) setTimeout(stepSetup, 140);
  }

  function setupErase() {
    pinBuf = pinBuf.slice(0, -1);
    paintDots($('#setup-dots'), pinBuf.length);
  }

  async function stepSetup() {
    if (setupStage === 'choose') {
      firstPin = pinBuf;
      pinBuf = '';
      setupStage = 'confirm';
      paintDots($('#setup-dots'), 0);
      $('#setup-instruction').textContent = 'تاني، نفس الأربع أرقام.';
      say($('#setup-error'), '');
      return;
    }
    if (pinBuf !== firstPin) {
      setupStage = 'choose';
      firstPin = '';
      pinBuf = '';
      paintDots($('#setup-dots'), 0);
      $('#setup-instruction').textContent = 'اختاري ٤ أرقام، وانتي بس اللي تعرفيهم.';
      say($('#setup-error'), 'الرقمين مش زي بعض. نبدأ من الأول.');
      shake($('.veil'));
      return;
    }
    const pin = pinBuf;
    pinBuf = '';
    if (setupPurpose === 'change') await changePin(pin);
    else await createLock(pin);
  }

  /* المفتاح اللي بيفتح البيانات (DEK) بيتخزن ملفوف مرتين: مرة بالأرقام، ومرة بكود الاسترجاع.
     تغيير الأرقام بيلف نفس المفتاح من جديد، فالبيانات مش بتتعاد تشفيرها. */

  const CODE_AB = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

  function newRecoveryCode() {
    const a = crypto.getRandomValues(new Uint8Array(12));
    let t = '';
    for (let i = 0; i < 12; i++) t += CODE_AB[a[i] % CODE_AB.length];
    return t.slice(0, 4) + '-' + t.slice(4, 8) + '-' + t.slice(8, 12);
  }

  function normCode(v) {
    return (v || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  }

  function importDek(raw) {
    return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  }

  async function makeRecovery(dekRaw) {
    const code = newRecoveryCode();
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const k = await deriveKey(normCode(code), salt);
    const w = await seal(k, dekRaw);
    await idbPut('meta', { key: 'recovery', salt: salt, iv: w.iv, ct: w.ct, at: Date.now() });
    return code;
  }

  async function wrapPin(pin, dekRaw) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const k = await deriveKey(pin, salt);
    const w = await seal(k, dekRaw);
    await idbPut('meta', { key: 'lock', salt: salt, iv: w.iv, ct: w.ct, created: Date.now(), wrapped: true });
  }

  async function createLock(pin) {
    const dekRaw = crypto.getRandomValues(new Uint8Array(32));
    await wrapPin(pin, dekRaw);
    await idbPut('meta', { key: 'nights', value: 0 });
    state.dekRaw = dekRaw;
    state.key = await importDek(dekRaw);
    const code = await makeRecovery(dekRaw);
    showRecovery(code, afterUnlock);
  }

  function showRecovery(code, done) {
    $('#code-value').textContent = code;
    show('screen-code');
    const btn = $('#code-done');
    const handler = function () {
      btn.removeEventListener('click', handler);
      done();
    };
    btn.addEventListener('click', handler);
  }

  /* ---------------- القفل ---------------- */

  function initLock() {
    show('screen-lock');
    pinBuf = '';
    paintDots($('#lock-dots'), 0);
    say($('#lock-error'), '');
    buildKeypad($('#lock-keypad'), lockDigit, lockErase);
    idbGet('meta', 'nights').then(function (r) {
      const n = r && r.value ? r.value : 0;
      $('#lock-nights').textContent = nightsLabel(n);
    });
    idbGet('meta', 'hardLock').then(function (r) {
      const locked = !!(r && r.at);
      $('#lock-keypad').hidden = locked;
      const ins = $('#screen-lock .instruction');
      if (ins) ins.textContent = locked ? 'الدفتر اتقفل بعد محاولات كتير.' : 'اكتبي الأربع أرقام';
      if (locked) {
        const err = $('#lock-error');
        err.textContent = 'افتحيه بكود الاسترجاع، أو ارجعي نسخة احتياطية.';
        err.classList.add('show');
      }
    });
    checkBackupNudge();
  }

  const TWO_WEEKS = 14 * 24 * 3600 * 1000;

  async function checkBackupNudge() {
    const box = $('#lock-nudge');
    if (!box) return;
    box.hidden = true;
    const hl = await idbGet('meta', 'hardLock');
    if (hl && hl.at) return;
    const lb = await idbGet('meta', 'lastBackup');
    const lk = await idbGet('meta', 'lock');
    const base = (lb && lb.at) || (lk && lk.created) || 0;
    if (!base) return;
    const dis = await idbGet('meta', 'nudgeDismissed');
    const now = Date.now();
    if (now - base < TWO_WEEKS) return;
    if (dis && dis.at && now - dis.at < TWO_WEEKS) return;
    box.hidden = false;
  }

  function lockDigit(d) {
    if (Date.now() < lockedUntil) return;
    if (pinBuf.length >= 4) return;
    pinBuf += d;
    paintDots($('#lock-dots'), pinBuf.length);
    if (pinBuf.length === 4) setTimeout(tryUnlock, 130);
  }

  function lockErase() {
    if (Date.now() < lockedUntil) return;
    pinBuf = pinBuf.slice(0, -1);
    paintDots($('#lock-dots'), pinBuf.length);
  }

  async function tryUnlock() {
    const pin = pinBuf;
    pinBuf = '';
    const rec = await idbGet('meta', 'lock');
    if (!rec) { initSetup(); return; }
    let key = null;
    let plain = null;
    try {
      key = await deriveKey(pin, new Uint8Array(rec.salt));
      plain = await open_(key, rec.iv, rec.ct);
    } catch (e) {
      key = null;
    }
    if (!key) {
      paintDots($('#lock-dots'), 0);
      wrongTries += 1;
      const fr = await idbGet('meta', 'fails');
      const fails = (fr && fr.value ? fr.value : 0) + 1;
      await idbPut('meta', { key: 'fails', value: fails });
      if (fails >= 10) {
        await idbPut('meta', { key: 'hardLock', at: Date.now() });
        initLock();
        return;
      }
      if (wrongTries >= 5) {
        wrongTries = 0;
        lockedUntil = Date.now() + 20000;
        say($('#lock-error'), 'استني ٢٠ ثانية، وبعدها جرّبي تاني.');
        const t = setInterval(function () {
          const left = Math.ceil((lockedUntil - Date.now()) / 1000);
          if (left > 0) say($('#lock-error'), 'استني ' + arDigits(left) + ' ثانية…');
          else { clearInterval(t); say($('#lock-error'), ''); }
        }, 500);
      } else {
        say($('#lock-error'), 'الرقم غلط. جرّبي تاني.');
      }
      shake($('.veil'));
      return;
    }
    wrongTries = 0;
    await idbPut('meta', { key: 'fails', value: 0 });
    say($('#lock-error'), '');
    if (rec.wrapped) {
      state.dekRaw = new Uint8Array(plain);
      state.key = await importDek(state.dekRaw);
      await afterUnlock();
    } else {
      /* دفتر قديم: البيانات نفسها مشفّرة بالأرقام. بنحوّله لمفتاح مستقل مرة واحدة. */
      state.key = key;
      state.dekRaw = null;
      await afterUnlock();
      await migrateToDek(pin);
    }
  }

  async function migrateToDek(pin) {
    try {
      const dekRaw = crypto.getRandomValues(new Uint8Array(32));
      const dek = await importDek(dekRaw);
      const old = state.key;
      const pages = await idbAll('pages');
      for (const row of pages) {
        const plain = await open_(old, row.iv, row.ct);
        const w = await seal(dek, new Uint8Array(plain));
        await idbPut('pages', { date: row.date, iv: w.iv, ct: w.ct, updated: row.updated });
      }
      for (const name of ['audio', 'photos']) {
        const rows = await idbAll(name);
        for (const row of rows) {
          const plain = await open_(old, row.iv, row.ct);
          const w = await seal(dek, new Uint8Array(plain));
          const copy = Object.assign({}, row, { iv: w.iv, ct: w.ct });
          await idbPut(name, copy);
        }
      }
      await wrapPin(pin, dekRaw);
      state.dekRaw = dekRaw;
      state.key = dek;
      await loadPages();
      const code = await makeRecovery(dekRaw);
      showRecovery(code, function () {
        state.viewDate = state.today;
        show('screen-page');
        render(state.today, true);
        updateHeader(state.today);
        updateNav();
      });
    } catch (e) {
      toast('حصلت مشكلة في تحديث الدفتر.');
    }
  }

  let setupPurpose = 'new';
  let afterPinChange = 'page';

  function startPinChange() {
    if (!state.dekRaw) { toast('مش متاح دلوقتي.'); return; }
    setupPurpose = 'change';
    afterPinChange = 'page';
    initSetup();
    $('#setup-instruction').textContent = 'اختاري ٤ أرقام جديدة.';
  }

  async function changePin(pin) {
    await wrapPin(pin, state.dekRaw);
    setupPurpose = 'new';
    if (afterPinChange === 'recovery') {
      afterPinChange = 'page';
      await idbDel('meta', 'hardLock');
      await idbPut('meta', { key: 'fails', value: 0 });
      const code = await makeRecovery(state.dekRaw);
      showRecovery(code, async function () {
        state.viewDate = state.today;
        show('screen-page');
        refreshDates();
        render(state.today, true);
        updateHeader(state.today);
        updateNav();
      });
      return;
    }
    show('screen-page');
    toast('الأرقام اتغيرت.');
  }

  async function forgotPin() {
    const typed = await askPass({
      title: 'كود الاسترجاع',
      note: 'الكود اللي ظهرلك أول مرة، بالشكل XXXX-XXXX-XXXX.',
      yes: 'افتحي الدفتر',
      min: 8,
      err: 'الكود ناقص.'
    });
    if (!typed) return;
    const rec = await idbGet('meta', 'recovery');
    if (!rec) { toast('مفيش كود استرجاع محفوظ على الجهاز ده.'); return; }
    let dekRaw = null;
    try {
      const k = await deriveKey(normCode(typed), new Uint8Array(rec.salt));
      dekRaw = new Uint8Array(await open_(k, rec.iv, rec.ct));
    } catch (e) { dekRaw = null; }
    if (!dekRaw || dekRaw.length !== 32) { toast('الكود غلط.'); return; }
    state.dekRaw = dekRaw;
    state.key = await importDek(dekRaw);
    await loadPages();
    setupPurpose = 'change';
    afterPinChange = 'recovery';
    initSetup();
    $('#setup-instruction').textContent = 'الكود صح. اختاري أرقام جديدة للدفتر.';
  }

  async function afterUnlock() {
    state.today = dayKey();
    await loadPages();
    await loadLook();
    maybeInstall();
    state.viewDate = state.today;
    refreshDates();
    goHome();
  }

  /* ---------------- الشاشة الرئيسية والقايمة ---------------- */

  function renderHome() {
    const d = $('#home-date');
    if (d) d.textContent = prettyDate(state.today) + ' · ' + moonName(moonPhase(state.today));
    const pick = $('#photo-pick');
    if (pick) pick.hidden = true;
  }

  function goHome() {
    if (recorder) stopRec();
    saveNow();
    renderHome();
    show('screen-home');
  }

  function openTodayNow() {
    state.today = dayKey();
    state.viewDate = state.today;
    state.current = state.pages.get(state.today) || { text: '', audios: [] };
    show('screen-page');
    render(state.today, true);
    updateHeader(state.today);
    updateNav();
  }

  function openNote(date) {
    closeDrawer();
    state.today = dayKey();
    if (date === state.viewDate && !$('#screen-page').hidden) return;
    state.viewDate = date;
    state.current = state.pages.get(date) || { text: '', audios: [] };
    show('screen-page');
    render(date, true);
    updateHeader(date);
    updateNav();
  }

  function notePreview(date) {
    const d = state.pages.get(date);
    const tags = [];
    if (!d) return { text: 'فاضية', tags: tags };
    if (d.audios && d.audios.length) tags.push(d.audios.length > 1 ? arDigits(d.audios.length) + ' تسجيلات' : 'تسجيل صوتي');
    if (d.photo) tags.push('صورة');
    if (d.love) tags.push('قلب');
    const t = (d.text || '').replace(/\s+/g, ' ').trim();
    return {
      text: t ? t.slice(0, 44) + (t.length > 44 ? '…' : '') : '',
      tags: tags,
      photo: d.photo && d.photo.id ? d.photo.id : null
    };
  }

  function renderDrawer() {
    refreshDates();
    const host = $('#drawer-list');
    if (!host) return;
    host.replaceChildren();
    state.dates.forEach(function (date) {
      const pv = notePreview(date);
      const row = el('button', 'note-row');
      row.type = 'button';
      if (date === state.viewDate) row.classList.add('on');
      if (pv.photo) {
        const th = document.createElement('img');
        th.className = 'nr-thumb';
        th.alt = '';
        photoURL(pv.photo).then(function (u) { if (u) th.src = u; else th.remove(); });
        row.appendChild(th);
      }
      const col = el('span', 'nr-body');
      const dt = el('span', 'nr-date');
      dt.textContent = (date === state.today ? 'النهاردة · ' : '') + prettyDate(date);
      col.appendChild(dt);
      if (pv.text) {
        const sub = el('span', 'nr-sub');
        sub.textContent = pv.text;
        col.appendChild(sub);
      }
      if (pv.tags.length) {
        const tg = el('span', 'nr-tags');
        tg.textContent = pv.tags.join(' · ');
        col.appendChild(tg);
      }
      row.appendChild(col);
      row.addEventListener('click', function () { openNote(date); });
      host.appendChild(row);
    });
  }

  function openDrawer() {
    renderDrawer();
    const w = $('#drawer-wrap');
    if (w) w.hidden = false;
  }

  function closeDrawer() {
    const w = $('#drawer-wrap');
    if (w) w.hidden = true;
  }

  function bindHome() {
    const on = function (id, fn) {
      const n = document.getElementById(id);
      if (n) n.addEventListener('click', fn);
    };
    on('choice-write', function () {
      openTodayNow();
      const ta = document.querySelector('.writer');
      if (ta) setTimeout(function () { ta.focus(); }, 240);
    });
    on('choice-voice', function () {
      openTodayNow();
      if (!(recorder && recorder.state === 'recording')) toggleRec();
    });
    on('choice-photo', function () {
      const pick = $('#photo-pick');
      if (!pick) return;
      pick.hidden = !pick.hidden;
      if (!pick.hidden) pick.scrollIntoView({ block: 'nearest' });
    });
    on('choice-gal', function () { openTodayNow(); $('#file-gal').click(); });
    on('choice-cam', function () { openTodayNow(); $('#file-cam').click(); });
    on('btn-drawer-home', openDrawer);
    on('btn-list', openDrawer);
    on('drawer-x', closeDrawer);
    on('drawer-new', function () { closeDrawer(); openTodayNow(); });
    on('btn-home', goHome);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        const dw = $('#drawer-wrap');
        if (dw && !dw.hidden) closeDrawer();
      }
    });
    const w = $('#drawer-wrap');
    if (w) w.addEventListener('click', function (e) { if (e.target === w) closeDrawer(); });
  }

  async function loadPages() {
    state.pages = new Map();
    const rows = await idbAll('pages');
    for (const row of rows) {
      try {
        const plain = dec.decode(await open_(state.key, row.iv, row.ct));
        const data = JSON.parse(plain);
        if (data && (data.text || (data.audios && data.audios.length) || data.photo || (data.moods && data.moods.length))) state.pages.set(row.date, data);
      } catch (e) { /* سطر بايظ، مش هنوقف الدفتر */ }
    }
    state.nights = state.pages.size;
    await idbPut('meta', { key: 'nights', value: state.nights });
  }

  /* ---------------- تواريخ الصفحات ---------------- */

  function refreshDates() {
    const all = Array.from(state.pages.keys()).sort().reverse();
    state.dates = [state.today].concat(all.filter(function (d) { return d !== state.today; }));
  }

  function indexOfDate(d) {
    const i = state.dates.indexOf(d);
    return i < 0 ? 0 : i;
  }

  /* ---------------- القمر ---------------- */

  function moonPhase(key) {
    const d = new Date(key + 'T21:00:00');
    const synodic = 29.530588853;
    const known = Date.UTC(2000, 0, 6, 18, 14);
    let days = (d.getTime() - known) / 86400000;
    let p = (days % synodic) / synodic;
    if (p < 0) p += 1;
    return p;
  }

  function moonName(p) {
    if (p < 0.025 || p > 0.975) return 'محاق';
    if (p < 0.19) return 'هلال';
    if (p < 0.29) return 'تربيع أول';
    if (p < 0.44) return 'أحدب';
    if (p < 0.56) return 'بدر';
    if (p < 0.71) return 'أحدب';
    if (p < 0.81) return 'تربيع آخر';
    return 'هلال';
  }




  function moonSVG(p) {
    const r = 8, c = 10;
    const k = (1 - Math.cos(2 * Math.PI * p)) / 2;
    const waxing = p < 0.5;
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 20 20');
    svg.setAttribute('class', 'moon');
    svg.setAttribute('aria-hidden', 'true');
    const dark = document.createElementNS(NS, 'circle');
    dark.setAttribute('cx', c); dark.setAttribute('cy', c); dark.setAttribute('r', r);
    dark.setAttribute('fill', 'rgba(92,68,46,.30)');
    dark.setAttribute('stroke', 'rgba(150,116,60,.75)');
    dark.setAttribute('stroke-width', '0.9');
    svg.appendChild(dark);
    if (k > 0.004) {
      let rx = r * Math.abs(1 - 2 * k);
      if (k < 0.5) rx = Math.min(rx, r - 1.5);
      const limbSweep = waxing ? 1 : 0;
      const termSweep = (k < 0.5) ? (waxing ? 0 : 1) : (waxing ? 1 : 0);
      const d = 'M ' + c + ' ' + (c - r) +
        ' A ' + r + ' ' + r + ' 0 0 ' + limbSweep + ' ' + c + ' ' + (c + r) +
        ' A ' + rx.toFixed(2) + ' ' + r + ' 0 0 ' + termSweep + ' ' + c + ' ' + (c - r) + ' Z';
      const lit = document.createElementNS(NS, 'path');
      lit.setAttribute('d', d);
      lit.setAttribute('fill', '#b8934a');
      svg.appendChild(lit);
    }
    return svg;
  }

  /* ---------------- أسئلة الليل ---------------- */

  const PROMPTS = [
    'إيه اللي تقل النهاردة؟',
    'مين زعّلك؟',
    'إيه الحلوة الصغيرة اللي حصلت؟',
    'إيه اللي نفسك تقوليه لحد ومش هتقوليه؟',
    'إيه اللي خايفة منه دلوقتي؟',
    'إيه أول حاجة جت في بالك الصبح؟',
    'مين واحشتك؟',
    'إيه اللي محتاجة تسمعيه من حد؟',
    'لو الليل ده ليكي لوحدك، هتعملي إيه؟',
    'إيه اللي شيلتيه النهاردة وانتِ ساكتة؟',
    'إيه حاجة صغيرة عملتيها لنفسك؟',
    'إيه اللي نفسك تسامحيه؟',
    'إيه اللي نفسك تسامحي نفسك عليه؟',
    'مين حسّسك إنك مش لوحدك؟',
    'إيه اللي نفسك تحكي عنه ومحدش سمعك؟',
    'إيه اللي ضحّكك النهاردة؟',
    'إيه اللي نفسك تبعدي عنه؟',
    'إيه اللي نفسك تقربي منه؟',
    'إيه أكتر حاجة تعبتي فيها؟',
    'إيه حاجة نفسك تعمليها بكرة؟',
    'لو حكيتي النهاردة لحد، هتقولي إيه أول حاجة؟',
    'إيه اللي نفسك تسمعيه من نفسك؟',
    'إيه اللي شايفة إنه مش عدل؟',
    'إيه اللي نفسك تنسيه؟',
    'إيه اللي نفسك تفتكريه؟',
    'إيه حاجة حسّاكِ إنك أقوى مما فاكرة؟',
    'إيه اللي نفسك فيه دلوقتي؟',
    'إيه اللي واخد منك طاقة؟',
    'إيه اللي بيرجّعلك هدوك؟',
    'إيه اللي نفسك تقوليه لربنا؟',
    'إيه اللي نفسك تقوليه لأمك؟',
    'إيه اللي نفسك تقوليه لنفسك الصغيرة؟',
    'إيه اللي نفسك يبقى شكل بكرة؟',
    'إيه اللي حسّاكِ إنك في أمان؟',
    'إيه اللي نفسك تشيليه من على قلبك؟',
    'إيه اللي نفسك تعمليه وانتِ خايفة؟',
    'إيه اللي عايزة تفتكريه بعد سنين؟',
    'إيه اللي نفسك تقوليه من غير ما تخافي؟',
    'إيه اللي حاسة إنه لسه ناقص؟',
    'إيه حاجة حصلت النهاردة ومش عايزة تنسيها؟'
  ];

  function promptFor(key) {
    const ms = new Date(key + 'T12:00:00').getTime();
    const day = Math.floor(ms / 86400000);
    return PROMPTS[((day % PROMPTS.length) + PROMPTS.length) % PROMPTS.length];
  }

  /* ---------------- رسم الصفحة ---------------- */

  function buildAudios(date, data) {
    const wrap = el('div', 'audios');
    (data.audios || []).forEach(function (a) {
      const chip = el('div', 'chip');
      chip.dataset.id = a.id;
      const ico = el('span', 'ico');
      const NS = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('viewBox', '0 0 10 12');
      const poly = document.createElementNS(NS, 'polygon');
      poly.setAttribute('points', '0,0 10,6 0,12');
      svg.appendChild(poly);
      ico.appendChild(svg);
      const dur = el('span', 'dur');
      dur.textContent = fmtDur(a.dur);
      chip.appendChild(ico);
      chip.appendChild(dur);
      chip.addEventListener('click', function (ev) {
        if (chip.dataset.hold === '1') { chip.dataset.hold = '0'; return; }
        togglePlay(a, chip);
      });
      bindHold(chip, function () { askDeleteAudio(a.id, chip); });
      wrap.appendChild(chip);
    });
    return wrap;
  }

  const MOODS = ['مطمّنة', 'هادية', 'تعبانة', 'زهقانة', 'خايفة', 'مبسوطة', 'ممتنة'];

  function buildMoods(data, editable) {
    const sel = data.moods || [];
    if (!editable && !sel.length) return null;
    const wrap = el('div', 'moods');
    const list = editable ? MOODS : MOODS.filter(function (m) { return sel.indexOf(m) >= 0; });
    list.forEach(function (m) {
      const b = el('button', 'mood');
      b.type = 'button';
      b.textContent = m;
      if (sel.indexOf(m) >= 0) b.classList.add('on');
      if (editable) b.addEventListener('click', function () { toggleMood(m, b); });
      wrap.appendChild(b);
    });
    return wrap;
  }

  function toggleMood(m, btn) {
    const data = state.current;
    if (!data) return;
    const sel = data.moods || (data.moods = []);
    const i = sel.indexOf(m);
    if (i >= 0) sel.splice(i, 1); else sel.push(m);
    btn.classList.toggle('on', i < 0);
    scheduleSave();
  }

  async function photoURL(id) {
    if (state.photoUrls.has(id)) return state.photoUrls.get(id);
    const rec = await idbGet('photos', id);
    if (!rec) return null;
    let buf;
    try { buf = await open_(state.key, rec.iv, rec.ct); } catch (e) { return null; }
    const url = URL.createObjectURL(new Blob([buf], { type: rec.mime || 'image/jpeg' }));
    state.photoUrls.set(id, url);
    return url;
  }

  function buildPhoto(date, data, editable) {
    if (!data.photo) return null;
    const fig = el('div', 'photo');
    const img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    fig.appendChild(img);
    photoURL(data.photo.id).then(function (u) {
      if (u) img.src = u; else fig.remove();
    });
    if (editable) {
      bindHold(fig, function () { askDeletePhoto(); });
    }
    return fig;
  }

  function buildSheet(date, data, editable) {
    const sheet = el('div', 'sheet');
    let body = null;
    const photo = buildPhoto(date, data, editable);
    const sidePhoto = !!(photo && data.photo.placement === 'side');
    if (photo && !sidePhoto) sheet.appendChild(photo);

    const prompt = el('p', 'prompt');
    prompt.textContent = promptFor(date);
    sheet.appendChild(prompt);

    if (data.audios && data.audios.length) sheet.appendChild(buildAudios(date, data));

    const moods = buildMoods(data, editable);
    if (moods) sheet.appendChild(moods);

    let padEl = null;
    if (editable) {
      const ta = document.createElement('textarea');
      ta.className = 'writer';
      ta.dir = 'rtl';
      ta.spellcheck = false;
      ta.setAttribute('autocorrect', 'off');
      ta.setAttribute('autocapitalize', 'off');
      ta.setAttribute('autocomplete', 'off');
      ta.placeholder = data.photo ? 'اكتبي تحت الصورة…' : 'اكتبي هنا… أو سيبها للصوت.';
      ta.value = data.text || '';
      ta.addEventListener('input', onType);
      padEl = el('div', 'writing-pad');
      padEl.appendChild(ta);
      body = ta;
    } else {
      const d = el('div', 'written');
      if (data.text) {
        d.textContent = data.text;
      } else if (data.audios && data.audios.length) {
        d.classList.add('empty');
        d.textContent = 'الليلة دي صوت بس.';
      } else if (!data.photo && !(data.moods && data.moods.length) && !data.love) {
        d.classList.add('empty');
        d.textContent = 'اليوم ده فاضي.';
      }
      body = d;
    }
    const bodyNode = padEl || body;
    if (sidePhoto) {
      const row = el('div', 'side-row');
      row.appendChild(photo);
      row.appendChild(bodyNode);
      sheet.appendChild(row);
    } else {
      sheet.appendChild(bodyNode);
    }
    if (data.love) {
      const heart = el('span', 'love-mark');
      heart.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M12 19.6s-7-4.2-7-8.9a4 4 0 0 1 7-2.6 4 4 0 0 1 7 2.6c0 4.7-7 8.9-7 8.9z" fill="currentColor"/></svg>';
      sheet.appendChild(heart);
    }
    if (body && body.tagName === 'TEXTAREA') {
      requestAnimationFrame(function () { autoGrow(body); });
    }
    return sheet;
  }

  function render(date, fresh) {
    state.viewDate = date;
    const data = state.pages.get(date) || { text: '', audios: [] };
    state.current = data;
    const isToday = date === state.today;
    const top = $('#leaf-top');
    top.classList.remove('turning');
    top.replaceChildren(buildSheet(date, data, isToday));
    $('#leaf-under').replaceChildren();
    updateHeader(date);
    updateNav();
    if (fresh) top.scrollTop = 0;
  }

  function timeText(ms) {
    const d = new Date(ms || Date.now());
    let h = d.getHours();
    const m = d.getMinutes();
    const ampm = h < 12 ? 'ص' : 'م';
    h = h % 12;
    if (h === 0) h = 12;
    return arDigits(h) + ':' + arDigits(String(m).padStart(2, '0')) + ' ' + ampm;
  }

  function updateHeader(date) {
    $('#page-date').textContent = prettyDate(date);
    const sub = $('#page-sub');
    sub.replaceChildren();
    const p = moonPhase(date);
    sub.appendChild(moonSVG(p));
    const t1 = el('span');
    t1.textContent = moonName(p);
    sub.appendChild(t1);
    const data = state.pages.get(date) || state.current || {};
    const at = data.editedAt || (date === state.today ? Date.now() : null);
    if (at) {
      const dot = el('span', 'dot');
      dot.textContent = '·';
      sub.appendChild(dot);
      const tt = el('span', 'time');
      tt.textContent = timeText(at);
      sub.appendChild(tt);
    }
  }

  let savedTimer = null;
  function flashSaved() {
    const t = $('#page-sub').querySelector('.time');
    if (!t || document.hidden) return;
    t.textContent = 'اتحفظ';
    t.classList.add('saved');
    if (savedTimer) clearTimeout(savedTimer);
    savedTimer = setTimeout(function () {
      t.classList.remove('saved');
      refreshTime();
    }, 1500);
  }

  function refreshTime() {
    const t = $('#page-sub').querySelector('.time');
    if (!t) return;
    const at = (state.current && state.current.editedAt) || Date.now();
    t.textContent = timeText(at);
  }

  function updateNav() {
    const i = indexOfDate(state.viewDate);
    const older = i + 1 < state.dates.length;
    $('#btn-older').hidden = !older;
    $('#btn-today').hidden = state.viewDate === state.today;
    $('#mic-wrap').hidden = state.viewDate !== state.today;
    $('#btn-love').hidden = state.viewDate !== state.today;
    $('#btn-tools').hidden = false;
    const d = state.pages.get(state.viewDate) || {};
    $('#btn-love').classList.toggle('loved', !!d.love);
  }

  /* ---------------- التنقل بين الصفحات ---------------- */

  function go(date) {
    if (state.busy || date === state.viewDate) return;
    state.busy = true;
    const data = state.pages.get(date) || { text: '', audios: [] };
    const isToday = date === state.today;
    const under = $('#leaf-under');
    const top = $('#leaf-top');
    under.replaceChildren(buildSheet(date, data, isToday));
    under.style.opacity = '1';
    $('#page-head').classList.add('fading');
    $('#dock').classList.add('turning');

    requestAnimationFrame(function () {
      top.classList.add('turning');
    });

    setTimeout(function () {
      top.classList.remove('turning');
      state.viewDate = date;
      state.current = data;
      top.replaceChildren(buildSheet(date, data, isToday));
      under.replaceChildren();
      updateHeader(date);
      updateNav();
      $('#page-head').classList.remove('fading');
      $('#dock').classList.remove('turning');
      state.busy = false;
    }, 500);
  }

  function goOlder() {
    const i = indexOfDate(state.viewDate);
    if (i + 1 < state.dates.length) go(state.dates[i + 1]);
  }

  function goNewer() {
    const i = indexOfDate(state.viewDate);
    if (i > 0) go(state.dates[i - 1]);
  }

  /* ---------------- الكتابة ---------------- */

  function autoGrow(ta) {
    if (!ta) return;
    ta.style.height = 'auto';
    const min = Math.round(window.innerHeight * 0.32);
    ta.style.height = Math.max(ta.scrollHeight, min) + 'px';
  }

  function onType(ev) {
    if (!state.current) return;
    state.current.text = ev.target.value;
    autoGrow(ev.target);
    saveNow();
  }

  function scheduleSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 450);
  }

  let savingNow = false, saveQueued = false;

  async function saveNow() {
    if (!state.key || !state.current) return;
    if (savingNow) { saveQueued = true; return; }
    savingNow = true;
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    try { await saveNowInner(); } finally {
      savingNow = false;
      if (saveQueued) { saveQueued = false; saveNow(); }
    }
  }

  async function saveNowInner() {
    const date = state.viewDate;
    const data = state.current;
    const empty = !data.text && !(data.audios && data.audios.length) && !data.photo && !(data.moods && data.moods.length) && !data.love;
    if (empty) {
      await idbDel('pages', date);
      state.pages.delete(date);
    } else {
      data.editedAt = Date.now();
      const payload = {
        text: data.text || '',
        audios: data.audios || [],
        photo: data.photo || null,
        moods: data.moods || [],
        love: !!data.love,
        editedAt: data.editedAt
      };
      const sealed = await seal(state.key, JSON.stringify(payload));
      await idbPut('pages', { date: date, iv: sealed.iv, ct: sealed.ct, updated: Date.now() });
      state.pages.set(date, payload);
      state.current = payload;
      refreshTime();
      flashSaved();
    }
    state.nights = state.pages.size;
    await idbPut('meta', { key: 'nights', value: state.nights });
    refreshDates();
    updateNav();
  }

  /* ---------------- الصوت ---------------- */

  let recorder = null;
  let recStream = null;
  let recChunks = [];
  let recStart = 0;
  let recTimer = null;
  let player = null;
  let playingChip = null;
  let playingUrl = null;

  function pickMime() {
    if (!window.MediaRecorder) return '';
    const list = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
    for (const m of list) {
      try { if (MediaRecorder.isTypeSupported(m)) return m; } catch (e) {}
    }
    return '';
  }

  async function toggleRec() {
    if (recorder && recorder.state === 'recording') { stopRec(); return; }
    if (state.viewDate !== state.today) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
      toast('الصوت مش شغال هنا. جرّبي تفتحي الدفتر من سفاري.');
      return;
    }
    try {
      recStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (e) {
      toast('محتاجة إذن المايك من إعدادات الموبايل.');
      return;
    }
    const mime = pickMime();
    try {
      recorder = new MediaRecorder(recStream, mime ? { mimeType: mime } : undefined);
    } catch (e) {
      toast('التسجيل مش متاح على الجهاز ده.');
      recStream.getTracks().forEach(function (t) { t.stop(); });
      return;
    }
    recChunks = [];
    recorder.ondataavailable = function (ev) { if (ev.data && ev.data.size) recChunks.push(ev.data); };
    recorder.onstop = finishRec;
    recorder.start();
    recStart = Date.now();
    $('#btn-mic').classList.add('rec');
    $('#mic-label').textContent = 'بتسجّل…';
    const t = $('#rec-time');
    t.hidden = false;
    t.textContent = '0:00';
    recTimer = setInterval(function () {
      const s = Math.round((Date.now() - recStart) / 1000);
      t.textContent = fmtDur(s);
      if (s >= 600) stopRec();
    }, 400);
  }

  function stopRec() {
    if (!recorder) return;
    try { recorder.stop(); } catch (e) {}
    if (recTimer) { clearInterval(recTimer); recTimer = null; }
    if (recStream) { recStream.getTracks().forEach(function (t) { t.stop(); }); recStream = null; }
    $('#btn-mic').classList.remove('rec');
    $('#mic-label').textContent = 'اتكلمي';
    $('#rec-time').hidden = true;
  }

  async function finishRec() {
    const mime = (recorder && recorder.mimeType) || 'audio/mp4';
    const dur = Math.round((Date.now() - recStart) / 1000);
    const blob = new Blob(recChunks, { type: mime });
    recChunks = [];
    recorder = null;
    if (!blob.size) return;
    const buf = await blob.arrayBuffer();
    const sealed = await seal(state.key, buf);
    const id = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
    await idbPut('audio', { id: id, iv: sealed.iv, ct: sealed.ct, mime: mime, at: Date.now() });
    if (!state.current.audios) state.current.audios = [];
    state.current.audios.push({ id: id, mime: mime, dur: dur, at: Date.now() });
    await saveNow();
    refreshAudios();
  }

  function refreshAudios() {
    const sheet = $('#leaf-top').querySelector('.sheet');
    if (!sheet) return;
    const old = sheet.querySelector('.audios');
    const data = state.current || { audios: [] };
    if (old) old.remove();
    if (data.audios && data.audios.length) {
      const block = buildAudios(state.viewDate, data);
      sheet.insertBefore(block, sheet.children[1] || null);
    }
  }

  async function togglePlay(a, chip) {
    if (player && playingChip === chip && !player.paused) {
      player.pause();
      chip.classList.remove('playing');
      return;
    }
    if (player) { player.pause(); }
    if (playingUrl) { URL.revokeObjectURL(playingUrl); playingUrl = null; }
    const rec = await idbGet('audio', a.id);
    if (!rec) { toast('التسجيل ده مش موجود.'); return; }
    let buf;
    try { buf = await open_(state.key, rec.iv, rec.ct); }
    catch (e) { toast('مش قادرة أفتح التسجيل.'); return; }
    const blob = new Blob([buf], { type: rec.mime || a.mime || 'audio/mp4' });
    playingUrl = URL.createObjectURL(blob);
    player = new Audio(playingUrl);
    playingChip = chip;
    chip.classList.add('playing');
    player.onended = function () {
      chip.classList.remove('playing');
      if (playingUrl) { URL.revokeObjectURL(playingUrl); playingUrl = null; }
    };
    player.onerror = function () {
      chip.classList.remove('playing');
      toast('مش قادرة أشغّل التسجيل.');
    };
    try { await player.play(); } catch (e) { chip.classList.remove('playing'); }
  }

  /* ---------------- القراءة بصوت ---------------- */

  let speakingBtn = null;

  function arabicVoice() {
    if (!('speechSynthesis' in window)) return null;
    const vs = speechSynthesis.getVoices() || [];
    const ar = vs.filter(function (v) { return /^ar/i.test(v.lang || ''); });
    if (!ar.length) return null;
    const male = ar.find(function (v) { return /maged|majed|male|رجل/i.test(v.name || ''); });
    const eg = ar.find(function (v) { return /^ar-EG/i.test(v.lang || ''); });
    return male || eg || ar[0];
  }

  function stopSpeaking() {
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    if (speakingBtn) {
      speakingBtn.classList.remove('speaking');
      speakingBtn.setAttribute('aria-label', 'اقريها لي');
      speakingBtn.title = 'اقريها لي';
      speakingBtn.dataset.on = '0';
    }
  }

  function readPage() {
    const btn = $('#btn-read');
    if (btn.dataset.on === '1') { stopSpeaking(); return; }
    if (!('speechSynthesis' in window)) { toast('القراءة مش متاحة على الجهاز ده.'); return; }
    const text = (state.current && state.current.text || '').trim();
    if (!text) { toast('الصفحة لسه فاضية.'); return; }
    const v = arabicVoice();
    if (!v) { toast('مفيش صوت عربي متحمّل على الموبايل.'); return; }
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.voice = v;
    u.lang = v.lang || 'ar-EG';
    u.rate = 0.9;
    u.pitch = 0.88;
    u.onend = stopSpeaking;
    u.onerror = stopSpeaking;
    speakingBtn = btn;
    btn.dataset.on = '1';
    btn.classList.add('speaking');
    btn.setAttribute('aria-label', 'وقفي القراية');
    btn.title = 'وقفي القراية';
    speechSynthesis.speak(u);
  }

  /* ---------------- الحذف بقصد ---------------- */

  function bindHold(node, cb) {
    let timer = null;
    let moved = false;
    node.addEventListener('pointerdown', function (e) {
      moved = false;
      timer = setTimeout(function () {
        timer = null;
        if (!moved) {
          node.dataset.hold = '1';
          node.classList.add('pressing');
          cb();
        }
      }, 700);
    });
    node.addEventListener('pointermove', function () { moved = true; if (timer) { clearTimeout(timer); timer = null; } });
    node.addEventListener('pointerup', function () { if (timer) { clearTimeout(timer); timer = null; } node.classList.remove('pressing'); });
    node.addEventListener('pointercancel', function () { if (timer) { clearTimeout(timer); timer = null; } node.classList.remove('pressing'); });
  }

  function confirmAsk(text, yesLabel, cb) {
    const box = $('#confirm');
    $('#confirm-text').textContent = text;
    $('#confirm-yes').textContent = yesLabel;
    box.hidden = false;
    function done(ok) {
      box.hidden = true;
      $('#confirm-yes').removeEventListener('click', yes);
      $('#confirm-no').removeEventListener('click', no);
      if (ok) cb();
    }
    function yes() { done(true); }
    function no() { done(false); }
    $('#confirm-yes').addEventListener('click', yes);
    $('#confirm-no').addEventListener('click', no);
  }

  function askDeleteAudio(id, chip) {
    confirmAsk('تمسحي التسجيل ده؟ مش هيرجع تاني.', 'امسحي', async function () {
      await idbDel('audio', id);
      state.current.audios = (state.current.audios || []).filter(function (a) { return a.id !== id; });
      await saveNow();
      refreshAudios();
    });
  }

  function askDeletePage() {
    if (state.viewDate === state.today) {
      confirmAsk('تمسحي صفحة النهاردة كلها؟ الكلام والتسجيلات.', 'امسحي', async function () {
        const data = state.current || {};
        for (const a of (data.audios || [])) await idbDel('audio', a.id);
        if (data.photo && data.photo.id) {
          await idbDel('photos', data.photo.id);
          const u = state.photoUrls.get(data.photo.id);
          if (u) { URL.revokeObjectURL(u); state.photoUrls.delete(data.photo.id); }
        }
        state.current = { text: '', audios: [], moods: [] };
        await saveNow();
        refreshDates();
        render(state.today, false);
      });
    } else {
      confirmAsk('تمسحي الصفحة دي كلها؟ مش هترجع تاني.', 'امسحي', async function () {
        const d = state.viewDate;
        const data = state.pages.get(d) || {};
        for (const a of (data.audios || [])) await idbDel('audio', a.id);
        if (data.photo && data.photo.id) {
          await idbDel('photos', data.photo.id);
          const u = state.photoUrls.get(data.photo.id);
          if (u) { URL.revokeObjectURL(u); state.photoUrls.delete(data.photo.id); }
        }
        await idbDel('pages', d);
        state.pages.delete(d);
        state.nights = state.pages.size;
        await idbPut('meta', { key: 'nights', value: state.nights });
        refreshDates();
        const i = indexOfDate(d);
        const next = state.dates[Math.min(i, state.dates.length - 1)] || state.today;
        render(next, false);
      });
    }
  }

  /* ---------------- القفل الفوري ---------------- */

  async function lockNow() {
    stopSpeaking();
    if (player) { player.pause(); player = null; }
    if (playingUrl) { URL.revokeObjectURL(playingUrl); playingUrl = null; }
    if (recorder) stopRec();
    closePanel();
    await saveNow();
    state.photoUrls.forEach(function (u) { URL.revokeObjectURL(u); });
    state.photoUrls = new Map();
    state.key = null;
    state.dekRaw = null;
    state.pages = new Map();
    state.current = null;
    state.viewDate = null;
    $('#leaf-top').replaceChildren();
    $('#leaf-under').replaceChildren();
    $('#page-date').textContent = '—';
    $('#page-sub').replaceChildren();
    initLock();
  }

  /* ---------------- توست ---------------- */

  let toastTimer = null;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 3200);
  }

  /* ---------------- الكيبورد والسيف إيريا ---------------- */

  function bindViewport() {
    const vv = window.visualViewport;
    if (!vv) return;
    const apply = function () {
      const h = Math.round(vv.height);
      document.documentElement.style.setProperty('--app-h', h + 'px');
      const kb = (window.innerHeight - h - vv.offsetTop) > 110;
      document.body.classList.toggle('kb', kb);
      if (kb) {
        const ta = document.querySelector('.writer');
        if (ta && document.activeElement === ta) {
          const r = ta.getBoundingClientRect();
          if (r.top > h - 90 || r.bottom > h - 20) {
            ta.scrollIntoView({ block: 'center', behavior: 'smooth' });
          }
        }
      }
    };
    vv.addEventListener('resize', apply);
    vv.addEventListener('scroll', apply);
    document.addEventListener('focusin', function (e) {
      if (e.target && e.target.classList && e.target.classList.contains('writer')) {
        setTimeout(function () { e.target.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, 320);
      }
    });
    apply();
  }

  /* ---------------- الإيماءات ---------------- */

  function bindGestures() {
    const head = $('#page-head');
    let downY = 0;
    let downT = 0;
    let lastTap = 0;

    head.addEventListener('pointerdown', function (e) {
      if (e.target.closest('button')) return;
      downY = e.clientY;
      downT = Date.now();
    });
    head.addEventListener('pointermove', function (e) {
      if (!downY) return;
      if (e.clientY - downY > 64) {
        downY = 0;
        lockNow();
      }
    });
    head.addEventListener('pointerup', function (e) {
      if (e.target.closest('button')) return;
      const dy = e.clientY - downY;
      downY = 0;
      if (dy > 20) return;
      if (Date.now() - downT > 400) return;
      const now = Date.now();
      if (now - lastTap < 340) { lastTap = 0; lockNow(); }
      else lastTap = now;
    });

    // سحب الصفحة للورق اللي ورا
    const book = $('#book');
    let sx = 0, sy = 0, tracking = false;
    book.addEventListener('touchstart', function (e) {
      if (e.target.closest('.writer') || e.target.closest('.chip') || e.target.closest('.photo')) { tracking = false; return; }
      const t = e.touches[0];
      sx = t.clientX; sy = t.clientY; tracking = true;
    }, { passive: true });
    book.addEventListener('touchend', function (e) {
      if (!tracking) return;
      tracking = false;
      const t = e.changedTouches[0];
      const dx = t.clientX - sx;
      const dy = t.clientY - sy;
      if (Math.abs(dx) > 62 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        if (dx > 0) goOlder(); else goNewer();
      }
    }, { passive: true });

    // ضغط مطوّل على التاريخ = مسح الصفحة
    bindHold($('#page-date'), askDeletePage);
  }

  /* ---------------- الصورة ---------------- */

  function loadImg(file) {
    return new Promise(function (res, rej) {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); res(img); };
      img.onerror = function () { URL.revokeObjectURL(url); rej(new Error('img')); };
      img.src = url;
    });
  }

  async function shrinkImage(file) {
    let src = null;
    let w0 = 0;
    let h0 = 0;
    if (window.createImageBitmap) {
      try {
        src = await createImageBitmap(file, { imageOrientation: 'from-image' });
        w0 = src.width; h0 = src.height;
      } catch (e) { src = null; }
    }
    if (!src) {
      src = await loadImg(file);
      w0 = src.naturalWidth; h0 = src.naturalHeight;
    }
    const MAX = 1600;
    const scale = Math.min(1, MAX / Math.max(w0, h0));
    const w = Math.max(1, Math.round(w0 * scale));
    const h = Math.max(1, Math.round(h0 * scale));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    g.fillStyle = '#fffdf7';
    g.fillRect(0, 0, w, h);
    g.drawImage(src, 0, 0, w, h);
    if (src.close) { try { src.close(); } catch (e) {} }
    const blob = await new Promise(function (res, rej) {
      c.toBlob(function (b) { b ? res(b) : rej(new Error('blob')); }, 'image/jpeg', 0.82);
    });
    return { blob: blob, w: w, h: h };
  }

  async function addPhoto(file) {
    if (!file) return;
    if (state.viewDate !== state.today) return;
    let out;
    try { out = await shrinkImage(file); }
    catch (e) { toast('الصورة دي مش عارفة أفتحها.'); return; }
    const buf = await out.blob.arrayBuffer();
    const sealed = await seal(state.key, buf);
    const id = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
    await idbPut('photos', { id: id, iv: sealed.iv, ct: sealed.ct, mime: 'image/jpeg', w: out.w, h: out.h, at: Date.now() });
    if (state.current.photo && state.current.photo.id) {
      const old = state.current.photo.id;
      await idbDel('photos', old);
      const u = state.photoUrls.get(old);
      if (u) { URL.revokeObjectURL(u); state.photoUrls.delete(old); }
    }
    state.current.photo = { id: id, placement: 'top', w: out.w, h: out.h };
    await saveNow();
    render(state.viewDate, false);
    toast('الصورة اتخزنت. اكتبي تحتها.');
    const ta = document.querySelector('.writer');
    if (ta) {
      setTimeout(function () {
        ta.focus();
        ta.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }, 220);
    }
  }

  async function setPhotoPlacement(place) {
    if (!state.current || !state.current.photo) return;
    state.current.photo.placement = place;
    await saveNow();
    render(state.viewDate, false);
  }

  function askDeletePhoto() {
    confirmAsk('تشيلي الصورة دي؟ مش هترجع تاني.', 'امسحي', async function () {
      const p = state.current.photo;
      if (!p) return;
      await idbDel('photos', p.id);
      const u = state.photoUrls.get(p.id);
      if (u) { URL.revokeObjectURL(u); state.photoUrls.delete(p.id); }
      state.current.photo = null;
      await saveNow();
      render(state.viewDate, false);
    });
  }

  /* ---------------- الإطار وورق الليل ---------------- */

  const FRAMES = ['plain', 'gold', 'kilim', 'green', 'indigo', 'ink', 'dots', 'double'];
  const THEMES = ['light', 'dark', 'blue', 'green', 'rose', 'sand'];
  const SCENES = ['none', 'stars', 'sky', 'galaxy', 'trees', 'flowers'];

  function applyFrame(f) {
    state.frame = f;
    FRAMES.forEach(function (k) {
      ['leaf-top', 'leaf-under'].forEach(function (id) {
        document.getElementById(id).classList.toggle('frame-' + k, k === f);
      });
    });
    document.querySelectorAll('.swatch').forEach(function (sw) {
      sw.classList.toggle('on', sw.dataset.f === f);
    });
  }

  async function setFrame(f) {
    applyFrame(f);
    await idbPut('meta', { key: 'frame', value: f });
  }

  function applyTheme() {
    const t = state.theme || 'light';
    document.body.dataset.theme = (t === 'light' || t === 'dark') ? '' : t;
    document.querySelectorAll('#themes .sw').forEach(function (b) {
      b.classList.toggle('on', b.dataset.t === t);
    });
  }

  async function setTheme(t) {
    state.theme = t;
    if (t === 'dark') {
      if (!state.night) await setNight(true);
    } else if (state.night) {
      await setNight(false);
    }
    applyTheme();
    await idbPut('meta', { key: 'theme', value: t });
  }

  function applyScene() {
    const s = state.scene || 'none';
    document.body.dataset.scene = s === 'none' ? '' : s;
    /* الجلاكسي ورق غامق، فبياخد نفس شكل ورق الليل (من غير ما يلمس المفتاح) */
    document.body.classList.toggle('night', !!state.night || s === 'galaxy');
    document.querySelectorAll('#scenes .scene-chip').forEach(function (b) {
      b.classList.toggle('on', b.dataset.s === s);
    });
  }

  async function setScene(s) {
    state.scene = s;
    applyScene();
    await idbPut('meta', { key: 'scene', value: s });
  }

  function applyPad() {
    const p = state.pad || 'plain';
    document.body.dataset.pad = p;
    document.querySelectorAll('#pads .scene-chip').forEach(function (b) {
      b.classList.toggle('on', b.dataset.p === p);
    });
  }

  async function setPad(p) {
    state.pad = p;
    applyPad();
    await idbPut('meta', { key: 'pad', value: p });
  }

  function applyPadColor() {
    const c = state.padColor || 'paper';
    document.body.dataset.padcolor = c;
    document.querySelectorAll('#padcolors .psw').forEach(function (b) {
      b.classList.toggle('on', b.dataset.pc === c);
    });
  }

  async function setPadColor(c) {
    state.padColor = c;
    applyPadColor();
    await idbPut('meta', { key: 'padcolor', value: c });
  }

  /* ---------------- الدخلة ---------------- */

  function bootSplash() {
    const s = document.getElementById('splash');
    if (!s) return;
    let done = false;
    const hide = function () {
      if (done) return;
      done = true;
      s.classList.add('gone');
      setTimeout(function () { s.style.display = 'none'; }, 800);
    };
    setTimeout(hide, 2700);
    s.addEventListener('click', hide);
  }

  /* ---------------- التثبيت على الشاشة ---------------- */

  async function closeInstall() {
    const w = $('#install-wrap');
    if (w) w.hidden = true;
    try { await idbPut('meta', { key: 'installSeen', value: true }); } catch (e) {}
  }

  let deferredPrompt = null;

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferredPrompt = e;
    updateInstallButtons();
    renderInstall();
  });

  window.addEventListener('appinstalled', function () {
    deferredPrompt = null;
    updateInstallButtons();
    closeInstall();
  });

  function deviceKind() {
    const ua = navigator.userAgent || '';
    const touchMac = (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (/iPad|iPhone|iPod/.test(ua) || touchMac) return 'ios';
    if (/Android/i.test(ua)) return 'android';
    return 'other';
  }

  function inAppBrowser() {
    const ua = navigator.userAgent || '';
    return /(FBAN|FBAV|FB_IAB|Instagram|WhatsApp|Line\/|Snapchat|MicroMessenger|Twitter|; wv\)|GSA\/)/i.test(ua);
  }

  function isStandalone() {
    if (window.navigator.standalone === true) return true;
    try {
      if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
      if (window.matchMedia && window.matchMedia('(display-mode: fullscreen)').matches) return true;
      if (window.matchMedia && window.matchMedia('(display-mode: minimal-ui)').matches) return true;
    } catch (e) {}
    return false;
  }

  const SHARE_ICON = '<svg viewBox="0 0 24 24" class="share-ico" aria-hidden="true" focusable="false"><path d="M12 3v11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M8 7l4-4 4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M6 11H4.5v9.5h15V11H18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const DOTS_ICON = '<svg viewBox="0 0 24 24" class="share-ico" aria-hidden="true" focusable="false"><circle cx="12" cy="5" r="1.9" fill="currentColor"/><circle cx="12" cy="12" r="1.9" fill="currentColor"/><circle cx="12" cy="19" r="1.9" fill="currentColor"/></svg>';

  function installSteps() {
    const kind = deviceKind();
    if (kind === 'ios') {
      return [
        'دوسي على زرار المشاركة في سفاري ' + SHARE_ICON + ' (المربع اللي طالع منه سهم لفوق).',
        'اختاري «إضافة إلى الشاشة الرئيسية».',
        'دوسي «إضافة».'
      ];
    }
    if (kind === 'android') {
      return [
        'دوسي على النقط التلاتة ' + DOTS_ICON + ' فوق في يمين المتصفح.',
        'اختاري «إضافة إلى الشاشة الرئيسية» (أو «تثبيت التطبيق» لو دي اللي ظاهرة).',
        'دوسي «إضافة».'
      ];
    }
    return [
      'دوسي على النقط التلاتة ' + DOTS_ICON + ' فوق في المتصفح.',
      'اختاري «تثبيت» أو «إضافة إلى الشاشة الرئيسية».',
      'دوسي «تثبيت».'
    ];
  }

  function renderInstall() {
    const webview = inAppBrowser();
    const steps = webview ? [] : installSteps();
    const hosts = [$('#install-steps'), $('#panel-steps')];
    hosts.forEach(function (host) {
      if (!host) return;
      host.replaceChildren();
      host.hidden = webview;
      steps.forEach(function (txt, i) {
        const li = document.createElement('li');
        const n = el('span', 'n');
        n.textContent = arDigits(i + 1);
        const t = el('span', 't');
        t.innerHTML = txt;
        li.appendChild(n);
        li.appendChild(t);
        host.appendChild(li);
      });
    });

    const sub = document.querySelector('.install-sub');
    if (sub) {
      sub.textContent = webview
        ? 'المتصفح اللي فاتحاه دلوقتي مش بيدعم التثبيت. افتحي اللينك في كروم أو سفاري.'
        : (deviceKind() === 'android'
          ? 'من كروم: بضغطة واحدة على الشاشة الرئيسية، من غير ما تدوري على اللينك كل مرة.'
          : 'عشان تفتحيه بضغطة واحدة، من غير ما تدوري على اللينك كل مرة.');
    }
    const title = document.querySelector('.install-title');
    if (title) title.textContent = webview ? 'افتحي «سِتر» في كروم' : 'خلّي «سِتر» على الشاشة';
    const go = $('#install-go');
    if (go) go.hidden = webview || !deferredPrompt;

    const psub = $('#app-sub');
    if (psub) {
      psub.textContent = isStandalone()
        ? 'التطبيق متثبت على الشاشة.'
        : (webview
          ? 'المتصفح ده (واتساب/إنستجرام) مش بيدعم التثبيت. افتحي اللينك في كروم.'
          : (deviceKind() === 'android'
            ? 'من كروم: النقط التلاتة ⋮ ← «إضافة إلى الشاشة الرئيسية».'
            : (deviceKind() === 'ios'
              ? 'من سفاري: زرار المشاركة ← «إضافة إلى الشاشة الرئيسية».'
              : 'من المتصفح: «تثبيت» أو «إضافة إلى الشاشة الرئيسية».')));
    }
    const pbtn = $('#btn-install-panel');
    if (pbtn) pbtn.hidden = webview || isStandalone();
  }

  function updateInstallButtons() {
    const hide = isStandalone();
    document.querySelectorAll('.install-btn').forEach(function (b) {
      b.hidden = hide;
    });
  }

  function openInstallSheet() {
    renderInstall();
    const w = $('#install-wrap');
    if (w) w.hidden = false;
  }

  async function installTap() {
    if (deferredPrompt) {
      const p = deferredPrompt;
      deferredPrompt = null;
      try {
        const r = p.prompt();
        if (r && typeof r.catch === 'function') r.catch(function () { openInstallSheet(); });
      } catch (e) { openInstallSheet(); }
      updateInstallButtons();
      renderInstall();
      return;
    }
    openInstallSheet();
  }

  async function maybeInstall() {
    try {
      updateInstallButtons();
      if (isStandalone()) {
        await idbPut('meta', { key: 'installSeen', value: true });
        return;
      }
      const seen = await idbGet('meta', 'installSeen');
      if (seen && seen.value) return;
      renderInstall();
      setTimeout(function () {
        const w = $('#install-wrap');
        if (w) w.hidden = false;
      }, 1500);
    } catch (e) {}
  }

  function autoNight() {
    const h = new Date().getHours();
    return h >= 18 || h < 5;
  }

  function applyNight(on) {
    state.night = on;
    document.body.classList.toggle('night', on || state.scene === 'galaxy');
    const sw = $('#btn-night');
    if (sw) {
      sw.classList.toggle('on', on);
      sw.setAttribute('aria-checked', on ? 'true' : 'false');
    }
  }

  async function setNight(on) {
    state.nightAuto = false;
    applyNight(on);
    const sub = $('#night-sub');
    if (sub) sub.textContent = on ? 'مفتوح بإيدك' : 'مقفول بإيدك';
    await idbPut('meta', { key: 'night', value: on ? 'on' : 'off' });
  }

  async function loadLook() {
    const fr = await idbGet('meta', 'frame');
    applyFrame((fr && fr.value) || 'plain');
    const th = await idbGet('meta', 'theme');
    state.theme = (th && th.value) || 'light';
    const sc = await idbGet('meta', 'scene');
    state.scene = (sc && sc.value) || 'galaxy';
    const nt = await idbGet('meta', 'night');
    if (nt && nt.value) {
      state.nightAuto = false;
      applyNight(nt.value === 'on');
      const sub = $('#night-sub');
      if (sub) sub.textContent = nt.value === 'on' ? 'مفتوح بإيدك' : 'مقفول بإيدك';
    } else {
      state.nightAuto = true;
      applyNight(autoNight());
    }
    const pd = await idbGet('meta', 'pad');
    state.pad = (pd && pd.value) || 'plain';
    const pc = await idbGet('meta', 'padcolor');
    state.padColor = (pc && pc.value) || 'paper';
    if (state.theme === 'dark') applyNight(true);
    applyTheme();
    applyScene();
    applyPad();
    applyPadColor();
  }

  /* ---------------- لوحة الأدوات ---------------- */

  function openPanel(fromHome) {
    const ph = state.current && state.current.photo;
    $('#photo-row').hidden = !!fromHome || state.viewDate !== state.today;
    $('#place-row').hidden = !ph || !!fromHome;
    $('#btn-photo-del').hidden = !ph || !!fromHome;
    renderInstall();
    if (ph && !fromHome) {
      $('#btn-place-top').classList.toggle('on', (ph.placement || 'top') === 'top');
      $('#btn-place-side').classList.toggle('on', ph.placement === 'side');
    }
    const p = $('#panel');
    p.hidden = false;
    p.scrollTop = 0;
  }

  function closePanel() {
    $('#panel').hidden = true;
  }

  function bindPanel() {
    $('#btn-tools').addEventListener('click', function () { openPanel(false); });
    $('#btn-settings-home').addEventListener('click', function () { openPanel(true); });
    $('#panel-x').addEventListener('click', closePanel);
    $('#btn-install-panel').addEventListener('click', function () { closePanel(); installTap(); });
    $('#btn-photo-del').addEventListener('click', function () {
      closePanel();
      askDeletePhoto();
    });
    $('#btn-del-page').addEventListener('click', function () {
      closePanel();
      askDeletePage();
    });
    $('#panel').addEventListener('click', function (e) {
      if (e.target === $('#panel')) closePanel();
    });
    document.querySelectorAll('#pads .scene-chip').forEach(function (b) {
      b.addEventListener('click', function () { setPad(b.dataset.p); });
    });
    document.querySelectorAll('#padcolors .psw').forEach(function (b) {
      b.addEventListener('click', function () { setPadColor(b.dataset.pc); });
    });
    $('#btn-photo-gal').addEventListener('click', function () {
      closePanel();
      $('#file-gal').click();
    });
    $('#btn-photo-cam').addEventListener('click', function () {
      closePanel();
      $('#file-cam').click();
    });
    $('#file-gal').addEventListener('change', function (e) {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      addPhoto(f);
    });
    $('#file-cam').addEventListener('change', function (e) {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      addPhoto(f);
    });
    document.querySelectorAll('.swatch').forEach(function (sw) {
      sw.addEventListener('click', function () { setFrame(sw.dataset.f); });
    });
    $('#btn-night').addEventListener('click', function () { setNight(!state.night); });
    document.querySelectorAll('#themes .sw').forEach(function (b) {
      b.addEventListener('click', function () { setTheme(b.dataset.t); });
    });
    document.querySelectorAll('#scenes .scene-chip').forEach(function (b) {
      b.addEventListener('click', function () { setScene(b.dataset.s); });
    });
    $('#btn-place-top').addEventListener('click', function () { closePanel(); setPhotoPlacement('top'); });
    $('#btn-place-side').addEventListener('click', function () { closePanel(); setPhotoPlacement('side'); });
    $('#btn-love').addEventListener('click', async function () {
      if (!state.current) return;
      state.current.love = !state.current.love;
      $('#btn-love').classList.toggle('loved', !!state.current.love);
      await saveNow();
      render(state.viewDate, false);
    });
  }

  /* ---------------- النسخة الاحتياطية ---------------- */

  const BK_ITER = 310000;

  function b64(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }

  function unb64(str) {
    const bin = atob(str);
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  }

  function pack(v) {
    if (v instanceof ArrayBuffer) return { t: 'ab', v: b64(new Uint8Array(v)) };
    if (ArrayBuffer.isView(v)) return { t: 'u8', v: b64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) };
    if (Array.isArray(v)) return { t: 'a', v: v.map(pack) };
    if (v && typeof v === 'object') {
      const o = {};
      for (const k in v) if (Object.prototype.hasOwnProperty.call(v, k)) o[k] = pack(v[k]);
      return { t: 'o', v: o };
    }
    return v;
  }

  function unpack(v) {
    if (Array.isArray(v)) return v.map(unpack);
    if (v && typeof v === 'object' && typeof v.t === 'string') {
      if (v.t === 'ab') return unb64(v.v).buffer;
      if (v.t === 'u8') return unb64(v.v);
      if (v.t === 'a') return v.v.map(unpack);
      if (v.t === 'o') { const o = {}; for (const k in v.v) o[k] = unpack(v.v[k]); return o; }
    }
    return v;
  }

  async function bkDerive(pass, salt) {
    const base = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: salt, iterations: BK_ITER, hash: 'SHA-256' },
      base,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  function askPass(opts) {
    return new Promise(function (res) {
      const box = $('#pass-ask');
      const inp = $('#pass-input');
      const err = $('#pass-err');
      $('#pass-title').textContent = opts.title;
      $('#pass-note').textContent = opts.note || '';
      $('#pass-yes').textContent = opts.yes || 'تمام';
      inp.value = '';
      err.textContent = '';
      err.classList.remove('show');
      box.hidden = false;
      setTimeout(function () { try { inp.focus(); } catch (e) {} }, 80);
      function finish(val) {
        box.hidden = true;
        inp.removeEventListener('keydown', onKey);
        $('#pass-yes').removeEventListener('click', ok);
        $('#pass-no').removeEventListener('click', no);
        res(val);
      }
      function ok() {
        const v = inp.value.trim();
        if (v.length < (opts.min || 1)) {
          err.textContent = opts.err || 'اكتبي الكلمة.';
          err.classList.add('show');
          return;
        }
        finish(v);
      }
      function no() { finish(null); }
      function onKey(e) { if (e.key === 'Enter') { e.preventDefault(); ok(); } }
      inp.addEventListener('keydown', onKey);
      $('#pass-yes').addEventListener('click', ok);
      $('#pass-no').addEventListener('click', no);
    });
  }

  function askYes(text, yesLabel) {
    return new Promise(function (res) {
      let settled = false;
      function finish(v) {
        if (settled) return;
        settled = true;
        $('#confirm-no').removeEventListener('click', onNo);
        res(v);
      }
      function onNo() { finish(false); }
      $('#confirm-no').addEventListener('click', onNo);
      confirmAsk(text, yesLabel, function () { finish(true); });
    });
  }

  async function exportBackup() {
    const pass = await askPass({
      title: 'كلمة سر النسخة',
      note: 'اختاري كلمة طويلة تفتكريها. الملف مش هيتفتح من غيرها، ومفيش استرجاع لكلمة السر.',
      yes: 'كمّلي',
      min: 8,
      err: '٨ حروف على الأقل.'
    });
    if (!pass) return;
    const again = await askPass({
      title: 'تاني مرة',
      note: 'اكتبي نفس الكلمة تاني، عشان نتأكد إنها مظبوطة.',
      yes: 'اطلعي النسخة',
      min: 8,
      err: '٨ حروف على الأقل.'
    });
    if (!again) return;
    if (again !== pass) { toast('الكلمتين مش زي بعض.'); return; }
    toast('بجهّز النسخة...');
    try {
      const dump = {
        pages: await idbAll('pages'),
        audio: await idbAll('audio'),
        photos: await idbAll('photos'),
        meta: await idbAll('meta')
      };
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const key = await bkDerive(pass, salt);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, key, enc.encode(JSON.stringify(pack(dump))));
      const payload = {
        app: 'noon-diary',
        v: 1,
        at: new Date().toISOString(),
        kdf: { alg: 'PBKDF2-SHA256', iter: BK_ITER, salt: b64(salt) },
        iv: b64(iv),
        ct: b64(new Uint8Array(ct))
      };
      const name = 'noon-diary-' + dayKey() + '.noonbak';
      const blob = new Blob([JSON.stringify(payload)], { type: 'application/octet-stream' });
      const file = new File([blob], name, { type: 'application/octet-stream' });
      let done = false;
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: 'نسخة سِتر' });
          done = true;
        } catch (e) {
          if (e && e.name === 'AbortError') done = true;
        }
      }
      if (!done) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 6000);
      }
      await idbPut('meta', { key: 'lastBackup', at: Date.now() });
      toast('النسخة طلعت. حطيها في مكان آمن.');
    } catch (e) {
      toast('مش عارفة أطلّع النسخة دلوقتي.');
    }
  }

  async function importBackup(file) {
    if (!file) return;
    let payload;
    try {
      payload = JSON.parse(await file.text());
    } catch (e) {
      toast('الملف ده مش نسخة من الدفتر.');
      return;
    }
    if (!payload || payload.app !== 'noon-diary' || !payload.ct || !payload.kdf) {
      toast('الملف ده مش نسخة من الدفتر.');
      return;
    }
    const pass = await askPass({
      title: 'كلمة سر النسخة',
      note: 'نفس الكلمة اللي عملتي بيها النسخة.',
      yes: 'افتحي النسخة',
      min: 1,
      err: 'اكتبي الكلمة.'
    });
    if (!pass) return;
    let dump;
    try {
      const key = await bkDerive(pass, unb64(payload.kdf.salt));
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(payload.iv) }, key, unb64(payload.ct));
      dump = unpack(JSON.parse(dec.decode(plain)));
    } catch (e) {
      toast('كلمة السر غلط، أو الملف بايظ.');
      return;
    }
    const ok = await askYes('هيتمسح اللي على الموبايل دلوقتي ويتحط مكانه اللي في النسخة، والأرقام السرية هتبقى أرقام النسخة. مفيش رجوع.', 'استرجاع');
    if (!ok) return;
    toast('برجّع النسخة...');
    try {
      const names = ['pages', 'audio', 'photos', 'meta'];
      for (let i = 0; i < names.length; i++) {
        const tx = db.transaction(names[i], 'readwrite');
        tx.objectStore(names[i]).clear();
        await new Promise(function (r) { tx.oncomplete = r; tx.onerror = r; tx.onabort = r; });
      }
      for (let i = 0; i < names.length; i++) {
        const rows = dump[names[i]] || [];
        if (!rows.length) continue;
        const tx = db.transaction(names[i], 'readwrite');
        rows.forEach(function (row) { tx.objectStore(names[i]).put(row); });
        await new Promise(function (r) { tx.oncomplete = r; tx.onerror = r; tx.onabort = r; });
      }
      toast('رجعت النسخة. الدفتر هيتقفل دلوقتي.');
      setTimeout(function () { location.reload(); }, 1000);
    } catch (e) {
      toast('حصلت مشكلة في الاسترجاع.');
    }
  }

  function bindBackup() {
    const out = $('#btn-backup-out');
    const inn = $('#btn-backup-in');
    if (out) out.addEventListener('click', function () { closePanel(); exportBackup(); });
    if (inn) inn.addEventListener('click', function () { closePanel(); $('#file-backup').click(); });
    const inp = $('#file-backup');
    if (inp) inp.addEventListener('change', function (e) {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      importBackup(f);
    });
  }

  /* ---------------- البحث ---------------- */

  function normAr(v) {
    return (v || '').replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/[ىی]/g, 'ي').toLowerCase();
  }

  function closeSearch() {
    const w = $('#search-wrap');
    if (w) w.hidden = true;
  }

  function openSearch() {
    const w = $('#search-wrap');
    if (!w) return;
    w.hidden = false;
    const inp = $('#search-input');
    inp.value = '';
    $('#search-results').replaceChildren();
    setTimeout(function () { try { inp.focus(); } catch (e) {} }, 80);
  }

  function renderSearch(q) {
    const box = $('#search-results');
    box.replaceChildren();
    const needle = normAr(q.trim());
    if (needle.length < 2) return;
    const keys = Array.from(state.pages.keys()).sort().reverse();
    let hits = 0;
    for (const k of keys) {
      const d = state.pages.get(k) || {};
      const text = d.text || '';
      const hay = normAr(text + ' ' + (d.moods || []).join(' '));
      const at = hay.indexOf(needle);
      if (at < 0) continue;
      hits += 1;
      const row = el('button', 'search-hit');
      row.type = 'button';
      const dt = el('span', 'search-date');
      dt.textContent = prettyDate(k);
      const sn = el('span', 'search-snip');
      if (at >= 0 && text) {
        const start = Math.max(0, at - 30);
        const end = Math.min(text.length, at + needle.length + 50);
        const before = (start > 0 ? '… ' : '') + text.slice(start, at);
        const mid = text.slice(at, at + needle.length);
        const after = text.slice(at + needle.length, end) + (end < text.length ? ' …' : '');
        sn.appendChild(document.createTextNode(before));
        const b = el('b');
        b.textContent = mid;
        sn.appendChild(b);
        sn.appendChild(document.createTextNode(after));
      } else {
        sn.textContent = (d.moods || []).join('، ');
      }
      row.appendChild(dt);
      row.appendChild(sn);
      row.addEventListener('click', function () {
        closeSearch();
        if (state.viewDate !== k) go(k);
      });
      box.appendChild(row);
      if (hits >= 40) break;
    }
    if (!hits) {
      const p = el('p', 'search-empty');
      p.textContent = 'مفيش صفحة فيها الكلمة دي.';
      box.appendChild(p);
    }
  }

  function bindSearch() {
    const btn = $('#btn-search');
    if (btn) btn.addEventListener('click', openSearch);
    const w = $('#search-wrap');
    if (w) w.addEventListener('click', function (e) { if (e.target === w) closeSearch(); });
    const inp = $('#search-input');
    if (inp) {
      let t = null;
      inp.addEventListener('input', function () {
        if (t) clearTimeout(t);
        t = setTimeout(function () { renderSearch(inp.value); }, 140);
      });
    }
  }

  /* ---------------- تصدير نص عادي ---------------- */

  async function exportText() {
    await saveNow();
    const keys = Array.from(state.pages.keys()).sort();
    if (!keys.length) { toast('لسه مفيش كلام في الدفتر.'); return; }
    const out = ['سِتر', ''];
    for (const k of keys) {
      const d = state.pages.get(k) || {};
      out.push(prettyDate(k));
      if (d.moods && d.moods.length) out.push('المشاعر: ' + d.moods.join('، '));
      const bits = [];
      if (d.photo) bits.push('صورة');
      if (d.audios && d.audios.length) bits.push(arDigits(d.audios.length) + ' تسجيل صوتي');
      if (bits.length) out.push('[' + bits.join(' · ') + ']');
      out.push('');
      if (d.text) out.push(d.text.trim());
      out.push('');
      out.push('— — —');
      out.push('');
    }
    const name = 'noon-diary-' + dayKey() + '.txt';
    const blob = new Blob([out.join('\n')], { type: 'text/plain;charset=utf-8' });
    const file = new File([blob], name, { type: 'text/plain' });
    let done = false;
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: 'سِتر' });
        done = true;
      } catch (e) {
        if (e && e.name === 'AbortError') done = true;
      }
    }
    if (!done) {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 6000);
    }
    toast('الملف طلع. تقدر تقراه في أي مكان.');
  }

  /* ---------------- الإقلاع ---------------- */

  async function boot() {
    db = await idbOpen();

    if (!window.crypto || !window.crypto.subtle) {
      show('screen-setup');
      $('#setup-instruction').textContent = 'الدفتر محتاج يفتح من لينك آمن.';
      $('#setup-error').textContent = 'المتصفح ده مش بيدعم التشفير اللي محتاجينه.';
      $('#setup-error').classList.add('show');
      $('#setup-keypad').hidden = true;
      return;
    }

    buildKeypad($('#setup-keypad'), setupDigit, setupErase);
    buildKeypad($('#lock-keypad'), lockDigit, lockErase);

    const rec = await idbGet('meta', 'lock');
    if (rec) initLock(); else initSetup();

    $('#btn-mic').addEventListener('click', toggleRec);
    $('#btn-older').addEventListener('click', goOlder);
    $('#btn-today').addEventListener('click', function () { go(state.today); });
    $('#btn-read').addEventListener('click', readPage);
    bindHome();

    bindPanel();
    bootSplash();
    const iw = $('#install-wrap');
    if (iw) {
      iw.addEventListener('click', function (e) { if (e.target === iw) closeInstall(); });
      const iok = $('#install-ok');
      if (iok) iok.addEventListener('click', closeInstall);
      const igo = $('#install-go');
      if (igo) igo.addEventListener('click', async function () {
        if (!deferredPrompt) { closeInstall(); return; }
        await installTap();
        closeInstall();
      });
      document.querySelectorAll('.install-btn').forEach(function (b) {
        b.addEventListener('click', installTap);
      });
      updateInstallButtons();
    }
    bindBackup();
    bindSearch();
    const tx = $('#btn-text-out');
    if (tx) tx.addEventListener('click', function () { closePanel(); exportText(); });

    const fr = $('#btn-forgot');
    if (fr) fr.addEventListener('click', forgotPin);
    const cp = $('#btn-change-pin');
    if (cp) cp.addEventListener('click', function () { closePanel(); startPinChange(); });
    const nc = $('#btn-new-code');
    if (nc) nc.addEventListener('click', async function () {
      closePanel();
      if (!state.dekRaw) { toast('مش متاح دلوقتي.'); return; }
      const ok = await askYes('كود جديد بدل القديم؟ الكود القديم هيبقى مش شغال.', 'كود جديد');
      if (!ok) return;
      const code = await makeRecovery(state.dekRaw);
      showRecovery(code, function () { show('screen-page'); });
    });
    const nx = $('#nudge-x');
    if (nx) nx.addEventListener('click', async function () {
      await idbPut('meta', { key: 'nudgeDismissed', at: Date.now() });
      $('#lock-nudge').hidden = true;
    });
    const al = $('#autolock');
    if (al) {
      idbGet('meta', 'autolock').then(function (r) {
        const v = r && typeof r.value === 'number' ? r.value : 0;
        state.autoLock = v;
        al.value = String(v);
      });
      al.addEventListener('change', async function () {
        const v = parseInt(al.value, 10);
        state.autoLock = v;
        await idbPut('meta', { key: 'autolock', value: v });
        toast(v < 0 ? 'القفل التلقائي اتقفل.' : 'تمام، هتقفل لوحدها.');
      });
    }
    bindGestures();

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        saveNow();
        state.hiddenAt = Date.now();
      } else if (state.hiddenAt && state.key) {
        const mins = state.autoLock;
        if (mins < 0) return;
        const grace = mins === 0 ? 20000 : mins * 60000;
        if (Date.now() - state.hiddenAt > grace) lockNow();
      }
    });

    window.addEventListener('pagehide', function () { saveNow(); });

    setInterval(function () {
      const t = dayKey();
      if (t !== state.today && state.key) {
        state.today = t;
        refreshDates();
        render(t, true);
        updateNav();
      }
      if (state.nightAuto && state.key) applyNight(autoNight());
    }, 60000);

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(function () {});
    }
  }

  boot();
})();
