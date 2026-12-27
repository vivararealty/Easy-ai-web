/* Easy AI sync: keeps tasks and shared settings the same on the phone and the computer.
   Each task is one Firestore document: users/{uid}/tasks/{id} = { json, u (updated ms), deleted }.
   Shared settings live in users/{uid}/meta/settings = { json, u }. Newest change wins per task. */
(function () {
  'use strict';
  const cfg = window.EASYAI_FIREBASE;
  const ok = !!(cfg && cfg.apiKey && cfg.projectId && window.firebase);
  // settings that follow you between devices (voice, theme and lock-screen choices stay per device)
  const SHARED = ['name', 'morning', 'evening', 'morningOn', 'eveningOn', 'defaultRemind', 'voiceReplies', 'greetMorning', 'greetEvening', 'tone', 'brief', 'chime', 'ringtone', 'goals', 'vision'];

  let auth = null, db = null, user = null, unsubTasks = null, unsubSettings = null;
  let pendingGoogle = null;
  let lastTasks = {}, lastSettings = '', status = 'off', error = '', firstSnap = false, settingsSnap = false;
  const listeners = [];
  const notify = () => listeners.forEach((f) => { try { f(); } catch (e) { } });
  const strip = (t) => { const c = Object.assign({}, t); delete c._u; return JSON.stringify(c); };
  const pick = (s) => { const o = {}; SHARED.forEach((k) => { if (s && s[k] !== undefined) o[k] = s[k]; }); return o; };
  const app = () => window.EasyAI;

  function tasksRef() { return db.collection('users').doc(user.uid).collection('tasks'); }
  function settingsRef() { return db.collection('users').doc(user.uid).collection('meta').doc('settings'); }

  function handOffToPhone(u) {
    try {
      if (!window.Native || window.Native.isWeb || !window.Native.setSyncAuth) return;
      window.Native.setSyncAuth(u ? JSON.stringify({ apiKey: cfg.apiKey, projectId: cfg.projectId, uid: u.uid, refreshToken: u.refreshToken || '' }) : '');
    } catch (e) { }
  }

  function startListening() {
    stopListening();
    firstSnap = false; settingsSnap = false;
    status = 'syncing'; notify();
    unsubTasks = tasksRef().onSnapshot({ includeMetadataChanges: false }, (snap) => {
      const remote = {};
      snap.forEach((d) => {
        const x = d.data() || {};
        let task = null;
        if (!x.deleted && x.json) { try { task = JSON.parse(x.json); } catch (e) { task = null; } }
        remote[d.id] = { u: Number(x.u) || 0, deleted: !!x.deleted || !task, task };
      });
      firstSnap = true;
      merge(remote);
      status = snap.metadata.hasPendingWrites ? 'syncing' : 'synced';
      error = '';
      notify();
    }, (e) => { status = 'error'; error = String(e && e.message || e); notify(); });
    unsubSettings = settingsRef().onSnapshot((d) => {
      const x = d.exists ? d.data() : null;
      const E = app(); if (!E || !E.getState) return;
      const wasFirst = !settingsSnap;
      settingsSnap = true;
      if (!x || !x.json) { if (wasFirst) window.EasySync.push(E.getState()); return; }
      const st = E.getState();
      const localU = Number((st.settings || {})._u) || 0;
      if (Number(x.u) > localU) {
        let remote = {}; try { remote = JSON.parse(x.json); } catch (e) { return; }
        lastSettings = JSON.stringify(pick(remote));
        E.applyRemote(null, remote, Number(x.u));
      } else if (wasFirst) window.EasySync.push(st);
    }, () => { });
  }
  function stopListening() {
    if (unsubTasks) { unsubTasks(); unsubTasks = null; }
    if (unsubSettings) { unsubSettings(); unsubSettings = null; }
  }

  /** Combines what the server has with what this device has; newer edits win. */
  function merge(remote) {
    const E = app(); if (!E || !E.getState) return;
    const st = E.getState();
    const local = {};
    (st.tasks || []).forEach((t) => { local[t.id] = t; });
    const out = [];
    const seen = new Set();
    let changed = false;
    Object.keys(remote).forEach((id) => {
      seen.add(id);
      const r = remote[id], l = local[id], lu = l ? Number(l._u) || 0 : 0;
      if (r.deleted) { if (l && lu > r.u) out.push(l); else if (l) changed = true; return; }
      if (l && lu > r.u) out.push(l);
      else if (l && strip(l) === strip(r.task)) { l._u = r.u; out.push(l); }
      else { const t = Object.assign({}, r.task); t._u = r.u; out.push(t); changed = true; }
    });
    // tasks only on this device: new ones not uploaded yet
    Object.keys(local).forEach((id) => { if (!seen.has(id)) out.push(local[id]); });
    lastTasks = {};
    Object.keys(remote).forEach((id) => { if (!remote[id].deleted) lastTasks[id] = strip(remote[id].task); });
    if (changed) E.applyRemote(out, null, 0);
    else window.EasySync.push(st); // upload anything only this device has
  }

  window.EasySync = {
    available: ok,
    onChange(f) { listeners.push(f); },
    info() { return { available: ok, signedIn: !!user, email: user ? user.email : '', status, error }; },

    /** Called on every save: marks changed tasks and uploads them. */
    push(state) {
      if (!ok || !user || !firstSnap || !state) return;
      const now = Date.now();
      const batch = db.batch();
      let n = 0;
      const ids = new Set();
      (state.tasks || []).forEach((t) => {
        ids.add(t.id);
        const j = strip(t);
        if (lastTasks[t.id] !== j) {
          t._u = now;
          batch.set(tasksRef().doc(t.id), { json: JSON.stringify(t), u: now, deleted: false });
          lastTasks[t.id] = j;
          n++;
        }
      });
      Object.keys(lastTasks).forEach((id) => {
        if (!ids.has(id)) {
          batch.set(tasksRef().doc(id), { json: '', u: now, deleted: true });
          delete lastTasks[id];
          n++;
        }
      });
      const sj = JSON.stringify(pick(state.settings));
      if (settingsSnap && sj !== lastSettings) {
        state.settings._u = now;
        batch.set(settingsRef(), { json: sj, u: now });
        lastSettings = sj;
        n++;
      }
      if (!n) return;
      status = 'syncing'; notify();
      batch.commit().then(() => { status = 'synced'; error = ''; notify(); }).catch((e) => { status = 'error'; error = String(e && e.message || e); notify(); });
    },

    signIn(email, pw) { return auth.signInWithEmailAndPassword(String(email).trim(), pw); },
    /** Google: on the phone the system account picker gives a Google token; on the computer a Google window opens. */
    google() {
      const N = window.Native;
      if (N && !N.isWeb && N.googleSignIn) {
        const cid = window.EASYAI_GOOGLE_CLIENT_ID || '';
        if (!cid) return Promise.reject({ code: 'google-not-set' });
        return new Promise((res, rej) => { pendingGoogle = { res, rej }; try { N.googleSignIn(cid); } catch (e) { pendingGoogle = null; rej(e); } });
      }
      return auth.signInWithPopup(new firebase.auth.GoogleAuthProvider());
    },
    _google(idToken) { const p = pendingGoogle; pendingGoogle = null; if (!p) return; auth.signInWithCredential(firebase.auth.GoogleAuthProvider.credential(idToken)).then(p.res, p.rej); },
    _googleErr(m) { const p = pendingGoogle; pendingGoogle = null; if (p) p.rej({ code: /Cancel/i.test(m) ? 'google-cancel' : 'google-fail', message: m }); },
    signUp(email, pw) { return auth.createUserWithEmailAndPassword(String(email).trim(), pw); },
    reset(email) { return auth.sendPasswordResetEmail(String(email).trim()); },
    signOut() { handOffToPhone(null); return auth.signOut(); },
    message(e) {
      const c = (e && e.code) || '';
      if (/invalid-credential|wrong-password|user-not-found|invalid-login/.test(c)) return 'That email or password is not right.';
      if (/email-already-in-use/.test(c)) return 'That email already has an account. Sign in instead.';
      if (/weak-password/.test(c)) return 'Use a password of at least 6 characters.';
      if (/invalid-email/.test(c)) return 'That email doesn\'t look right.';
      if (/network/.test(c)) return 'No internet connection. Try again when you\'re online.';
      if (/too-many-requests/.test(c)) return 'Too many tries. Wait a minute and try again.';
      if (/google-cancel|popup-closed|cancelled-popup/.test(c)) return '';
      if (/google-not-set/.test(c)) return 'Google sign-in is almost ready: it needs the Google setup in Firebase.';
      if (/unauthorized-domain/.test(c)) return 'Add this site under Firebase › Authentication › Settings › Authorized domains.';
      if (/popup-blocked/.test(c)) return 'Allow pop-ups for this site, then try again.';
      if (/operation-not-allowed/.test(c) && /google/i.test((e && e.message) || '')) return 'Google sign-in is switched off in Firebase. Turn on Google under Authentication.';
      if (/google-fail/.test(c)) return 'Google sign-in didn\'t work: ' + ((e && e.message) || '').slice(0, 100);
      if (/operation-not-allowed/.test(c)) return 'Email sign-in is switched off in Firebase. Turn on Email/Password under Authentication.';
      return 'Something went wrong: ' + (c || (e && e.message) || 'unknown');
    }
  };

  if (!ok) return;
  try {
    firebase.initializeApp(cfg);
    auth = firebase.auth();
    db = firebase.firestore();
    try { db.enablePersistence({ synchronizeTabs: true }).catch(() => { }); } catch (e) { }
    auth.onAuthStateChanged((u) => {
      user = u || null;
      lastTasks = {}; lastSettings = '';
      if (user) { handOffToPhone(user); startListening(); }
      else { stopListening(); status = 'off'; }
      notify();
    });
    auth.onIdTokenChanged((u) => { if (u) handOffToPhone(u); });
  } catch (e) {
    status = 'error'; error = String(e && e.message || e);
  }
})();
