/* Easy AI on a computer: does in the browser what the phone does natively.
   Only used when the page is not inside the Android app. */
(function () {
  'use strict';
  if (window.Native) return; // inside the Android app

  const ls = (() => { try { return window.localStorage; } catch (e) { return null; } })();
  const get = (k, d) => { try { const v = ls && ls.getItem(k); return v == null ? d : v; } catch (e) { return d; } };
  const set = (k, v) => { try { if (ls) ls.setItem(k, v); } catch (e) { } };
  // Touch ID or the computer's fingerprint reader, through the browser's own passkey prompt
  let bioOk = false;
  try { if (window.PublicKeyCredential && PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable) PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().then((v) => { bioOk = !!v; }).catch(() => { }); } catch (e) { }
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const bioMake = () => navigator.credentials.create({ publicKey: {
    challenge: crypto.getRandomValues(new Uint8Array(32)), rp: { name: 'Easy AI' },
    user: { id: crypto.getRandomValues(new Uint8Array(16)), name: 'Easy AI lock', displayName: 'Easy AI lock' },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' }, timeout: 60000
  } }).then((c) => { const r = new Uint8Array(c.rawId); let t = ''; r.forEach((b) => { t += String.fromCharCode(b); }); return btoa(t); });
  const call = (fn, ...a) => { try { const E = window.EasyAI; if (E && E[fn]) E[fn](...a); } catch (e) { } };
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const API_URL = 'https://api.anthropic.com/v1/messages';

  // ---------- voice out (browser voices) ----------
  let voicePref = { name: '', rate: 0.95, pitch: 1.0 };
  let gen = 0;
  function englishVoices() {
    const all = (window.speechSynthesis && speechSynthesis.getVoices()) || [];
    return all.filter((v) => /^en([-_]|$)/i.test(v.lang));
  }
  function bestVoice() {
    const vs = englishVoices();
    const score = (v) => (/natural|neural|online|google/i.test(v.name) ? 50 : 0) + (/en[-_]GB/i.test(v.lang) ? 20 : /en[-_]US/i.test(v.lang) ? 15 : 0) + (v.localService ? 0 : 5);
    return vs.sort((a, b) => score(b) - score(a))[0] || null;
  }
  function pickVoice() {
    const vs = englishVoices();
    return vs.find((v) => v.name === voicePref.name) || bestVoice();
  }
  if (window.speechSynthesis) speechSynthesis.onvoiceschanged = () => call('onVoices');

  // ---------- natural voice (ElevenLabs) ----------
  // Each sentence becomes speech at ElevenLabs; the next one is fetched while this one plays.
  // If it can't be reached, the rest of the reply uses the browser's voice.
  const EL_VOICE = '21m00Tcm4TlvDq8ikWAM';
  let elQ = [], elPlaying = null, elDown = false, elPrev = '';
  const elAudio = typeof Audio === 'function' ? new Audio() : null;
  // iPhones only play sound after a tap, so the first tap unlocks the player for later replies
  let elUnlocked = false;
  const unlock = () => {
    if (elUnlocked || !elAudio || !get('easyai-eleven', '')) return;
    elUnlocked = true;
    elAudio.src = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';
    const p = elAudio.play(); if (p && p.catch) p.catch(() => { elUnlocked = false; });
  };
  document.addEventListener('pointerdown', unlock, true);
  document.addEventListener('touchend', unlock, true);
  const elOn = () => !elDown && !!get('easyai-eleven', '') && !!elAudio;
  function elStop() {
    elQ.forEach((it) => { if (it.url) URL.revokeObjectURL(it.url); });
    elQ = []; elPrev = '';
    if (elPlaying) { if (elPlaying.url) URL.revokeObjectURL(elPlaying.url); elPlaying = null; }
    if (elAudio) { try { elAudio.pause(); } catch (e) { } elAudio.onended = elAudio.onerror = null; }
  }
  function elFetch(it, g) {
    const voice = get('easyai-elevenvoice', '') || EL_VOICE;
    const body = { text: it.text, model_id: 'eleven_flash_v2_5' };
    if (it.prev) body.previous_text = it.prev;
    fetch('https://api.elevenlabs.io/v1/text-to-speech/' + encodeURIComponent(voice) + '?output_format=mp3_44100_64', {
      method: 'POST', headers: { 'xi-api-key': get('easyai-eleven', ''), 'Content-Type': 'application/json', Accept: 'audio/mpeg' }, body: JSON.stringify(body)
    }).then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.blob(); })
      .then((b) => { if (g === gen) it.url = URL.createObjectURL(b); })
      .catch(() => { it.failed = true; })
      .finally(() => { if (g === gen && !elPlaying) elNext(g); });
  }
  function elFallback(g) {
    elDown = true;
    const rest = elQ.splice(0);
    rest.forEach((it) => { if (it.url) URL.revokeObjectURL(it.url); browserSpeak(it.text, it.id, false); });
  }
  function elNext(g) {
    if (g !== gen || elPlaying) return;
    const it = elQ[0];
    if (!it) return;
    if (it.failed) { elFallback(g); return; }
    if (!it.url) return; // still on its way; its fetch calls back
    elQ.shift();
    elPlaying = it;
    const done = () => {
      if (g !== gen) return;
      URL.revokeObjectURL(it.url);
      elPlaying = null;
      call('onSpeak', 'done', it.id);
      elNext(g);
    };
    elAudio.onended = done;
    elAudio.onerror = () => { if (g !== gen) return; elPlaying = null; it.failed = true; elQ.unshift(it); elFallback(g); };
    elAudio.src = it.url;
    const p = elAudio.play();
    if (p && p.catch) p.catch(() => { if (g !== gen || elPlaying !== it) return; elPlaying = null; it.failed = true; elQ.unshift(it); elFallback(g); });
  }
  function browserSpeak(text, id, first) {
    if (!window.speechSynthesis) { setTimeout(() => call('onSpeak', 'done', id), 50); return; }
    if (first) { gen++; speechSynthesis.cancel(); }
    const g = gen;
    const u = new SpeechSynthesisUtterance(text);
    const v = pickVoice();
    if (v) { u.voice = v; u.lang = v.lang; }
    u.rate = Number(voicePref.rate) || 0.95;
    u.pitch = Number(voicePref.pitch) || 1;
    u.onend = () => { if (g === gen) call('onSpeak', 'done', id); };
    u.onerror = () => { if (g === gen) call('onSpeak', 'done', id); };
    speechSynthesis.speak(u);
  }

  // ---------- voice in (Chrome / Edge speech recognition) ----------
  let rec = null;

  // ---------- sounds ----------
  let ringAudio = null;
  function soundUrl(key, brief) {
    if (!key || key === 'default') key = brief ? 'ring_sunrise' : 'chime_soft_glass';
    return 'sounds/' + key + '.ogg';
  }
  function stopRing() { if (ringAudio) { try { ringAudio.pause(); } catch (e) { } ringAudio = null; } }
  // A reminder plays its light chime once, softly. A brief call rings like a phone for up to 30 seconds.
  function startRing(brief) {
    stopRing();
    const st = state();
    const s = st.settings || {};
    const a = new Audio(soundUrl(brief ? s.ringtone : s.chime, brief));
    a.loop = !!brief;
    a.volume = brief ? 0.9 : 0.6;
    a.onended = () => { if (ringAudio === a) ringAudio = null; };
    ringAudio = a;
    a.play().catch(() => { });
    if (brief) setTimeout(() => { if (ringAudio === a) stopRing(); }, 30 * 1000);
  }
  let previewAudio = null;

  // ---------- state ----------
  function state() { try { return JSON.parse(get('easyai-state', '') || '{}'); } catch (e) { return {}; } }

  // ---------- reminders and briefs while the page is open ----------
  const fired = new Set((() => { try { return JSON.parse(get('easyai-fired', '[]')); } catch (e) { return []; } })());
  function markFired(k) { fired.add(k); set('easyai-fired', JSON.stringify([...fired].slice(-300))); }
  function occurs(t, day) {
    if (t.repeat && (t.skipDates || []).includes(day)) return false;
    if (day === t.date) return true;
    if (!t.repeat || day < t.date) return false;
    const [y, m, d] = day.split('-').map(Number), wd = new Date(y, m - 1, d).getDay();
    if (t.until && day > t.until) return false;
    if (t.repeat === 'daily') return true;
    if (t.repeat === 'weekdays') return wd !== 0 && wd !== 6;
    if (t.repeat === 'weekly') { const [a, b, c] = t.date.split('-').map(Number); return wd === new Date(a, b - 1, c).getDay(); }
    return false;
  }
  const isDone = (t, day) => t.repeat ? (t.doneDates || []).includes(day) : !!t.done;
  function at(day, hhmm) { const [y, m, d] = day.split('-').map(Number), [h, mi] = hhmm.split(':').map(Number); return new Date(y, m - 1, d, h, mi).getTime(); }
  function fire(ring) {
    startRing(ring.kind === 'brief');
    try {
      if ('Notification' in window && Notification.permission === 'granted') {
        const n = new Notification(ring.kind === 'brief' ? 'Easy AI is calling' : (ring.title || 'Reminder'), {
          body: ring.kind === 'brief' ? (ring.brief === 'evening' ? 'Evening check-out' : 'Morning check-in') : 'Reminder' + (ring.time ? ' · ' + ring.time : ''),
          icon: 'icons/icon-192.png', tag: ring.key, requireInteraction: true, silent: true
        });
        n.onclick = () => { window.focus(); n.close(); };
      }
    } catch (e) { }
    call('openRing', ring);
  }
  function tick() {
    const st = state(), now = Date.now(), today = ymd(new Date());
    const tasks = st.tasks || [], s = st.settings || {};
    for (const t of tasks) {
      if (!t.time || t.remind == null) continue;
      for (const day of [today, ymd(new Date(now + 86400000))]) {
        if (!occurs(t, day) || isDone(t, day)) continue;
        const when = at(day, t.time) - Number(t.remind) * 60000;
        const key = 'task:' + t.id + ':' + day + ':' + t.time;
        if (now >= when && now - when < 120000 && !fired.has(key)) {
          markFired(key);
          fire({ kind: 'reminder', taskId: t.id, title: t.title, day, time: t.time, remind: t.remind, key });
          return;
        }
      }
    }
    for (const which of ['morning', 'evening']) {
      if (s[which + 'On'] === false) continue;
      const tm = s[which] || (which === 'morning' ? '06:45' : '20:45');
      const when = at(today, tm), key = 'brief:' + which + ':' + today;
      if (now >= when && now - when < 120000 && !fired.has(key)) {
        markFired(key);
        fire({ kind: 'brief', brief: which, day: today, time: tm, key, title: which === 'morning' ? 'Morning check-in' : 'Evening check-out' });
        return;
      }
    }
    const sn = (() => { try { return JSON.parse(get('easyai-snoozes', '[]')); } catch (e) { return []; } })();
    const due = sn.find((x) => x.at <= now);
    if (due) {
      set('easyai-snoozes', JSON.stringify(sn.filter((x) => x !== due)));
      fire(Object.assign({}, due, { snooze: true, key: 'snooze:' + due.key + ':' + due.at }));
    }
  }
  setInterval(tick, 15000);
  setTimeout(tick, 3000);

  // ---------- app lock: a scrambled copy of the PIN in this browser, never the PIN itself ----------
  const lockGet = () => { try { return JSON.parse(get('easyai-lock', '') || '{}'); } catch (e) { return {}; } };
  const lockPut = (o) => set('easyai-lock', JSON.stringify(o));
  const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
  async function lockHash(pin, salt) {
    const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
    return b64(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: Uint8Array.from(atob(salt), (c) => c.charCodeAt(0)), iterations: 200000 }, k, 256));
  }
  const lockWait = (o) => Math.min(900, Math.max(0, Math.ceil(((o.until || 0) - Date.now()) / 1000)));

  // ---------- the bridge ----------
  window.Native = {
    isWeb: true,
    loadState: () => get('easyai-state', ''),
    saveState: (j) => set('easyai-state', j),
    takePendingRing: () => '',
    ringAction: (what, json) => {
      stopRing();
      let r = {}; try { r = JSON.parse(json); } catch (e) { }
      if (what === 'done' && r.taskId) {
        const st = state();
        const t = (st.tasks || []).find((x) => x.id === r.taskId);
        if (t) {
          if (t.repeat) { const s = new Set(t.doneDates || []); s.add(r.day); t.doneDates = [...s]; } else t.done = true;
          set('easyai-state', JSON.stringify(st));
        }
      }
      if (what === 'snooze' || what === 'later') {
        const sn = (() => { try { return JSON.parse(get('easyai-snoozes', '[]')); } catch (e) { return []; } })();
        sn.push(Object.assign({}, r, { at: Date.now() + (what === 'snooze' ? 10 : 15) * 60000 }));
        set('easyai-snoozes', JSON.stringify(sn));
      }
    },
    stopRinging: () => stopRing(),
    ringClosed: () => stopRing(),
    setStatusBar: (color) => { const m = document.querySelector('meta[name=theme-color]'); if (m) m.setAttribute('content', color); },
    setScreen: () => { },
    launchMode: () => '',
    isLocked: () => false,
    lockInfo: () => { const o = lockGet(); return JSON.stringify({ on: !!o.hash, bio: !!(o.bio && o.cred), after: o.after == null ? 1 : o.after, bioReady: bioOk, phoneLock: false }); },
    lockSetPin: async (pin) => {
      const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
      const p = lockGet(); lockPut({ salt, hash: await lockHash(pin, salt), after: p.after, bio: p.bio, cred: p.cred });
      return true;
    },
    lockOff: () => lockPut({}),
    lockOptions: (bio, after) => {
      const o = lockGet();
      if (!bio || o.cred) { lockPut(Object.assign(o, { after, bio: !!bio && !!o.cred })); return; }
      // first time: make a Touch ID / fingerprint key on this computer, kept by the computer itself
      bioMake().then((id) => { lockPut(Object.assign(lockGet(), { after, bio: true, cred: id })); call('onPermissions'); }).catch(() => { call('onPermissions'); });
    },
    lockCheck: async (pin) => {
      let o = lockGet();
      if (lockWait(o)) return JSON.stringify({ ok: false, wait: lockWait(o) });
      const ok = (await lockHash(pin, o.salt)) === o.hash;
      o = lockGet();
      o.fails = ok ? 0 : (o.fails || 0) + 1;
      o.until = !ok && o.fails >= 5 ? Date.now() + 1000 * Math.min(900, 30 * Math.pow(2, Math.min(5, o.fails - 5))) : 0;
      lockPut(o);
      return JSON.stringify({ ok, wait: lockWait(o) });
    },
    lockFingerprint: () => {
      const o = lockGet();
      if (!o.cred || !navigator.credentials) { call('onLockAuth', 'bio', false); return; }
      navigator.credentials.get({ publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)), allowCredentials: [{ type: 'public-key', id: unb64(o.cred) }], userVerification: 'required', timeout: 60000 } })
        .then((c) => call('onLockAuth', 'bio', !!c)).catch(() => call('onLockAuth', 'bio', false));
    },
    lockPhone: () => call('onLockAuth', 'device', false),
    /** Asks for Touch ID before something big. Returns false when this computer can't ask, so the app asks another way. */
    confirmIdentity: () => {
      if (!bioOk || !navigator.credentials) return false;
      const o = lockGet();
      const ask = o.cred
        ? navigator.credentials.get({ publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)), allowCredentials: [{ type: 'public-key', id: unb64(o.cred) }], userVerification: 'required', timeout: 60000 } }).then((c) => !!c)
        : bioMake().then((id) => { lockPut(Object.assign(lockGet(), { cred: id })); return true; });
      ask.then((ok) => call('onConfirm', ok)).catch(() => call('onConfirm', false));
      return true;
    },
    finishTalk: () => { },
    systemDark: () => !!(window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches),

    canSpeak: () => !!window.speechSynthesis,
    speakQueued: (text, id, first) => {
      if (first) { gen++; elStop(); elDown = false; if (window.speechSynthesis) speechSynthesis.cancel(); }
      if (!elOn()) { browserSpeak(text, id, false); return; }
      const it = { text, id, prev: elPrev };
      elPrev = text;
      elQ.push(it);
      elFetch(it, gen);
      if (!elPlaying) elNext(gen);
    },
    speak: (text, id) => window.Native.speakQueued(text, id, true),
    stopSpeaking: () => { gen++; elStop(); if (window.speechSynthesis) speechSynthesis.cancel(); },
    pauseSpeaking: () => { gen++; elStop(); if (window.speechSynthesis) speechSynthesis.cancel(); },
    setSpeaker: () => { },
    setVoice: (json) => { try { voicePref = Object.assign(voicePref, JSON.parse(json)); } catch (e) { } },
    voiceList: () => {
      const vs = englishVoices();
      if (!vs.length) return JSON.stringify({ engines: [], voices: [] });
      const cur = pickVoice();
      return JSON.stringify({
        engines: [], engine: '', current: cur ? cur.name : '',
        voices: vs.map((v) => ({ name: v.name, label: v.name.replace(/^(Microsoft|Google)\s+/, '') + ' · ' + v.lang }))
      });
    },

    listen: () => {
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SR) { setTimeout(() => call('onListen', { type: 'error', code: 'unavailable' }), 30); return; }
      try { if (rec) rec.abort(); } catch (e) { }
      rec = new SR();
      rec.lang = (navigator.language || 'en-GB');
      rec.interimResults = true;
      rec.continuous = false;
      rec.maxAlternatives = 1;
      let finalText = '', got = false;
      rec.onstart = () => call('onListen', { type: 'ready' });
      rec.onresult = (e) => {
        let interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const r = e.results[i];
          if (r.isFinal) finalText += r[0].transcript; else interim += r[0].transcript;
        }
        got = true;
        if (interim) call('onListen', { type: 'partial', text: (finalText + ' ' + interim).trim() });
      };
      rec.onerror = (e) => {
        const map = { 'no-speech': 6, 'audio-capture': 3, 'not-allowed': 'denied', 'service-not-allowed': 'denied', network: 2 };
        if (e.error === 'aborted') return;
        got = true;
        call('onListen', { type: 'error', code: map[e.error] || 5 });
      };
      rec.onend = () => {
        if (finalText.trim()) call('onListen', { type: 'final', text: finalText.trim() });
        else if (!got) call('onListen', { type: 'error', code: 7 });
        rec = null;
      };
      try { rec.start(); } catch (e) { call('onListen', { type: 'error', code: 'unavailable' }); }
    },
    stopListening: () => { try { if (rec) rec.abort(); } catch (e) { } rec = null; },
    // the browser never stops the voice to listen, so talking over it is the same as listening
    listenOver: () => window.Native.listen(),

    // link previews come from microlink's free service: websites don't let other sites read their previews
    linkPreview: (u) => {
      fetch('https://api.microlink.io/?url=' + encodeURIComponent(u))
        .then((r) => r.json())
        .then((j) => {
          const d = (j && j.status === 'success' && j.data) || {};
          call('onLinkPreview', JSON.stringify({ url: u, title: d.title || '', image: (d.image && d.image.url) || (d.logo && d.logo.url) || '', site: d.publisher || '' }));
        })
        .catch(() => call('onLinkPreview', JSON.stringify({ url: u })));
    },

    hasElevenKey: () => !!get('easyai-eleven', ''),
    elevenKeyHint: () => { const k = get('easyai-eleven', ''); return k.length < 8 ? '' : k.slice(0, 4) + '…' + k.slice(-4); },
    setElevenKey: (k) => { elStop(); elDown = false; set('easyai-eleven', String(k || '').trim()); },
    elevenVoice: () => get('easyai-elevenvoice', ''),
    setElevenVoice: (v) => { elDown = false; set('easyai-elevenvoice', String(v || '')); },
    elevenVoices: () => {
      fetch('https://api.elevenlabs.io/v2/voices?page_size=100', { headers: { 'xi-api-key': get('easyai-eleven', '') } })
        .then(async (r) => call('onElevenVoices', JSON.stringify({ status: r.status, body: await r.text() })))
        .catch(() => call('onElevenVoices', JSON.stringify({ status: 0, body: '' })));
    },

    hasApiKey: () => !!get('easyai-key', ''),
    apiKeyHint: () => { const k = get('easyai-key', ''); return k.length < 8 ? '' : k.slice(0, 7) + '…' + k.slice(-4); },
    setApiKey: (k) => set('easyai-key', String(k || '').trim()),
    askClaude: (body, id) => {
      const key = get('easyai-key', '');
      if (!key) { setTimeout(() => call('onClaude', id, -1, '{"error":{"type":"no_key"}}'), 10); return; }
      fetch(API_URL, { method: 'POST', headers: headers(key), body })
        .then(async (r) => call('onClaude', id, r.status, await r.text()))
        .catch((e) => call('onClaude', id, 0, JSON.stringify({ error: { type: 'network', message: String(e) } })));
    },
    askClaudeStream: (body, id) => {
      const key = get('easyai-key', '');
      if (!key) { setTimeout(() => call('onClaudeEnd', id, -1, '{"error":{"type":"no_key"}}'), 10); return; }
      fetch(API_URL, { method: 'POST', headers: Object.assign(headers(key), { accept: 'text/event-stream' }), body })
        .then(async (r) => {
          if (!r.ok || !r.body) { call('onClaudeEnd', id, r.status, await r.text()); return; }
          const reader = r.body.getReader(), dec = new TextDecoder();
          let buf = '';
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            let nl;
            while ((nl = buf.indexOf('\n')) >= 0) {
              const line = buf.slice(0, nl).trim();
              buf = buf.slice(nl + 1);
              if (line.startsWith('data:')) {
                const data = line.slice(5).trim();
                if (data.startsWith('{')) { try { call('onClaudeEvent', id, JSON.parse(data)); } catch (e) { } }
              }
            }
          }
          call('onClaudeEnd', id, 200, '');
        })
        .catch((e) => call('onClaudeEnd', id, 0, JSON.stringify({ error: { type: 'network', message: String(e) } })));
    },

    permissions: () => JSON.stringify({ notifications: 'Notification' in window && Notification.permission === 'granted' }),
    fixPermission: (which) => {
      if (which === 'notifications' && 'Notification' in window) Notification.requestPermission().then(() => call('onPermissions'));
    },
    testRing: (kind) => {
      setTimeout(() => {
        const d = new Date(Date.now() + 10 * 60000);
        const time = pad(d.getHours()) + ':' + pad(d.getMinutes());
        fire(kind === 'brief'
          ? { kind: 'brief', brief: new Date().getHours() < 15 ? 'morning' : 'evening', title: 'Test brief', day: ymd(d), time, key: 'test:brief', test: true }
          : { kind: 'reminder', taskId: 'test', title: 'Test reminder', day: ymd(d), time, remind: 10, key: 'test:reminder', test: true });
      }, 5000);
    },
    upcoming: () => '[]',
    previewSound: (key, brief) => {
      try { if (previewAudio) previewAudio.pause(); } catch (e) { }
      previewAudio = new Audio(soundUrl(key, brief));
      previewAudio.play().catch(() => { });
    },
    stopSoundPreview: () => { try { if (previewAudio) previewAudio.pause(); } catch (e) { } },
    setSyncAuth: () => { }
  };
  function headers(key) {
    return {
      'content-type': 'application/json',
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true'
    };
  }

  // installable app
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    window.addEventListener('load', () => { navigator.serviceWorker.register('sw.js').catch(() => { }); });
  }
})();
