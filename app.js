/* Easy AI — personal assistant. Screens, tasks, briefs and the Claude assistant. */
(function () {
  'use strict';

  // ---------- bridge to the phone ----------
  const N = window.Native || makeMockNative();
  // Fastest, cheapest model first; if your account refuses it, the next one is tried and remembered.
  const MODELS = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-haiku-4-5', 'claude-sonnet-4-5'];
  let MODEL = MODELS[0];

  // ---------- helpers ----------
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const parse = (s) => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return ymd(d); };
  const today = () => ymd(new Date());
  const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const validTime = (t) => /^([01]?\d|2[0-3]):[0-5]\d$/.test(String(t || ''));
  const validDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !isNaN(parse(d).getTime());
  const normTime = (t) => { if (!validTime(t)) return ''; const [h, m] = t.split(':'); return pad(+h) + ':' + m; };
  function fmt12(t) {
    if (!validTime(t)) return '';
    const [h, m] = t.split(':').map(Number);
    return (h % 12 || 12) + (m ? ':' + pad(m) : '') + (h < 12 ? 'am' : 'pm');
  }
  function fmt12full(t) {
    if (!validTime(t)) return '';
    const [h, m] = t.split(':').map(Number);
    return (h % 12 || 12) + ':' + pad(m) + (h < 12 ? 'am' : 'pm');
  }
  const minsOf = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
  const nowMins = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
  const uid = () => 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  function listJoin(a) { return a.length < 2 ? (a[0] || '') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]; }
  function remindLabel(r) {
    if (r == null || r === '' || r < 0) return '';
    r = Number(r);
    if (r === 0) return 'Alarm at the time';
    if (r >= 1440) return 'Alarm 1 day before';
    if (r >= 60) return 'Alarm ' + (r / 60) + ' hr before';
    return 'Alarm ' + r + ' min before';
  }

  // ---------- state ----------
  const DEF = {
    name: '', morning: '06:45', evening: '20:45', morningOn: true, eveningOn: true,
    defaultRemind: 10, ringSilent: true, voiceReplies: true, talkOver: true,
    greetMorning: '', greetEvening: '', tone: 'friendly',
    theme: 'light', chime: 'chime_soft_glass', ringtone: 'ring_sunrise', talkLocked: true,
    voice: { engine: '', name: '', rate: 0.95, pitch: 1.0 },
    keepDays: 30,
    brief: { today: true, steps: true, pending: true, tomorrow: true, finished: false, week: false },
    goals: {}
  };
  let S = { tasks: [], trash: [], settings: JSON.parse(JSON.stringify(DEF)), onboarded: false };

  function load() {
    try {
      const raw = N.loadState();
      if (!raw) return;
      const o = JSON.parse(raw);
      S.tasks = Array.isArray(o.tasks) ? o.tasks.filter((t) => t && t.id && validDate(t.date)) : [];
      S.trash = Array.isArray(o.trash) ? o.trash.filter((e) => e && e.tid && e.kind) : [];
      S.settings = Object.assign({}, DEF, o.settings || {});
      S.settings.brief = Object.assign({}, DEF.brief, (o.settings || {}).brief || {});
      S.settings.voice = Object.assign({}, DEF.voice, (o.settings || {}).voice || {});
      const g = (o.settings || {}).goals;
      S.settings.goals = g && typeof g === 'object' && !Array.isArray(g) ? Object.assign({}, g) : {};
      if (MODELS.includes(S.settings.model)) MODEL = S.settings.model;
      S.onboarded = !!o.onboarded;
      purgeTrash();
      dayGoalsToPriorities();
      if (S.settings.goals) pruneGoals(S.settings.goals); // a month whose vision was deleted stands on its own
      if (!S.settings.goalStars) { S.tasks.forEach((t) => { if (goalsOfTask(t, t.date).length) t.star = true; }); S.settings.goalStars = 1; }
      if (!S.settings.weekNames) { Object.entries(S.settings.goals).forEach(([k, l]) => { if (k[0] !== 'w') return; (l || []).forEach((g) => { const ms = (g.up || []).map(findGoal).find(Boolean); if (!ms || ms.g.t === g.t) return; S.tasks.forEach((t) => { if ((g.links || []).includes(t.id) && t.title === ms.g.t) t.title = g.t; }); }); }); S.settings.weekNames = 1; }
    } catch (e) { /* keep defaults */ }
  }
  const WEB = !!N.isWeb;
  function save() {
    try { if (window.EasySync) EasySync.push(S); } catch (e) { }
    try { N.saveState(JSON.stringify(S)); } catch (e) { }
  }

  function occurs(t, day) {
    if (t.repeat && (t.skipDates || []).includes(day)) return false;
    if (day === t.date) return true;
    if (!t.repeat || day < t.date) return false;
    if (t.until && day > t.until) return false; // a goal's reminder stops when its week or month ends
    const wd = parse(day).getDay();
    if (t.repeat === 'daily') return true;
    if (t.repeat === 'weekdays') return wd !== 0 && wd !== 6;
    if (t.repeat === 'weekly') return wd === parse(t.date).getDay();
    return false;
  }
  const isDone = (t, day) => t.repeat ? (t.doneDates || []).includes(day) : !!t.done;
  function tasksOn(day) {
    return S.tasks.filter((t) => occurs(t, day)).sort((a, b) => (a.time || '99:99').localeCompare(b.time || '99:99') || a.title.localeCompare(b.title));
  }
  function overdueBefore(day) {
    return S.tasks.filter((t) => !t.repeat && !t.done && t.date < day && t.date >= addDays(day, -30));
  }
  const findTask = (id) => S.tasks.find((t) => t.id === id);

  // ---------- checklists: a reminder can hold steps ----------
  // One-off reminders keep a done flag on each step. Repeating ones keep the ticked step ids per day.
  const stepsOf = (t) => (t && Array.isArray(t.steps) ? t.steps : []);
  function stepDone(t, s, day) { return t.repeat ? ((t.stepDays || {})[day] || []).includes(s.id) : !!s.done; }
  // a step with head: true is a title that groups the steps under it; titles are never ticked or counted
  function stepCount(t, day) { const st = stepsOf(t).filter((s) => !s.head); return { total: st.length, done: st.filter((s) => stepDone(t, s, day)).length }; }
  /** When every step is ticked the reminder is done; unticking one makes it not done again. */
  function syncDoneFromSteps(t, day) { const c = stepCount(t, day); if (c.total) setDone(t, day, c.done === c.total); }
  function setStepDone(t, sid, day, done) {
    if (t.repeat) {
      t.stepDays = t.stepDays || {};
      const set = new Set(t.stepDays[day] || []);
      if (done) set.add(sid); else set.delete(sid);
      t.stepDays[day] = [...set];
      const old = addDays(today(), -60);
      Object.keys(t.stepDays).forEach((k) => { if (k < old || !t.stepDays[k].length) delete t.stepDays[k]; });
    } else {
      const s = stepsOf(t).find((x) => x.id === sid);
      if (s) s.done = !!done;
    }
    syncDoneFromSteps(t, day);
  }
  function addSteps(t, texts, day, asTitle) {
    const list = stepsOf(t).slice();
    (texts || []).forEach((x) => {
      let v = String(x == null ? '' : x).replace(/\s+/g, ' ').trim().slice(0, 140);
      const head = !!asTitle || /^#\s*/.test(v);
      v = v.replace(/^#\s*/, '').trim();
      if (v && list.length < 80) list.push(head ? { id: 's' + uid().slice(1), text: v, head: true } : { id: 's' + uid().slice(1), text: v, done: false });
    });
    t.steps = list;
    if (day) syncDoneFromSteps(t, day);
    return list;
  }
  const findStep = (t, sid) => stepsOf(t).find((s) => s.id === sid);

  // ---------- history: deleted things wait here, then go for good ----------
  function trashPush(entry) {
    entry.tid = 'h' + uid().slice(1);
    entry.at = Date.now();
    S.trash = [entry].concat(S.trash || []).slice(0, 400);
  }
  function purgeTrash() {
    const keep = Math.max(1, Number(S.settings.keepDays) || 30);
    const cut = Date.now() - keep * 864e5;
    S.trash = (S.trash || []).filter((e) => e && e.at >= cut);
  }
  function skipDay(t, day) {
    t.skipDates = Array.from(new Set([...(t.skipDates || []), day]));
    trashPush({ kind: 'day', taskId: t.id, title: t.title, day, time: t.time || '', steps: stepsOf(t).length });
  }
  function deleteStep(t, sid) {
    const list = stepsOf(t), i = list.findIndex((s) => s.id === sid);
    if (i < 0) return null;
    const s = list[i];
    t.steps = list.filter((x) => x !== s);
    trashPush({ kind: 'step', taskId: t.id, title: t.title, step: JSON.parse(JSON.stringify(s)), index: i });
    return s;
  }
  /** Puts a deleted thing back where it was. Returns a short message for the toast. */
  function restoreTrash(tid) {
    const e = (S.trash || []).find((x) => x.tid === tid);
    if (!e) return '';
    if (e.kind === 'task') {
      const t = JSON.parse(JSON.stringify(e.task));
      if (findTask(t.id)) t.id = uid();
      S.tasks.push(t);
    } else if (e.kind === 'day') {
      const t = findTask(e.taskId);
      if (!t) return 'Restore “' + e.title + '” first';
      t.skipDates = (t.skipDates || []).filter((d) => d !== e.day);
    } else if (e.kind === 'goals') { // all visions, months and weeks at once; nothing made since is lost
      const G = S.settings.goals || (S.settings.goals = {});
      Object.entries(e.goals || {}).forEach(([k, l]) => { const have = new Set((G[k] || []).map((g) => g.id)); G[k] = (G[k] || []).concat(l.filter((g) => !have.has(g.id))); });
    } else if (e.kind === 'step') {
      const t = findTask(e.taskId);
      if (!t) return 'Restore “' + e.title + '” first';
      const list = stepsOf(t).slice();
      const s = Object.assign({}, e.step);
      if (list.some((x) => x.id === s.id)) s.id = 's' + uid().slice(1);
      list.splice(Math.min(Math.max(0, e.index || 0), list.length), 0, s);
      t.steps = list;
      if (!t.repeat && !s.done) t.done = false;
    }
    S.trash = S.trash.filter((x) => x !== e);
    return 'Restored';
  }

  // ---------- task actions ----------
  function addTask(f) {
    const t = {
      id: uid(), title: String(f.title || '').trim().slice(0, 140) || 'Reminder',
      date: validDate(f.date) ? f.date : today(), time: normTime(f.time),
      remind: null, repeat: ['daily', 'weekdays', 'weekly'].includes(f.repeat) ? f.repeat : null,
      notes: String(f.notes || '').slice(0, 500), done: false, doneDates: [], skipDates: [], created: Date.now()
    };
    if (t.time) {
      const r = f.remind;
      t.remind = (r === undefined || r === null || r === '') ? Number(S.settings.defaultRemind) : (Number(r) < 0 ? null : Number(r));
      if (isNaN(t.remind)) t.remind = Number(S.settings.defaultRemind);
    }
    S.tasks.push(t);
    S.onboarded = true;
    return t;
  }
  function updateTask(t, f) {
    if (f.title !== undefined && String(f.title).trim()) t.title = String(f.title).trim().slice(0, 140);
    if (f.date !== undefined && validDate(f.date)) t.date = f.date;
    if (f.time !== undefined) t.time = normTime(f.time);
    if (f.repeat !== undefined) t.repeat = ['daily', 'weekdays', 'weekly'].includes(f.repeat) ? f.repeat : null;
    if (f.notes !== undefined) t.notes = String(f.notes || '').slice(0, 500);
    if (f.remind !== undefined) t.remind = (f.remind === null || f.remind === '' || Number(f.remind) < 0) ? null : Number(f.remind);
    if (!t.time) t.remind = null;
    else if (f.time !== undefined && f.remind === undefined && t.remind == null) t.remind = Number(S.settings.defaultRemind);
    t.doneDates = t.doneDates || []; t.skipDates = t.skipDates || [];
  }
  function setDone(t, day, done) {
    if (t.repeat) {
      const s = new Set(t.doneDates || []);
      done ? s.add(day) : s.delete(day);
      t.doneDates = [...s];
    } else t.done = !!done;
  }
  function moveTask(t, from, to) {
    if (!t.repeat) { t.date = to; t.done = false; return t; }
    t.skipDates = Array.from(new Set([...(t.skipDates || []), from]));
    return addTask({ title: t.title, date: to, time: t.time, remind: t.remind == null ? -1 : t.remind, notes: t.notes });
  }
  function deleteTask(t) {
    S.tasks = S.tasks.filter((x) => x !== t);
    trashPush({ kind: 'task', task: JSON.parse(JSON.stringify(t)) });
  }

  let undoSnap = null;
  function snapshot() { undoSnap = JSON.stringify({ tasks: S.tasks, trash: S.trash }); }
  function commit(msg, canUndo) {
    save(); renderAll();
    if (msg) toast(msg, canUndo);
  }

  // ---------- briefs ----------
  function partOfDay() { const h = new Date().getHours(); return h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening'; }
  const TONES = {
    friendly: { label: 'Friendly', say: 'warm, upbeat and encouraging, like a kind friend', close: '', evClose: '' },
    calm: { label: 'Calm', say: 'calm, gentle and reassuring, unhurried', close: 'Take it one step at a time.', evClose: 'Rest well tonight.' },
    energetic: { label: 'Energetic', say: 'energetic, positive and motivating, with a little excitement', close: "Let's make it a great day!", evClose: 'Great work today!' },
    direct: { label: 'Straight to the point', say: 'brief and direct, no small talk, only the facts', close: '', evClose: '' },
    professional: { label: 'Professional', say: 'polite and professional, like an executive assistant', close: 'Have a productive day.', evClose: 'Have a good evening.' }
  };
  const tone = () => TONES[S.settings.tone] ? S.settings.tone : 'friendly';
  /** The greeting the user chose, or the default "Good morning, Joy". */
  function greeting(k) {
    const name = S.settings.name || '';
    const custom = (k === 'evening' ? S.settings.greetEvening : S.settings.greetMorning) || '';
    if (custom.trim()) return custom.trim().replace(/\{name\}/gi, name).replace(/\s+,/g, ',').replace(/,\s*$/, '');
    if (tone() === 'direct') return 'Good ' + k + (name ? ', ' + name : '');
    if (tone() === 'professional') return 'Good ' + k + (name ? ', ' + name : '');
    return 'Good ' + k + (name ? ', ' + name : '');
  }
  function taskPhrase(t) { return t.title + (t.time ? ' at ' + fmt12(t.time) : ''); }
  // Short spoken names for reminders, so the brief is quick to listen to.
  // Claude writes them when a key is set; otherwise the title is trimmed here.
  const SHORT = {};
  const wantShort = new Set();
  const TAILWORD = /^(the|a|an|with|for|about|to|of|and|at|in|on|my|your|our|from|by)$/i;
  // Reminder names in the brief are never longer than 2 words.
  function twoWords(v) {
    const w = String(v || '').replace(/[()[\]{}"]/g, ' ').replace(/[.!?,;:]+$/, '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
    const out = w.slice(0, 2).join(' ');
    return out.charAt(0).toUpperCase() + out.slice(1);
  }
  function localShort(s) {
    const raw = String(s || '').replace(/\s+/g, ' ').trim();
    let x = raw.replace(/\([^)]*\)/g, ' ').replace(/^(please\s+)?(remind me (to|about)|reminder( to)?:?|remember to|don'?t forget( to)?|i (need|have) to|need to|have to|make sure( to| i)?)\s+/i, '');
    x = x.split(/\s+[-–—:|]\s+|[;,.]\s+/)[0] || x;
    let w = x.replace(/[()[\]{}]/g, ' ').replace(/\s+/g, ' ').trim().split(' ');
    // drop the detail after "about", "for", "at"... once the main idea is said
    if (w.length > 3) {
      const i = w.findIndex((v, j) => j >= 2 && /^(about|regarding|re|for|at|on|before|after|because|so)$/i.test(v));
      if (i > 0) w = w.slice(0, i);
    }
    // keep the meaningful words: "Post the LAN ads" -> "Post LAN"
    const kept = w.filter((v) => !TAILWORD.test(v));
    return twoWords((kept.length ? kept : w).join(' ') || raw);
  }
  function short(s) {
    const k = String(s || '').trim();
    if (k.split(/\s+/).length <= 2) return k;
    if (SHORT[k]) return SHORT[k];
    wantShort.add(k);
    return localShort(k);
  }
  /** Asks Claude for short spoken names, waiting at most a few seconds. */
  async function warmShort(titles) {
    const need = titles.filter((t) => !SHORT[t]).slice(0, 25);
    if (!need.length || !hasKey()) return;
    const ask = claude({
      model: MODEL, max_tokens: 400, temperature: 0,
      system: 'You shorten reminder titles for a voice assistant that reads a daily brief out loud.',
      messages: [{ role: 'user', content: 'For each reminder title below, write a label of 1 or 2 words, never more, starting with a capital letter (like "Express View", "LAN Ads", "Bikes Office", "Nancy Machakos"). Pick the 2 words that best say what it is. No brackets. Do not add times or dates. Reply with only a JSON array of strings, in the same order.\n\n' + JSON.stringify(need) }]
    }).then((r) => {
      try {
        const txt = ((r.json || {}).content || []).map((c) => c.text || '').join('');
        const arr = JSON.parse(txt.slice(txt.indexOf('['), txt.lastIndexOf(']') + 1));
        need.forEach((t, i) => { const v = twoWords(arr[i]); if (v) SHORT[t] = v; });
      } catch (e) { }
    }).catch(() => { });
    await Promise.race([ask, new Promise((r) => setTimeout(r, 3500))]);
  }
  // "9am site visit": the time always comes first so the day has context.
  const item = (t) => (t.time ? fmt12(t.time) + ' ' : '') + short(t.title);
  function itemList(list, max) {
    const a = list.slice(0, max || 5).map(item);
    if (list.length > a.length) a.push(`${list.length - a.length} more`);
    return listJoin(a);
  }
  const things = (n) => n === 1 ? 'one thing' : n + ' things';
  const isAre = (n) => n === 1 ? 'is' : 'are';
  // Spoken like a friend: "First up, 9am LAN Ads, then 10am Ride Bikes. In the afternoon, ..."
  function flow(tl, lead) {
    const a = tl.slice(0, 6);
    if (a.length === 1) return item(a[0]) + '.';
    const pm = (t) => !!t.time && t.time >= '12:00';
    let out = `${lead}, ${item(a[0])}`;
    for (let i = 1; i < a.length; i++) {
      const last = i === a.length - 1 && a.length > 2;
      if (pm(a[i]) && !pm(a[i - 1]) && a[0].time) out += `. In the afternoon, ${last ? 'you wrap up with ' : ''}${item(a[i])}`;
      else out += last ? `, and you wrap up with ${item(a[i])}` : `, then ${item(a[i])}`;
    }
    if (tl.length > a.length) out += `, plus ${tl.length - a.length} more`;
    return out + '.';
  }
  const doneList = (tl) => listJoin(tl.slice(0, 6).map(item).concat(tl.length > 6 ? [`${tl.length - 6} more`] : []));
  // Briefs are short and plain: no greetings, just what's on. Times are said without am or pm,
  // because the part of the day already says it: "3 in the morning: Jane at 8, Kim at 10 and Koi at 12."
  const sayTime = (t) => { const [h, m] = t.split(':').map(Number); return (h % 12 || 12) + (m ? ':' + pad(m) : ''); };
  const partOf = (t) => !t.time ? 'any' : t.time <= '12:00' ? 'morning' : t.time < '17:00' ? 'afternoon' : 'evening';
  const sayItem = (t) => short(t.title) + (t.time ? ' at ' + sayTime(t.time) : '');
  function grouped(tl, lead) {
    const out = [];
    [['morning', 'in the morning'], ['afternoon', 'in the afternoon'], ['evening', 'in the evening'], ['any', 'any time']].forEach(([k, words]) => {
      const g = tl.filter((t) => partOf(t) === k);
      if (!g.length) return;
      out.push(`${g.length} ${words}: ${listJoin(g.slice(0, 5).map(sayItem).concat(g.length > 5 ? [`${g.length - 5} more`] : []))}.`);
    });
    if (out.length && lead) out[0] = lead + ' ' + out[0];
    return out.join(' ');
  }
  const names = (tl, max) => listJoin(tl.slice(0, max || 4).map((t) => short(t.title)).concat(tl.length > (max || 4) ? [`${tl.length - (max || 4)} more`] : []));
  function buildBrief(kind, opt) {
    opt = opt || {};
    const B = S.settings.brief, d = today(), tmr = addDays(d, 1);
    const k = kind === 'manual' ? partOfDay() : kind;
    const label = k === 'morning' ? 'Morning check-in' : k === 'evening' ? 'Evening check-out' : 'Afternoon brief';
    const all = tasksOn(d), stars = all.filter((t) => t.star);
    const list = opt.rest ? all.filter((t) => !t.star) : all, left = list.filter((t) => !isDone(t, d)), done = list.filter((t) => isDone(t, d));
    const body = [], sections = [];
    let todaySec = false;
    const addSec = (title, tl, noTime, day) => sections.push({ title, items: tl.slice(0, 8).map((t) => ({ time: t.time && !noTime ? fmt12(t.time) : '', label: short(t.title), done: !!day && isDone(t, day), star: !!t.star })), more: Math.max(0, tl.length - 8) });
    const addLine = (text) => sections.push({ text });
    // Priorities: starred reminders come first, and the rest only if you want it
    if (!opt.rest && stars.length) {
      const sl = stars.filter((t) => !isDone(t, d)), sd = stars.filter((t) => isDone(t, d));
      const others = all.filter((t) => !t.star && !isDone(t, d)).length;
      const head = !sl.length ? (sd.length === 1 ? 'Your priority is done.' : 'Your priorities are done.')
        : (sl.length === 1 ? 'Priority: ' : sl.length + ' priorities: ') + listJoin(sl.map(sayItem)) + '.';
      if (k === 'evening') {
        const ts = tasksOn(tmr).filter((t) => t.star && !isDone(t, tmr));
        if (ts.length) body.push(`Tomorrow's ${ts.length === 1 ? 'priority' : 'priorities'}: ${listJoin(ts.map(sayItem))}.`);
      }
      addSec('Priorities', stars, false, d);
      const more = `${others} more ${k === 'evening' ? 'still open' : 'today'}`;
      if (others) addLine(more);
      return { head, screenHead: head, body, q: others ? more + '. Want them?' : '', sections, todaySec: true, lean: !!others, label };
    }
    let head;
    if (k === 'evening') {
      if (!list.length) head = 'Nothing was planned today.';
      else if (!left.length) head = done.length === 1 ? 'All done.' : `All ${done.length} done.`;
      else head = `${done.length ? done.length + ' done.' : 'Nothing done yet.'} Still open: ${listJoin(left.slice(0, 5).map(sayItem).concat(left.length > 5 ? [`${left.length - 5} more`] : []))}.`;
      if (done.length) { addSec('Today completed', done); todaySec = true; }
      if (left.length) { addSec('Still open', left); todaySec = true; }
    } else {
      if (!list.length) head = 'Nothing planned today.';
      else if (!left.length) head = 'All done for today.';
      else if (!B.today) head = `You've got ${left.length} today.`;
      else head = grouped(left, "You've got");
      if (B.today && left.length) { addSec(done.length ? 'Still to do today' : "Today's schedule", left); todaySec = true; }
      if (B.finished && done.length) { body.push(`Done: ${names(done, 5)}.`); addSec('Already done', done); todaySec = true; }
    }
    if (B.pending) {
      const od = overdueBefore(d);
      if (od.length) { addSec('From earlier', od, true); body.push(`Overdue: ${names(od)}.`); }
    }
    if (B.steps && k !== 'evening') {
      left.filter((t) => stepCount(t, d).total).slice(0, 3).forEach((t) => {
        const c = stepCount(t, d), n = c.total - c.done;
        if (!n) return;
        const line = `${short(t.title)}: ${n} ${n === 1 ? 'step' : 'steps'} left.`;
        body.push(line); addLine(line);
      });
    }
    if (B.tomorrow) {
      const tl = tasksOn(tmr).filter((t) => !isDone(t, tmr));
      if (tl.length) {
        body.push(k === 'evening' ? grouped(tl, 'Tomorrow,') : `Tomorrow: ${tl.length}, first ${sayItem(tl[0])}.`);
        addSec("Tomorrow's schedule", tl);
      } else if (k === 'evening') { body.push('Tomorrow is clear.'); addLine('Tomorrow is clear so far.'); }
    }
    if (B.week) {
      let best = null;
      for (let i = 1; i <= 7; i++) {
        const day = addDays(d, i), n = tasksOn(day).length;
        if (n && (!best || n > best.n)) best = { day, n };
      }
      if (best) {
        body.push(`Busiest day this week: ${DOW[parse(best.day).getDay()]}, ${best.n}.`);
        addLine(`This week, ${DOW[parse(best.day).getDay()]} is your busiest day with ${best.n} ${best.n === 1 ? 'task' : 'tasks'}.`);
      }
    }
    const q = hasKey() && k === 'evening' && left.length ? (left.length === 1 ? `Move ${short(left[0].title)} to tomorrow?` : 'Move any to tomorrow?') : '';
    if (opt.rest && !list.length) head = "That's all for today.";
    return { head, screenHead: head, body, q, sections, todaySec, label };
  }
  function dayBrief(day, opt) {
    opt = opt || {};
    const when = day === addDays(today(), 1) ? 'Tomorrow' : DOW[parse(day).getDay()];
    const all = tasksOn(day).filter((t) => !isDone(t, day)), stars = all.filter((t) => t.star);
    let head, q = '', list = all, title = when + "'s schedule";
    if (!opt.rest && stars.length && stars.length < all.length) {
      list = stars; title = 'Priorities';
      head = `${when}'s ${stars.length === 1 ? 'priority' : stars.length + ' priorities'}: ${listJoin(stars.map(sayItem))}.`;
      q = `${all.length - stars.length} more. Want them?`;
    } else {
      if (opt.rest) list = all.filter((t) => !t.star);
      head = !list.length ? `${when} is clear.` : grouped(list, `${when} you've got`);
    }
    const sections = list.length ? [{ title, items: list.slice(0, 8).map((t) => ({ time: t.time ? fmt12(t.time) : '', label: short(t.title) })), more: Math.max(0, list.length - 8) }] : [];
    return { head, screenHead: head, body: [], q, sections, todaySec: !!list.length, lean: !!q, label: 'Brief' };
  }
  // "brief me", "brief me about tomorrow", "run me through Friday": answered by the app itself
  function briefAsk(text) {
    const x = String(text || '').toLowerCase();
    if (!/\b(brief|briefing|rundown|run me through|run through)\b/.test(x)) return null;
    if (/\b(change|set|move|turn|switch|schedule|time|times|alarm|call me)\b|\bat \d/.test(x)) return null; // that's about the brief call times
    if (/\btomorrow\b/.test(x)) return { day: addDays(today(), 1) };
    const dn = DOW.findIndex((w) => new RegExp('\\b' + w.toLowerCase() + '\\b').test(x));
    if (dn >= 0) { let dd = addDays(today(), 1); while (parse(dd).getDay() !== dn) dd = addDays(dd, 1); return { day: dd }; }
    return { day: null };
  }
  /** Builds the brief that answers a "brief me" request, and what "the rest" would be. */
  async function askedBrief(ask) {
    wantShort.clear();
    const make = (o) => (ask.day ? dayBrief(ask.day, o) : buildBrief('manual', o));
    make();
    if (wantShort.size && hasKey()) await warmShort([...wantShort]);
    return { b: make(), rest: () => make({ rest: true }) };
  }
  const YES_RE = /^(yes|yeah|yep|yup|sure|ok|okay|go on|go ahead|please|tell me|the rest|sure thing)\b/i;
  const briefText = (b) => [b.head, ...b.body, b.q].filter(Boolean).join(' ');
  // On screen the brief is a list: "Today completed", "Tomorrow's schedule"... with "9am: Express View" rows.
  function briefHtml(b) {
    const secs = b.sections.map((s) => s.text ? `<p class="bl-t">${esc(s.text)}</p>`
      : `<div class="bl"><h4>${esc(s.title)}</h4><ul>${s.items.map((i) => `<li class="${i.done ? 'dn' : ''}${i.star ? ' st' : ''}">${i.time ? `<b>${esc(i.time)}:</b> ` : ''}${esc(i.label)}${i.done ? ' ✓' : ''}</li>`).join('')}${s.more ? `<li>and ${s.more} more</li>` : ''}</ul></div>`).join('');
    return (b.todaySec ? '' : `<p class="h">${esc(b.screenHead || b.head)}</p>`) + secs + (b.q ? `<p class="q">${esc(b.q)}</p>` : '');
  }
  /** Builds the brief, first asking Claude for short names when there are long titles. */
  async function freshBrief(kind, waiting) {
    wantShort.clear();
    const b = buildBrief(kind);
    if (!wantShort.size || !hasKey()) return b;
    if (waiting) waiting();
    await warmShort([...wantShort]);
    return buildBrief(kind);
  }

  // ---------- navigation ----------
  const BAR_LIGHT = { today: ['#e8eff8', true], calendar: ['#ffffff', true], settings: ['#f4f5f8', true], list: ['#e8eff8', true], history: ['#f4f5f8', true], plan: ['#f4f5f8', true], talk: ['#16181d', false], ring: ['#e8eff8', true], incoming: ['#16181d', false], call: ['#16181d', false] };
  const BAR_DARK = { today: ['#172131', false], calendar: ['#121318', false], settings: ['#121318', false], list: ['#172131', false], history: ['#121318', false], plan: ['#121318', false], talk: ['#16181d', false], ring: ['#172131', false], incoming: ['#16181d', false], call: ['#16181d', false] };
  let isDark = false;
  function applyTheme() {
    const t = S.settings.theme;
    let sys = false; try { sys = !!N.systemDark(); } catch (e) { }
    isDark = t === 'dark' || (t === 'system' && sys);
    document.documentElement.classList.toggle('dark', isDark);
    const bar = (isDark ? BAR_DARK : BAR_LIGHT)[cur] || BAR_LIGHT.today;
    try { N.setStatusBar(bar[0], bar[1]); } catch (e) { }
  }
  let cur = 'today';
  const stack = [];
  // On a computer screen, Today and Calendar sit side by side and Talk opens as a side panel.
  const desk = () => WEB && !!window.matchMedia && matchMedia('(min-width: 900px)').matches;
  const wide = desk; // alias
  let base = 'today';
  function show(name, push) {
    if (name !== 'plan') document.documentElement.classList.remove('vbprint');
    const prev = cur;
    if (push !== false && cur !== name && !['ring', 'incoming'].includes(cur)) stack.push(cur);
    cur = name;
    const OVER = ['talk', 'ring', 'incoming', 'call'];
    if (!OVER.includes(name) && name !== 'list') base = name;
    const W = desk();
    const visible = new Set([name]);
    // Desktop: overlays float on top of base; list is also an overlay on desktop
    if ((W && OVER.includes(name)) || name === 'list') visible.add(base);
    $$('.screen').forEach((s) => s.classList.toggle('on', visible.has(s.id.slice(2))));
    document.documentElement.classList.toggle('wide', W);
    document.documentElement.classList.remove('pair');
    if (W) {
      $('#nav').classList.remove('hide');
    } else {
      $('#nav').classList.toggle('hide', !['today', 'calendar', 'settings', 'plan'].includes(name === 'list' ? base : name));
    }
    const navOn = { history: 'settings', list: 'today', plan: 'vision' }[base] || base;
    if (name === 'calendar' && prev !== 'calendar') calOpen = MONTH_OPEN;
    if (name === 'calendar') { try { if (!localStorage.getItem('easyai-dbltip')) { localStorage.setItem('easyai-dbltip', '1'); setTimeout(() => toast('Tip: double-tap the calendar to switch to Vision'), 700); } } catch (e) { } }
    $$('#nav button[data-nav]').forEach((b) => { const want = name === 'calendar' && calVis ? 'vision' : W || name === 'list' || name === 'plan' ? navOn : name; b.classList.toggle('on', b.dataset.nav === want); });
    const bar = (isDark ? BAR_DARK : BAR_LIGHT)[name] || BAR_LIGHT.today;
    try { N.setStatusBar(bar[0], bar[1]); } catch (e) { }
    try { N.setScreen(name); } catch (e) { }
    paintToday();
    // Clean up desktop title input when leaving list
    if (name !== 'list') { const ti = $('#l-titleinput'); if (ti) { ti.blur(); ti.remove(); ['#l-timepill', '#l-ok'].forEach((q) => { const x = $(q); if (x) x.remove(); }); $('#l-title').classList.remove('hide'); $('#l-rename').classList.remove('hide'); } }
    if (name === 'settings') { if (prev !== 'settings' && prev !== 'history' && $('#set-q')) $('#set-q').value = ''; renderSettings(); }
    if (name === 'plan') renderPlan();
    if (visible.has('calendar')) renderCalendar();
    if (visible.has('today')) renderToday();
    if (name === 'list') renderList();
    if (name === 'history') renderHistory();
    if (locked) lockSeen();
  }
  function goBack() { show(stack.pop() || 'today', false); }
  function back() {
    if (lockUi) return lockBack();
    if ($('#goalpick').classList.contains('on')) { closeGoalPick(); return true; }
    if ($('#allsheet').classList.contains('on') && !$('#goalsheet').classList.contains('on')) { closeAllGoals(); return true; }
    if ($('#spansheet').classList.contains('on')) { closeSpan(); return true; }
    if ($('#goalsheet').classList.contains('on')) { const p = goalTrail.pop(); if (p && findGoal(p)) openGoal(p, true); else closeGoal(); return true; }
    if ($('#sheet').classList.contains('on')) { closeEditor(); return true; }
    if ($('#movesheet').classList.contains('on')) { closeMove(); return true; }
    if ($('#quick').classList.contains('on')) { closeQuick(); return true; }
    if ($('#rowmenu').classList.contains('on')) { closeRowMenu(); return true; }
    if ($('#mosheet').classList.contains('on')) { closeMonthSheet(); return true; }
    if ($('#wksheet').classList.contains('on')) { closeWeekSheet(); return true; }
    if ($('#askweek').classList.contains('on')) { closeAsk(); return true; }
    if ($('#vbmenu').classList.contains('on')) { closeVbMenu(); return true; }
    if ($('#vsheet').classList.contains('on')) { if (msForm || wkForm) { msForm = false; wkForm = null; renderVision(); } else closeVision(); return true; }
    if (cur === 'plan' && (msForm || wkForm)) { msForm = false; wkForm = null; renderPlan(); return true; }
    if (cur === 'call') { endCall(); return true; }
    if (cur === 'ring' || cur === 'incoming') return true;
    if (cur === 'talk') { leaveTalk(); return true; }
    if (cur === 'list' && $('#l-titleinput')) $('#l-titleinput').blur(); // saves the name, then Back closes the card in the same step
    if (cur === 'plan' && goalEdit) { goalEdit = null; renderPlan(); return true; }
    if (cur === 'plan') { planBack(); return true; }
    if (cur === 'calendar' && calYear) { calYear = false; renderCalendar(); return true; }
    if (cur !== 'today') { goBack(); return true; }
    return false;
  }

  // ---------- rows ----------
  const ICON_CHECK = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M5 12l5 5 9-10"/></svg>';
  const ICON_BELL = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 8a6 6 0 0112 0c0 7 3 9 3 9H3s3-2 3-9M10 21a2 2 0 004 0"/></svg>';
  const ICON_MOVE = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12h13M12 6l6 6-6 6"/></svg>';
  function repeatLabel(t) {
    const till = t.until ? ' until ' + shortDate(t.until) : '';
    if (t.repeat === 'daily') return 'Repeats daily' + till;
    if (t.repeat === 'weekdays') return 'Repeats weekdays' + till;
    if (t.repeat === 'weekly') return 'Repeats every ' + DOW[parse(t.date).getDay()].slice(0, 3) + till;
    return '';
  }
  const ICON_LIST = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11M4 6l1 1 2-2M4 12l1 1 2-2M4 18h.01"/></svg>';
  function ringSvg(done, total) {
    const c = 56.55, f = total ? Math.max(done ? 2 : 0, c * done / total) : 0;
    return `<svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" class="ringbg" stroke-width="3"/><circle cx="12" cy="12" r="9" fill="none" class="ringfg" stroke-width="3" stroke-linecap="round" stroke-dasharray="${f.toFixed(1)} ${c}" transform="rotate(-90 12 12)"/></svg>`;
  }
  const ICON_TRASH = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 002 2h6a2 2 0 002-2l1-12M9 7V4h6v3"/></svg>';
  const ICON_G = '<svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.7 13.3l7.9 6.2C12.5 13.6 17.8 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 7l7.2 5.6c4.2-3.9 7.1-9.7 7.1-17.1z"/><path fill="#FBBC05" d="M10.6 28.5c-.5-1.4-.8-2.9-.8-4.5s.3-3.1.8-4.5l-7.9-6.2C1 16.6 0 20.2 0 24s1 7.4 2.7 10.7l7.9-6.2z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.2-5.6c-2 1.4-4.7 2.3-8.7 2.3-6.2 0-11.5-4.1-13.4-9.8l-7.9 6.2C6.6 42.6 14.6 48 24 48z"/></svg>';
    document.querySelectorAll('[data-gicon]').forEach((x) => { x.outerHTML = ICON_G; });
  const ICON_SUN = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="4.5"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8"/></svg>';
  const ICON_STAR = '<svg class="star" width="15" height="15" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/></svg>';
  const ICON_LINK = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"/></svg>';
  // ---------- links: tappable, with a picture preview ----------
  const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"']*[^\s<>"'.,;:!?)\]]/gi;
  const fullUrl = (u) => (/^https?:/i.test(u) ? u : 'https://' + u);
  const linksIn = (x) => (String(x || '').match(URL_RE) || []).map(fullUrl);
  function linksOf(t) {
    const all = linksIn(t.title).concat(linksIn(t.notes), ...stepsOf(t).map((s) => linksIn(s.text)));
    return all.filter((u, i) => all.indexOf(u) === i);
  }
  function hostOf(u) { try { return new URL(fullUrl(u)).hostname.replace(/^www\./, ''); } catch (e) { return ''; } }
  const stripLinks = (x) => String(x || '').replace(URL_RE, ' ').replace(/\s{2,}/g, ' ').trim();
  /** Text with its links turned into tappable ones (the link shows as its site name). */
  function linkify(x) {
    const str = String(x || '');
    let out = '', last = 0;
    str.replace(URL_RE, (m, at) => {
      out += esc(str.slice(last, at)) + `<a class="lnk" href="${esc(fullUrl(m))}">${esc(hostOf(m) || m)}</a>`;
      last = at + m.length;
      return m;
    });
    return out + esc(str.slice(last));
  }
  function openLink(u) {
    try { if (N.openUrl) { N.openUrl(u); return; } } catch (e) { }
    window.open(u, '_blank', 'noopener');
  }
  // previews are kept on the phone so each link is only looked up once
  const PREV = (() => { try { return JSON.parse(localStorage.getItem('easyai-previews') || '{}'); } catch (e) { return {}; } })();
  const prevAsked = {};
  function previewOf(u) {
    if (PREV[u]) return PREV[u];
    if (!prevAsked[u]) { prevAsked[u] = 1; try { if (N.linkPreview) N.linkPreview(u); } catch (e) { } }
    return null;
  }
  function gotPreview(json) {
    let p = null; try { p = JSON.parse(json); } catch (e) { }
    if (!p || !p.url) return;
    PREV[p.url] = { title: (p.title || '').slice(0, 140), image: p.image || '', site: p.site || '' };
    const keys = Object.keys(PREV); if (keys.length > 300) keys.slice(0, keys.length - 300).forEach((k) => delete PREV[k]);
    try { localStorage.setItem('easyai-previews', JSON.stringify(PREV)); } catch (e) { }
    if (cur === 'list') renderLinks();
    if (quick) quickLinks();
  }
  /** The new-reminder card shows a preview for each link as soon as it is pasted or typed. */
  function quickLinks() {
    const box = $('#q-links');
    if (!box) return;
    const links = quick ? linksIn($('#q-what').value) : [];
    const html = links.filter((u, i) => links.indexOf(u) === i).slice(0, 3).map(cardHtml).join('');
    if (box.innerHTML !== html) box.innerHTML = html;
    box.classList.toggle('hide', !links.length);
  }
  let linkTimer = null;
  const linksSoon = (fn) => { clearTimeout(linkTimer); linkTimer = setTimeout(fn, 250); };
  function cardHtml(u) {
    const p = previewOf(u) || {};
    const img = /^https?:/i.test(p.image || '') ? `<img src="${esc(p.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ICON_LINK;
    return `<a class="lcard" href="${esc(u)}"><span class="lthumb">${img}</span><span class="ltx"><b>${esc(p.title || hostOf(u))}</b><small>${esc(p.site || hostOf(u))}</small></span></a>`;
  }
  function renderLinks() {
    const t = listOpen && findTask(listOpen.id), box = $('#l-links');
    if (!box) return;
    // while the name is being typed, the preview follows what is typed, before it is saved
    const ti = $('#l-titleinput');
    const links = t ? linksOf(ti ? Object.assign({}, t, { title: ti.value }) : t) : [];
    box.innerHTML = links.map(cardHtml).join('');
    box.classList.toggle('hide', !links.length);
  }
  document.addEventListener('error', (e) => { if (e.target.tagName === 'IMG' && e.target.closest('.lthumb')) e.target.replaceWith(document.createRange().createContextualFragment(ICON_LINK)); }, true);

  // starred reminders are the day's priorities: they go first
  const starFirst = (list) => list.filter((t) => t.star).concat(list.filter((t) => !t.star));
  function rowsHtml(list, day, nextId, stars) {
    return starFirst(list).map((t) => {
      const done = isDone(t, day);
      const meta = [], helps_ = forLineHtml(t, day);
      if (helps_) meta.push(`<span class="mi fg">${helps_}</span>`);
      const sc = stepCount(t, day);
      if (sc.total) meta.push(`<span class="mi">${ICON_LIST}${sc.done} of ${sc.total} done<span class="minibar"><i style="width:${Math.round(100 * sc.done / sc.total)}%"></i></span></span>`);
      const links = linksOf(t);
      if (links.length) meta.push(`<span class="mi">${ICON_LINK}${esc(hostOf(links[0]))}${links.length > 1 ? ' +' + (links.length - 1) : ''}</span>`);
      const notes = stripLinks(t.notes || '');
      if (notes) meta.push(`<span class="mi">${esc(notes.length > 40 ? notes.slice(0, 40) + '…' : notes)}</span>`);
      return `<div class="row${done ? ' done' : ''}${t.id === nextId ? ' next' : ''}${t.star ? ' starred' : ''}${mut(t.id)}">
        <button class="tm${t.time ? '' : ' any'}" data-time="${esc(t.id)}" data-day="${day}" aria-label="Change time for ${esc(t.title)}">${t.time ? esc(fmt12full(t.time)) : 'Any time'}</button>
        <button class="chk" data-done="${esc(t.id)}" data-day="${day}" aria-label="${done ? 'Mark not done' : 'Mark done'}: ${esc(t.title)}">${!done && sc.total ? `<span class="ringwrap">${ringSvg(sc.done, sc.total)}</span>` : `<span>${done ? ICON_CHECK : ''}</span>`}</button>
        <button class="tibtn" data-edit="${esc(t.id)}" data-day="${day}" aria-label="Open ${esc(t.title)}${sc.total ? ', ' + sc.done + ' of ' + sc.total + ' steps done' : ''}"><span class="ti">${t.star && !stars ? `<span class="stap" data-staropts="${esc(t.id)}" data-day="${day}" role="button" aria-label="Star options: which goal it's for">${ICON_STAR}</span>` : ''}${esc(stripLinks(t.title) || hostOf(links[0] || '') || t.title)}</span>${meta.length ? `<span class="meta">${meta.join('<span aria-hidden="true">·</span>')}</span>` : ''}</button>
        ${stars ? `<button class="sbt${t.star ? ' on' : ''}" data-starit="${esc(t.id)}" aria-pressed="${!!t.star}" aria-label="${t.star ? 'Not a priority' : 'Make a priority'}: ${esc(t.title)}">${ICON_STAR}</button>` : done ? '<span></span>' : `<button class="mv" data-move="${esc(t.id)}" data-day="${day}" aria-label="Move ${esc(t.title)} to the next day">${ICON_MOVE}</button>`}
      </div>`;
    }).join('');
  }

  // ---------- today ----------
  function nextTask(list, day) {
    const open = list.filter((t) => !isDone(t, day));
    const n = nowMins();
    return open.find((t) => t.time && minsOf(t.time) >= n - 5) || null;
  }
  let todayFirst = true;
  /** One quiet line on Today when this device isn't sharing its plan, so phone and computer never differ without saying so. */
  function syncLine() {
    const el = $('#t-sync'); if (!el) return;
    const i = syncInfo();
    const off = i.available && !i.signedIn, bad = i.available && i.signedIn && i.status === 'error';
    el.innerHTML = off || bad ? `<button type="button" class="syncline${bad ? ' bad' : ''}" data-syncfix="1"><i aria-hidden="true"></i><span>${bad ? 'Not syncing' : 'Not synced with your ' + (WEB ? 'phone' : 'computer')}</span><b>${bad ? 'Check' : 'Sign in'}</b></button>` : '';
  }
  function renderToday() {
    if (todayFirst) { todayFirst = false; setTimeout(clearFab, 400); }
    syncLine();
    const d = today(), now = new Date();
    const list = tasksOn(d), open = list.filter((t) => !isDone(t, d));
    const pd = partOfDay();
    $('#t-hello').textContent = pd === 'afternoon' ? greeting('morning').replace(/^Good morning/, 'Good afternoon') : greeting(pd);
    $('#t-date').innerHTML = esc(DOW[now.getDay()]) + ',<br>' + now.getDate() + ' ' + esc(MON[now.getMonth()]);
    $('#t-left').textContent = open.length;
    $('#t-of').textContent = list.length ? 'of ' + list.length + ' left' : 'tasks today';
    $('#t-brieflbl').textContent = partOfDay().replace(/^./, (c) => c.toUpperCase()) + ' brief';
    const nx = nextTask(list, d);
    let summary;
    if (!list.length) summary = 'Nothing planned yet. Tap the mic and tell me what you need to do.';
    else if (!open.length) summary = 'Everything for today is done. Nice work.';
    else {
      const first = nx || open[0];
      summary = `${open.length} left today. Next: ${first.title}${first.time ? ' at ' + fmt12(first.time) : ''}.`;
      const od = overdueBefore(d).length;
      if (od) summary += ` ${od} overdue from earlier.`;
    }
    $('#t-brief').textContent = summary;
    if (nx) {
      const diff = minsOf(nx.time) - nowMins();
      $('#t-next').textContent = diff <= 0 ? 'Next is now' : diff < 60 ? `Next in ${diff} min` : diff < 180 ? `Next in ${Math.round(diff / 60)} hr` : `Next at ${fmt12(nx.time)}`;
    } else $('#t-next').textContent = '';
    $('#t-list').innerHTML = list.length ? rowsHtml(list, d, nx && nx.id) :
      `<div class="empty"><b>${S.onboarded ? 'A clear day' : 'Welcome to Easy AI'}</b>Tap the mic and say something like “Remind me to call Mum at 4pm”, or add a reminder below.</div>`;
    renderSetupCard();
  }

  let perms = {};
  function readPerms() { try { perms = JSON.parse(N.permissions() || '{}'); } catch (e) { perms = {}; } return perms; }
  // ---------- updates: the phone app looks on the website for a newer version ----------
  const SITE = 'https://vivararealty.github.io/Easy-ai-web/';
  const GET_LINK = SITE + 'get/';
  let update = null, updChecked = 0;
  function appVersion() { try { return Number(N.appVersion ? N.appVersion() : 0) || 0; } catch (e) { return 0; } }
  const webVersion = () => { try { return Number(N.webVersion ? N.webVersion() : 0) || appVersion(); } catch (e) { return appVersion(); } };
  /** Looks on the website for a newer version. New screens need only a reload; a new app installs from inside. */
  function checkUpdate(force) {
    if (WEB || !appVersion() || (!force && Date.now() - updChecked < 600e3)) return;
    updChecked = Date.now(); updChecking = true; refreshUpdRow();
    fetch(SITE + 'version.json?t=' + Date.now(), { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((v) => {
      update = null;
      if (v) {
        const name = String(v.version || v.name || ''), app = appVersion(), minN = Number(v.minNative) || Number(v.code) || 0;
        if (Number(v.code) > app && minN > app) update = { kind: 'apk', code: Number(v.code), name, url: SITE + (v.apk || 'EasyAI.apk') };
        else if (v.webZip && N.webUpdate && Number(v.web || v.code) > webVersion()) update = { kind: 'web', code: Number(v.web || v.code), name, url: SITE + v.webZip + '?v=' + (v.web || v.code) };
      }
      updChecking = false;
      renderSetupCard(); refreshUpdRow();
      if (updAuto) { updAuto = false; if (update) startUpdate(); else toast('Synced. Easy AI is up to date'); }
    }).catch(() => { updChecked = 0; updChecking = false; refreshUpdRow(); if (updAuto) { updAuto = false; toast("Couldn't check for updates. Check the internet"); } });
  }
  let updChecking = false, updAuto = false;
  /** Sync also keeps the app up to date: one tap syncs and puts in any waiting update. */
  function updRow() {
    if (WEB || !appVersion()) return '';
    const st = updBusy ? 'Updating…' : updChecking ? 'Checking…' : update ? 'A new version is ready' : 'Up to date';
    return `<div class="sr" id="updrow"><div><div class="n">Easy AI 1.0.${webVersion()}</div><div class="d"><span class="status${update && !updBusy ? '' : ' ok'}">${st}</span></div></div><button class="btn ghost" id="sy-now">${update && !updBusy ? 'Update' : 'Sync now'}</button></div>`;
  }
  function refreshUpdRow() { const r = $('#updrow'); if (r) r.outerHTML = updRow(); }
  let updBusy = false;
  function startUpdate() {
    if (!update || updBusy) return;
    if (update.kind === 'web') { updBusy = true; renderSetupCard(); refreshUpdRow(); try { N.webUpdate(update.url, update.code); } catch (e) { updBusy = false; } return; }
    let r = ''; try { r = N.apkUpdate ? N.apkUpdate(update.url) : 'old'; } catch (e) { r = 'old'; }
    if (r === 'old') { openLink(update.url); toast('Downloading. When it finishes, open the file and tap Install'); return; }
    if (r === 'allow') { toast('Allow Easy AI to update itself, then come back and tap Update'); return; }
    updBusy = true; renderSetupCard(); refreshUpdRow();
  }
  function onUpdate(kind, ok) {
    updBusy = false; refreshUpdRow();
    if (!ok) toast("Couldn't update. Check the internet and try again");
    renderSetupCard();
  }
  function renderSetupCard() {
    readPerms();
    const missing = ['notifications', 'exactAlarm', 'fullScreen'].filter((k) => perms[k] === false);
    let later = 0; try { later = Number(localStorage.getItem('easyai-updlater')) || 0; } catch (e) { }
    const upd = update && Date.now() > later ? `<div class="setup upd"><div><b>${updBusy ? 'Updating…' : 'A new version is ready'}</b><span>${updBusy ? 'One moment' : update.kind === 'web' ? 'Tap Update. It takes a second' : 'Tap Update. Easy AI installs it'}</span></div><button class="go" id="t-update">Update</button><button class="updx" id="t-updlater" aria-label="Not now"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>` : '';
    $('#t-setup').innerHTML = upd + (missing.length ? `<div class="setup"><div><b>Let Easy AI ring you</b><span>${missing.length === 1 ? 'One setting needs' : missing.length + ' settings need'} turning on so alarms can ring.</span></div><button class="go" id="t-fix">Set up</button></div>` : '');
  }

  // ---------- calendar ----------
  let selDay = today(), viewMonth = new Date();
  viewMonth.setDate(1);
  let calYear = false;
  // Calendar and Vision are twins: the same month and day, with Vision adding the month's milestones and weekly goals
  const MONTH_OPEN = (() => { try { return localStorage.getItem('easyai-monthopen') === '1'; } catch (e) { return false; } })();
  let calVis = false, calEnter = false, calOpen = false; // calOpen: the month grid is shown (it starts folded: the day's list is the focus)
  let calFromYear = null; // a month opened from the year page shows a way back to that year
  function openMonthVision(mk) {
    const td = today();
    calFromYear = cur === 'plan' && plan.view === 'year' ? plan.at.slice(0, 4) : null;
    calVis = true; calEnter = true; calYear = false;
    viewMonth = new Date(Number(mk.slice(0, 4)), Number(mk.slice(5, 7)) - 1, 1);
    if (selDay.slice(0, 7) !== mk) selDay = mk === td.slice(0, 7) ? td : mk + '-01';
    goalFilter = goalEdit = null; goalMenu = null;
    show('calendar'); renderCalendar();
    const sc = $('#s-calendar .scroll'); if (sc) sc.scrollTop = 0;
  }
  function openCount(k) { return tasksOn(k).filter((t) => !isDone(t, k)).length; }
  /** A day with an open reminder that works toward a goal shows green. */
  const goalDay = (k) => tasksOn(k).some((t) => !isDone(t, k) && goalsOfTask(t, k).length > 0);
  function renderYear() {
    const y = viewMonth.getFullYear(), td = today(), now = new Date();
    $('#c-month').innerHTML = y + ' ' + '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
    $('#c-month').setAttribute('aria-label', 'Back to month view');
    $('#c-year').innerHTML = yearMiniHtml(y);
  }
  /** Twelve small months with their busy days. */
  function yearMiniHtml(y) {
    const td = today(), now = new Date();
    let h = '';
    for (let m = 0; m < 12; m++) {
      const first = new Date(y, m, 1), days = new Date(y, m + 1, 0).getDate(), mk = y + '-' + pad(m + 1);
      let cells = '', total = 0;
      for (let i = 0; i < first.getDay(); i++) cells += '<i class="x"></i>';
      for (let d = 1; d <= days; d++) {
        const k = y + '-' + pad(m + 1) + '-' + pad(d), n = openCount(k);
        total += n;
        cells += `<i class="${[n >= 3 ? 't3' : n === 2 ? 't2' : n === 1 ? 't1' : '', k === td ? 'td' : ''].filter(Boolean).join(' ')}"></i>`;
      }
      const isNow = y === now.getFullYear() && m === now.getMonth();
      h += `<button class="mini${isNow ? ' now' : ''}" data-month="${y}-${m}" aria-label="${MON[m]} ${y}, ${total} reminders"><b>${MON[m].slice(0, 3)}</b><div class="mg">${cells}</div><span>${total ? total + (total === 1 ? ' reminder' : ' reminders') : '—'}</span></button>`;
    }
    return h;
  }
  // Today feels different from other days: the whole page takes the header's soft blue,
  // on the Today tab and on the Calendar while today's date is the one selected.
  function paintToday() {
    const on = base === 'today' || (base === 'calendar' && !calYear && selDay === today());
    document.documentElement.classList.toggle('tinted', on);
    if (cur === 'calendar') {
      const bar = (isDark ? BAR_DARK : BAR_LIGHT)[on ? 'today' : 'calendar'];
      try { N.setStatusBar(bar[0], bar[1]); } catch (e) { }
    }
  }
  /** Vision's layer under the day: the year's visions (this month's in bold), then the month's milestones with their weekly goals. */
  function calGoals() {
    const box = $('#c-goals');
    if (!box) return;
    if (!calVis) { box.innerHTML = ''; $('#c-grid').classList.remove('fdays'); return; }
    const y = viewMonth.getFullYear(), mk = y + '-' + pad(viewMonth.getMonth() + 1);
    $('#c-grid').classList.toggle('fdays', !!focusIds);
    if ($('#p-goal')) $('#p-goal').innerHTML = ''; // one copy of the goal list at a time
    const tied = new Set();
    Object.entries(goalsMap()).filter(([k]) => /^[ms]/.test(k) && monthsOf(k).includes(mk)).forEach(([, l]) => l.forEach((g) => { if (!g.vb) (g.up || []).forEach((id) => tied.add(id)); }));
    const vis = visList('y:' + y).filter((v) => tied.has(v.g.id));
    box.innerHTML = (calFromYear ? `<button type="button" class="backyr" data-backyr="1"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>Back to ${calFromYear}</button>` : '') + `<div class="cvh${vis.length ? '' : ' none'}">${vis.length ? `<div class="cvv"><span class="cvs" aria-hidden="true">${ICON_SUN}</span><span class="cvt"><span class="cvk">${esc(MON[viewMonth.getMonth()])} works toward</span><span class="cvn">${vis.map((v) => { const t = esc(v.g.t); return tied.has(v.g.id) ? `<b>${t}</b>` : `<span>${t}</span>`; }).join('<i aria-hidden="true"> · </i>')}</span></span></div>` : '<span></span>'}</div>`
      + `<div id="p-goal">${goalEdit ? goalsHtml(null) : (() => {
        const ms = Object.entries(goalsMap()).filter(([k]) => /^[ms]/.test(k) && monthsOf(k).includes(mk)).flatMap(([k, l]) => l.filter((g) => !g.vb).map((g) => ({ key: k, g }))).sort((a, b) => (msNo(a) || 99) - (msNo(b) || 99));
        return `<div class="kchart kcal">${steps(ms, true)}</div>`;
      })()}</div>`;
    box.classList.toggle('fmode', !!focusIds);
    if (calEnter) { calEnter = false; box.classList.remove('enter'); void box.offsetWidth; box.classList.add('enter'); }
  }
  function renderCalendar() {
    paintToday();
    const nowD = new Date();
    const away = calYear || selDay !== today() || viewMonth.getFullYear() !== nowD.getFullYear() || viewMonth.getMonth() !== nowD.getMonth();
    $('#c-today').classList.toggle('hide', !away);
    $('#c-grid').classList.toggle('hide', calYear);
    $('#c-plan').classList.toggle('hide', calYear);
    $('#c-year').classList.toggle('hide', !calYear);
    if (calYear) { renderYear(); return; }
    const y = viewMonth.getFullYear(), m = viewMonth.getMonth(), td = today();
    if (calVis) { const mk = y + '-' + pad(m + 1); plan.view = 'month'; plan.at = selDay.slice(0, 7) === mk ? selDay : mk + '-01'; setFocus(); } else focusIds = null;
    $('#c-month').innerHTML = esc(MON[m]) + ' ' + y;
    $('#c-month').setAttribute('aria-label', 'Show the whole year');
    { const fold = !calOpen && !document.documentElement.classList.contains('wide'), sd0 = parse(selDay);
      $('#s-calendar').classList.toggle('folded', fold);
      if (fold) { $('#c-month').innerHTML = esc(DOW[sd0.getDay()].slice(0, 3)) + ', ' + sd0.getDate() + ' ' + esc(MON3(sd0.getMonth())); $('#c-month').setAttribute('aria-label', 'Show the whole year'); }
      const fb = $('#c-fold'); if (fb) fb.hidden = true; }
    const first = new Date(y, m, 1), start = new Date(first);
    start.setDate(1 - first.getDay());
    const last = new Date(y, m + 1, 0);
    const cells = Math.ceil((first.getDay() + last.getDate()) / 7) * 7;
    let g = ['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((c) => `<span class="dow">${c}</span>`).join('');
    for (let i = 0; i < cells; i++) {
      const dt = new Date(start); dt.setDate(start.getDate() + i);
      const k = ymd(dt);
      const n = openCount(k);
      const lit = calVis && focusIds && occList(k, k).some(({ t }) => focusIds.has(t.id));
      const cls = ['day', dt.getMonth() !== m ? 'out' : '', k === td ? 'today' : '', k === selDay ? 'sel' : '', calVis && n && goalDay(k) ? 'gday' : '', lit ? 'flit' : ''].filter(Boolean).join(' ');
      const mark = n >= 2 ? `<b class="cnt">${n}</b>` : n === 1 ? '<i></i>' : '';
      g += `<button class="${cls}" data-pick="${k}" aria-label="${dt.toDateString()}${n ? ', ' + n + (n === 1 ? ' reminder' : ' reminders') : ''}">${dt.getDate()}${mark}</button>`;
    }
    $('#c-grid').innerHTML = g;
    $('#s-calendar').classList.toggle('cvis', calVis);
    const sd = parse(selDay);
    $('#c-dayname').textContent = (selDay === td ? 'Today' : selDay === addDays(td, 1) ? 'Tomorrow' : DOW[sd.getDay()]) + "'s plan";
    $('#c-daydate').textContent = DOW[sd.getDay()].slice(0, 3) + ', ' + sd.getDate() + ' ' + MON3(sd.getMonth());
    const list = tasksOn(selDay);
    $('#c-list').innerHTML = list.length ? rowsHtml(list, selDay, null) : '<div class="empty">Nothing planned for this day.</div>';
    calGoals();
    $('#c-plan').classList.remove('pairtoday');
  }

  // ---------- your plan: the day, week, month and year ahead, each with its own goal ----------
  // A quiet extra: tapping "Today's plan" opens it. Goals live in settings so they follow you to the computer.
  let plan = { view: 'week', at: today() }, goalEdit = null;
  const MON3 = (m) => MON[m].slice(0, 3);
  const WEEKN = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth'];
  const ICON_FLAG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 21V4M5 4h11l-2 4 2 4H5"/></svg>';
  const weekStart = (k) => addDays(k, -parse(k).getDay());
  const monthEnd = (mk) => { const p = parse(mk + '-01'); return ymd(new Date(p.getFullYear(), p.getMonth() + 1, 0)); };
  const dayShort = (k) => { const p = parse(k); return DOW[p.getDay()].slice(0, 3) + ' ' + p.getDate(); };
  function goalsMap() {
    let G = S.settings.goals;
    if (!G || typeof G !== 'object' || Array.isArray(G)) G = S.settings.goals = {};
    Object.keys(G).forEach((k) => {
      const v = G[k];
      if (Array.isArray(v)) return;
      G[k] = v && v.t ? [{ id: 'g' + k.replace(/[^0-9a-z]/gi, ''), t: v.t, done: !!v.done, links: [] }] : [];
    });
    return G;
  }
  function planKey() {
    const a = plan.at;
    return plan.view === 'day' ? 'd:' + a : plan.view === 'week' ? 'w:' + weekStart(a) : plan.view === 'month' ? 'm:' + a.slice(0, 7) : 'y:' + a.slice(0, 4);
  }
  /** "6 – 12 December", or "27 Dec – 2 Jan" when a week crosses months. */
  function rangeText(a, b, short) {
    const pa = parse(a), pb = parse(b);
    if (a === b) return pa.getDate() + ' ' + (short ? MON3(pa.getMonth()) : MON[pa.getMonth()]);
    if (pa.getMonth() === pb.getMonth()) return pa.getDate() + ' – ' + pb.getDate() + ' ' + (short ? MON3(pa.getMonth()) : MON[pa.getMonth()]);
    return pa.getDate() + ' ' + MON3(pa.getMonth()) + ' – ' + pb.getDate() + ' ' + MON3(pb.getMonth());
  }
  /** Every reminder on every day from a to b: [{ k: day, t: task }]. */
  function occList(a, b) { const out = []; for (let k = a; k <= b; k = addDays(k, 1)) tasksOn(k).forEach((t) => out.push({ k, t })); return out; }
  /** How many different reminders are still to do from a to b (a repeat counts once). */
  function openDistinct(a, b) { const ids = new Set(); occList(a, b).forEach(({ k, t }) => { if (!isDone(t, k)) ids.add(t.id); }); return ids.size; }
  const nRem = (n, word) => n + (n === 1 ? ' reminder' : ' reminders') + (word ? ' ' + word : '');
  /** The one title on the page, with its date under it. */
  function planHead() {
    const td = today(), a = plan.at, p = parse(a), y = p.getFullYear();
    const yr = y !== new Date().getFullYear() ? ' ' + y : '';
    if (plan.view === 'day') {
      const who = a === td ? 'Today' : a === addDays(td, 1) ? 'Tomorrow' : a === addDays(td, -1) ? 'Yesterday' : DOW[p.getDay()];
      const full = p.getDate() + ' ' + MON[p.getMonth()] + yr;
      return { title: who + "'s priorities", sub: who === DOW[p.getDay()] ? full : DOW[p.getDay()] + ' ' + full };
    }
    if (plan.view === 'week') {
      const s = weekStart(a), ts = weekStart(td);
      const which = s === ts ? 'This week' : s === addDays(ts, 7) ? 'Next week' : s === addDays(ts, -7) ? 'Last week' : 'Week of ' + parse(s).getDate() + ' ' + MON3(parse(s).getMonth());
      return { title: which, sub: rangeText(s, addDays(s, 6)) + yr };
    }
    if (plan.view === 'all') return { title: 'All goals', sub: '' };
    if (plan.view === 'vision') return { title: 'Vision board', sub: String(y) };
    if (plan.view === 'month') return { title: MON[p.getMonth()], sub: String(y) };
    return { title: String(y), sub: '' };
  }
  function planDayHtml() {
    const k = plan.at, list = focusFirst(tasksOn(k)), nx = k === today() ? nextTask(list, k) : null;
    if (!list.length) return '<div class="empty">No reminders</div>';
    // what matters most, then the rest; the star at the end of a row moves it between the two
    const top = list.filter((t) => t.star), rest = list.filter((t) => !t.star), part = (l) => `<div class="box">${rowsHtml(l, k, nx && nx.id, true)}</div>`;
    return (top.length ? '<h2 class="bgh">Do first</h2>' + part(top) : k >= today() ? '<p class="pickp">What matters most? Tap its star.</p>' : '')
      + (rest.length ? (top.length ? '<h2 class="bgh">Then</h2>' : '') + part(rest) : '');
  }
  /** The week on one screen: each day with its tasks, no times. Busy weeks show fewer per day, then "+2 more". */
  function planWeekHtml() {
    const td = today(), s = weekStart(plan.at);
    let h = '';
    for (let i = 0; i < 7; i++) {
      const k = addDays(s, i), past = k < td, list = focusFirst(starFirst(tasksOn(k)));
      const name = k === td ? 'Today' : DOW[parse(k).getDay()].slice(0, 3);
      h += `<div class="wd${past ? ' past' : ''}${k === td ? ' now' : ''}"><button class="wn" data-pday="${k}" aria-label="Open ${esc(fullDay(k))}">${name}</button><div class="wt">${
        list.map((t) => {
          const d = isDone(t, k), sc = stepCount(t, k);
          return `<div class="wr${d ? ' done' : ''}${mut(t.id)}"><button class="chk" data-done="${esc(t.id)}" data-day="${k}" aria-label="${d ? 'Mark not done' : 'Mark done'}: ${esc(t.title)}">${!d && sc.total ? `<span class="ringwrap">${ringSvg(sc.done, sc.total)}</span>` : `<span>${d ? ICON_CHECK : ''}</span>`}</button>
            <button class="tibtn" data-edit="${esc(t.id)}" data-day="${k}" aria-label="Open ${esc(t.title)}"><span class="ti">${t.star ? ICON_STAR : ''}${esc(stripLinks(t.title) || t.title)}${goalFlag(t, k)}</span>${sc.total ? `<span class="meta"><span class="mi">${ICON_LIST}${sc.done} of ${sc.total} done<span class="minibar"><i style="width:${Math.round(100 * sc.done / sc.total)}%"></i></span></span></span>` : ''}</button></div>`;
        }).join('') || `<span class="wm">${past ? '–' : 'Free'}</span>`
      }</div></div>`;
    }
    return '<div class="box wk">' + h + '</div>';
  }
  const BULLET = '<i class="bul" aria-hidden="true"></i>';
  const doneText = (occ) => (occ.length ? `${occ.filter(({ k, t }) => isDone(t, k)).length} of ${occ.length} done` : 'Nothing planned');
  const nth = (k) => { const d = parse(k).getDate(); return d + (d > 10 && d < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][d % 10] || 'th'); };
  const weekDates = (a, b) => (a === b ? nth(a) : nth(a) + ' – ' + nth(b));
  /** This month opens at this week; scroll the list up for the weeks before it. */
  let monthShown = '', monthTop = 0;
  function fitMonth() {
    const box = $('#p-weeks'), now = box && box.querySelector('.mw.now');
    const id = plan.view === 'month' ? plan.at.slice(0, 7) : '';
    const fresh = id !== monthShown;
    monthShown = id;
    return; // the month is no longer a small box: it flows down the page with every week in full
    if (!now || !box.offsetHeight || now === box.firstElementChild) return;
    const sc = $('#s-plan .scroll'), from = now.offsetTop - box.offsetTop, all = box.scrollHeight;
    const room = Math.max(300, sc.clientHeight - (box.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop) - 20);
    const tall = Math.min(room, Math.max(260, all - from));
    box.style.height = tall + 'px';
    box.classList.add('roll');
    if (all - from < tall) box.insertAdjacentHTML('beforeend', `<div style="height:${tall - (all - from)}px"></div>`);
    box.scrollTop = fresh ? now.offsetTop - box.offsetTop : monthTop;
    monthTop = box.scrollTop;
    box.addEventListener('scroll', () => { monthTop = box.scrollTop; }, { passive: true });
  }
  /** The month as weeks with their dates. Tap a week to open it. */
  const monthOpen = { mk: '', weeks: new Set() };
  /** A week's dates, the way the Calendar shows them: tap one to open that day. */
  function weekDays(a, b) {
    const td = today();
    let h = '';
    for (let k = a; k <= b; k = addDays(k, 1)) {
      const n = openCount(k), d = parse(k);
      const mark = n >= 2 ? `<b class="cnt">${n}</b>` : n === 1 ? '<i></i>' : '';
      const lit = focusIds && occList(k, k).some(({ t }) => focusIds.has(t.id));
      h += `<button class="day${k === td ? ' today' : ''}${k < td ? ' gone' : ''}${n && goalDay(k) ? ' gday' : ''}${lit ? ' flit' : ''}" data-pday="${k}" style="grid-column:${d.getDay() + 1}" aria-label="${DOW[d.getDay()]} ${d.getDate()} ${MON[d.getMonth()]}${n ? ', ' + n + (n === 1 ? ' reminder' : ' reminders') : ''}">${d.getDate()}${mark}</button>`;
    }
    return `<div class="grid wdays">${h}</div>`;
  }
  function planMonthHtml() {
    const td = today(), mk = plan.at.slice(0, 7), first = mk + '-01', last = monthEnd(mk);
    const weeks = [];
    for (let s = weekStart(first); s <= last; s = addDays(s, 7)) weeks.push({ w: s, s: s < first ? first : s, e: addDays(s, 6) > last ? last : addDays(s, 6) });
    // each reminder once a week, ticked when every one of its days that week is done
    weeks.forEach((w) => {
      const seen = new Map();
      occList(w.s, w.e).forEach(({ k, t }) => { const d = isDone(t, k); if (seen.has(t)) { if (!d) seen.set(t, false); } else seen.set(t, d); });
      w.now = w.s <= td && td <= w.e; w.done = seen;
      const all = [...seen.keys()];
      w.list = focusFirst(w.now ? all.filter((t) => !seen.get(t)).concat(all.filter((t) => seen.get(t))) : all);
      w.keep = focusIds ? all.filter((t) => focusIds.has(t.id)).length : 0; // a tapped goal's reminders are never behind "+2 more"
    });
    // each week shows its priorities and goal reminders; "Show all" opens the rest of that week
    if (monthOpen.mk !== mk) { monthOpen.mk = mk; monthOpen.weeks.clear(); }
    const matters = (t, w) => t.star || (t.repeat ? occList(w.s, w.e).some((o) => o.t === t && goalsOfTask(t, o.k).length) : goalsOfTask(t, t.date).length > 0);
    // the weekday letters once, so each date sits under its day; the dates' own counts say how full each day is
    const dow = '<div class="grid wdow">' + ['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((c) => `<span class="dow">${c}</span>`).join('') + '</div>';
    return '<div class="box wk" id="p-weeks">' + dow + weeks.map((w, i) => {
      const now = w.now, past = w.e < td;
      const name = 'Week ' + (i + 1);
      const key = w.list.length > 3 ? w.list.filter((t) => matters(t, w)) : w.list, opened = monthOpen.weeks.has(w.w);
      const shown = opened ? w.list : key, more = w.list.length - key.length;
      const body = shown.map((t) => { const d = w.done.get(t); return `<span class="wi${d ? ' done' : ''}${mut(t.id)}">${d ? ICON_CHECK : BULLET}${t.star ? ICON_STAR : ''}<span>${esc(stripLinks(t.title) || t.title)}</span>${goalFlag(t, t.repeat ? (w.s < t.date ? t.date : w.s) : t.date)}</span>`; }).join('');
      const wg = (goalsMap()['w:' + w.w] || []).map((g) => { return g.t; }), wgLit = focusIds && (goalsMap()['w:' + w.w] || []).some((g) => g.id === goalFilter || (g.up || []).includes(goalFilter));
      const side = wg.length ? `<span class="mm wg${wgLit ? ' lit' : ''}">${esc(wg.join(' · '))}</span>` : w.list.length ? '' : `<span class="mm">${past ? 'Nothing planned' : 'Free'}</span>`;
      return `<div class="mw${past ? ' past' : ''}${now ? ' now' : ''}"><div class="mwb${wgLit ? ' wlit' : ''}" role="heading" aria-level="3" aria-label="${esc(name)}, ${esc(weekDates(w.s, w.e))}${wg.length ? ', goal ' + esc(wg.join(', ')) : ''}"><b>${name}${side}</b></div>${weekDays(w.s, w.e)}</div>`;
    }).join('') + '</div>';
  }
  // hold a month, tap more, then set one goal for all of them
  const monthSel = new Set();
  let monthHeld = false, monthTimer = null, spanKey = '', spanUp = new Set(), spanAsk = null;
  const selKey = () => { const m = [...monthSel].sort(); return m.length > 1 ? 's:' + m.join(',') : 'm:' + m[0]; };
  function paintMonths() {
    $$('#p-body [data-pmonth]').forEach((b) => { const on = monthSel.has(b.dataset.pmonth); b.classList.toggle('picked', on); if (monthSel.size) b.setAttribute('aria-pressed', on); else b.removeAttribute('aria-pressed'); });
    $('#selbar').classList.toggle('on', monthSel.size > 0);
    if (monthSel.size) $('#sel-t').textContent = goalKeyLabel(selKey());
  }
  function pickMonth(mk) {
    if (mk < today().slice(0, 7)) { toast('That month has passed'); return; }
    if (monthSel.has(mk)) monthSel.delete(mk); else monthSel.add(mk);
    paintMonths();
  }
  function clearMonths() { monthSel.clear(); paintMonths(); }
  document.addEventListener('pointerdown', (e) => {
    const b = e.target.closest('#s-plan [data-pmonth]');
    monthHeld = false;
    clearTimeout(monthTimer);
    if (!b) return;
    const x = e.clientX, y = e.clientY;
    monthTimer = setTimeout(() => {
      monthHeld = true; swipeState = null;
      try { navigator.vibrate && navigator.vibrate(30); } catch (er) { }
      if (!monthSel.has(b.dataset.pmonth)) pickMonth(b.dataset.pmonth);
    }, 480);
    const stop = (ev) => { if (ev.type === 'pointermove' && Math.hypot(ev.clientX - x, ev.clientY - y) < 10) return; clearTimeout(monthTimer); ['pointermove', 'pointerup', 'pointercancel'].forEach((n) => document.removeEventListener(n, stop)); };
    ['pointermove', 'pointerup', 'pointercancel'].forEach((n) => document.addEventListener(n, stop));
  });
  function openSpan() {
    if (!monthSel.size) return;
    spanKey = selKey(); spanUp = new Set(); spanAsk = null;
    $('#sp-in').value = '';
    renderSpan();
    $('#spansheet').classList.add('on');
    
  }
  function closeSpan() { $('#spansheet').classList.remove('on'); $('#sp-in').blur(); spanAsk = null; }
  function renderSpan() {
    const ask = spanAsk && findGoal(spanAsk), ups = ask ? [] : biggerGoals(spanKey);
    $('#sp-title').textContent = ask ? `Add “${ask.g.t}” to your vision board?` : 'Your goal for ' + goalKeyLabel(spanKey);
    $('#sp-in').classList.toggle('hide', !!ask);
    $('#sp-ups').innerHTML = ask ? '<p class="lhint">It gets its own photo and progress bar. You can change this later in the goal.</p>' : ups.length ? `<small class="upl">For which vision?</small>${upRows(ups, (id) => spanUp.has(id), 'data-spanup')}` : '';
    $('#sp-no').textContent = ask ? 'Not now' : 'Cancel';
    $('#sp-yes').textContent = ask ? 'Yes, add it' : 'Save';
  }
  function spanYes() {
    if (spanAsk) {
      const id = spanAsk, y = (findGoal(id) || { key: 's:' + today() }).key.slice(2, 6);
      setVision(id, true);
      closeSpan();
      toast('Added to your vision board', false, { label: 'See it', fn: () => { if (cur !== 'plan') return; planStep(); plan.view = 'vision'; plan.at = y === today().slice(0, 4) ? today() : y + '-01-01'; vbZ = 1; renderPlan(); scrollPlanTop(); } });
      return;
    }
    const v = $('#sp-in').value.replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!v) { return; }
    const id = 'g' + uid().slice(1), key = spanKey;
    editGoals((G) => { G[key] = (G[key] || []).concat([{ id, t: v, done: false, links: [], up: [...spanUp] }]); });
    clearMonths();
    closeSpan();
    askWeekly(id); // like any milestone: offer its weekly goals
  }
  function setVision(id, on) { const f = findGoal(id); if (f) editGoals((G) => { const g = G[f.key].find((x) => x.id === id); g.vb = on; }); }

  function planYearHtml() {
    const td = today(), y = Number(plan.at.slice(0, 4)), nowM = td.slice(0, 7);
    let tiles = '';
    for (let m = 0; m < 12; m++) {
      const mk = y + '-' + pad(m + 1), first = mk + '-01', last = monthEnd(mk);
      const past = last < td;
      const bigF = goalFilter && findGoal(goalFilter), msHere = !bigF ? null : /^[ys]/.test(bigF.key) && (bigF.key[0] === 'y' || bigF.g.vb) ? smallerGoals(bigF.key, bigF.g.id).filter((x) => isMilestone(x) && monthsOf(x.key).includes(mk)) : /^[ms]/.test(bigF.key) ? (monthsOf(bigF.key).includes(mk) ? [bigF] : []) : null;
      // every month shows the milestones set for it, not only its reminders
      const msAll = Object.entries(goalsMap()).filter(([k]) => /^[ms]/.test(k)).flatMap(([k, l]) => l.filter((g) => !g.vb).map((g) => ({ key: k, g }))).filter((x) => monthsOf(x.key).includes(mk));
      const hits = msHere ? msHere.length > 0 : focusIds && occList(first, last).some(({ t }) => focusIds.has(t.id));
      const open = past ? [] : occList(first < td ? td : first, last).filter(({ k, t }) => !isDone(t, k));
      const ids = new Set(open.map((o) => o.t.id)), n = ids.size;
      const sub = past ? doneText(occList(first, last)).replace('Nothing planned', 'Nothing') : n ? nRem(n) : msAll.length ? '' : 'Nothing yet';
      const firstOne = n ? (open.find((o) => !o.t.repeat) || open[0]).t : null;
      const cls = ['ytile', past ? 'past' : '', focusIds && !hits ? 'mut' : '', past || (!n && !msAll.length) ? 'none' : '', monthSel.has(mk) ? 'picked' : '', mk === nowM ? 'now' : ''].filter(Boolean).join(' ');
      // a tapped vision only lights its months and dims the rest: every tile keeps exactly its size, words and place
      let fx = '', fattr = `data-pmonth="${mk}"`, fring = '';
      if (msHere) {
        const x = msHere[0], c = x && goalCount(x.key, x.g), done = x && goalIsDone(x.key, x.g);
        fx = x ? ' fhas' + (done ? ' done' : '') : ' fmut';
        fattr = `data-ymile="${esc(bigF.g.id)}|${mk}|${x ? esc(x.g.id) : ''}"`;
        fring = !x ? '' : done ? `<i class="vok fring">${ICON_CHECK}</i>` : `<span class="ringwrap fring">${ringSvg(c.done, c.total)}</span>`;
      }
      tiles += `<button class="${cls}${fx}" ${fattr} aria-label="${MON[m]} ${y}: ${[msAll.length ? msAll.map((x) => x.g.t).join(', ') : '', sub].filter(Boolean).join(', ')}"><b>${MON3(m)}</b>${fring}${msAll.length ? `<span class="yml">${msAll.map((x) => `<span class="${msCls(x).trim()}${msHere && !msHere.some((z) => z.g.id === x.g.id) ? ' fo' : ''}">${msNum(x) + esc(x.g.t)}</span>`).join('')}</span>` : ''}</button>`; // one goal per line
    }
    const ny = new Date().getFullYear(), to = y === ny ? ny + 1 : ny;
    void to; // other years: tap the year at the top
    return `<p class="ysec">Months <span>· to reach your visions</span></p><div class="ygrid">${tiles}</div><p class="ylg"><i aria-hidden="true"></i>Red: this month has no week planned yet</p>`;
  }
  // with several goals, tapping one keeps its reminders bright and mutes the rest; tapping it again shows all
  let goalFilter = null, focusIds = null, focusRows = [], goalMenu = null;
  const ICON_DOTS = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/></svg>';
  function goalReach(key, g, seen) {
    (g.links || []).forEach((id) => seen.add(id));
    smallerGoals(key, g.id).forEach((x) => goalReach(x.key, x.g, seen));
    return seen;
  }
  function setFocus() {
    if (plan.view === 'all' || plan.view === 'vision') { goalFilter = focusIds = null; return; }
    // a page's own goals, or (in a month) one of its milestones' weekly goals
    const f = pageGoals().find((x) => x.g.id === goalFilter) || (plan.view === 'month' && goalFilter && (() => { const w = findGoal(goalFilter); return w && w.key[0] === 'w' && (w.g.up || []).some((u) => pageGoals().some((x) => x.g.id === u)) ? w : null; })()) || null;
    const g2 = !f && plan.view === 'year' && goalFilter ? (() => { const w = findGoal(goalFilter); return w && [...goalsAbove(w.g).values()].some((p) => pageGoals().some((x) => x.g.id === p.g.id)) ? w : null; })() : null;
    if (g2) { focusRows = goalAllItems(g2.key, g2.g); focusIds = goalReach(g2.key, g2.g, new Set()); return; }
    if (!f) goalFilter = null;
    focusRows = f ? goalAllItems(f.key, f.g) : [];
    focusIds = f ? goalReach(f.key, f.g, new Set()) : null;
  }
  const mut = (id) => (focusIds && !focusIds.has(id) ? ' mut' : '');
  const focusFirst = (list) => list; // a tapped goal never reorders anything: its reminders stay bright where they are and the rest fades
  /** A tapped goal's reminders, all together in date order. */
  function focusHtml() {
    if (!focusRows.length) return '<div class="box fbox fnone">No reminders yet</div>';
    const td = today(), wk = plan.view === 'day' || plan.view === 'week', ws = weekStart(plan.at);
    const label = (k) => { const p = parse(k); return k === td ? 'Today' : wk && weekStart(k) === ws ? DOW[p.getDay()].slice(0, 3) : p.getDate() + ' ' + MON3(p.getMonth()); };
    const list = (rows, label) => rows.map(({ t, k, rep, n, d }, at) => {
      const was = at && !rows[at - 1].rep ? label(rows[at - 1].k) : '';
      const side = rep ? 'Repeats' : plan.view === 'day' && k === plan.at ? (t.time ? fmt12full(t.time) : 'Any time') : label(k) === was ? '' : label(k); // each date once
      const done = rep ? d === n : isDone(t, k), sc = rep ? { total: 0 } : stepCount(t, k), id = esc(t.id), name = esc(stripLinks(t.title) || t.title);
      const box = !done && rep ? `<span class="ringwrap">${ringSvg(d, n)}</span>` : !done && sc.total ? `<span class="ringwrap">${ringSvg(sc.done, sc.total)}</span>` : `<span>${done ? ICON_CHECK : ''}</span>`;
      const tick = rep ? `data-edit="${id}" data-day="${k}" aria-label="Open ${name}"` : `data-done="${id}" data-day="${k}" aria-label="${done ? 'Mark not done' : 'Mark done'}: ${name}"`;
      const meta = rep ? `${d} of ${n} done` : sc.total ? `${ICON_LIST}${sc.done} of ${sc.total} done<span class="minibar"><i style="width:${Math.round(100 * sc.done / sc.total)}%"></i></span>` : '';
      return `<div class="fr wr${done ? ' done' : ''}${k === td && !rep ? ' now' : ''}"><span class="fl">${esc(side)}</span><button class="chk" ${tick}>${box}</button><button class="tibtn" data-edit="${id}" data-day="${k}" aria-label="Open ${name}"><span class="ti">${t.star ? ICON_STAR : ''}${name}</span>${meta ? `<span class="meta"><span class="mi">${meta}</span></span>` : ''}</button></div>`;
    }).join('');
    if (plan.view !== 'month') return '<div class="box wk fbox">' + list(focusRows, label) + '</div>';
    // Month keeps its weeks: the goal's reminders sit under the week they fall in
    const f = pageGoals().find((x) => x.g.id === goalFilter), mine = new Set(), walk = (key, g) => { if (mine.has(g.id)) return; mine.add(g.id); smallerGoals(key, g.id).forEach((x) => walk(x.key, x.g)); };
    walk(f.key, f.g);
    const day = (k) => (k === td ? 'Today' : DOW[parse(k).getDay()].slice(0, 3)), mk = plan.at.slice(0, 7), used = new Set();
    let h = '';
    monthWeeks(mk).forEach((w) => {
      const rows = [];
      focusRows.forEach((r) => {
        if (!r.rep) { if (r.k >= w.s && r.k <= w.e) { rows.push(r); used.add(r); } return; }
        used.add(r);
        let n = 0, d = 0, first = '';
        for (let k = w.s; k <= w.e; k = addDays(k, 1)) if (occurs(r.t, k) && goalsOfTask(r.t, k).some((x) => mine.has(x.g.id))) { n++; first = first || k; if (isDone(r.t, k)) d++; }
        if (n) rows.push({ t: r.t, k: first, rep: true, n, d });
      });
      if (rows.length) h += `<div class="fw${w.e < td ? ' past' : ''}${w.now ? ' now' : ''}"><b class="fwh">${w.name}<small>${esc(weekDates(w.s, w.e))}</small></b>${list(rows, day)}</div>`;
    });
    const other = focusRows.filter((r) => !used.has(r)); // linked to the goal but dated in another month
    if (other.length) h += `<div class="fw"><b class="fwh">Other months</b>${list(other, label)}</div>`;
    return '<div class="box wk fbox fmonth">' + h + '</div>';
  }
  /** The month's weeks, cut to the month, with the names Month uses. */
  function monthWeeks(mk) {
    const td = today(), first = mk + '-01', last = monthEnd(mk), weeks = [];
    for (let s = weekStart(first); s <= last; s = addDays(s, 7)) weeks.push({ w: s, s: s < first ? first : s, e: addDays(s, 6) > last ? last : addDays(s, 6) });
    weeks.forEach((w, i) => { w.now = w.s <= td && td <= w.e; w.name = 'Week ' + (i + 1); });
    return weeks;
  }
  // all goals at a glance: the big ones with the smaller ones that feed them underneath
  const TYPES = [['w', 'Week'], ['m', 'Month'], ['y', 'Year']];
  const ICON_CHAIN = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 14a4.5 4.5 0 006.4 0l3-3a4.5 4.5 0 00-6.4-6.4l-1 1M14 10a4.5 4.5 0 00-6.4 0l-3 3a4.5 4.5 0 006.4 6.4l1-1"/></svg>';
  const ICON_ADD = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
  let goalParent = null; // the goal whose + was tapped
  /** The periods a new goal can be for: this one and the next, or the first inside the bigger goal's own period. */
  function periodKeys(type, parent) {
    const td = today(), p = parse(td), ny = new Date(p.getFullYear(), p.getMonth() + 1, 1);
    const at = (k) => (type === 'd' ? 'd:' + k : type === 'w' ? 'w:' + weekStart(k) : type === 'm' ? 'm:' + k.slice(0, 7) : 'y:' + k.slice(0, 4));
    let out = [at(td), type === 'd' ? at(addDays(td, 1)) : type === 'w' ? at(addDays(td, 7)) : type === 'm' ? at(ymd(ny)) : 'y:' + (p.getFullYear() + 1)];
    if (parent) {
      out = out.filter((k) => overlaps(k, parent.key));
      if (!out.length) out = [at(goalPeriod(parent.key)[0])];
    }
    return out;
  }
  function startAllGoal(id) {
    goalParent = id ? findGoal(id) : null;
    goalUp = new Set(id ? [id] : []);
    const type = goalParent ? TYPES.map(([x]) => x).filter((x) => goalRank(x) < goalRank(goalParent.key)).pop() : 'w';
    goalEdit = periodKeys(type, goalParent)[0] + '|new';
    if ($('#p-goalin')) $('#p-goalin').value = '';
    renderPlan(); scrollPlanTop();
    
  }
  function setGoalPeriod(key) {
    goalEdit = key + '|new';
    const can = new Set(biggerGoals(key).map((x) => x.g.id));
    goalUp = new Set([...goalUp].filter((id) => can.has(id)));
    if (goalParent && can.has(goalParent.g.id)) goalUp.add(goalParent.g.id);
    renderPlan();
  }
  function allFormHtml() {
    if (!goalEdit) return '<div class="glist"><button class="gset" id="p-goaladd">+ Add a goal</button></div>';
    const key = goalEdit.split('|')[0], ups = biggerGoals(key), types = TYPES.filter(([t]) => !goalParent || goalRank(t) < goalRank(goalParent.key));
    const chip = (attr, val, on, label) => `<button type="button" class="gch${on ? ' on' : ''}" ${attr}="${val}" aria-pressed="${on}">${esc(label)}</button>`;
    return `<div class="glist"><div class="gedit"><input id="p-goalin" aria-label="Your goal" maxlength="120" placeholder="What do you want to achieve?" enterkeyhint="done" autocomplete="off">
      <div class="gchs">${types.map(([t, l]) => chip('data-galltype', t, key[0] === t, l)).join('')}</div>
      <div class="gchs two">${periodKeys(key[0], goalParent).map((k) => chip('data-gallkey', k, k === key, goalKeyLabel(k))).join('')}</div>
      ${ups.length ? `<div class="ups"><small class="upl">Helps achieve</small>${upRows(ups, (id) => goalUp.has(id), 'data-gnewup')}</div>` : ''}
      <div class="gacts"><button id="p-goalcancel">Cancel</button><button class="gsave" id="p-goalsave">Save goal</button></div></div></div>`;
  }
  /** Every goal on one page: this week's, this month's, this year's. Each says which bigger goal it is for. */
  function allGoalsHtml() {
    const td = today(), every = [];
    Object.entries(goalsMap()).forEach(([key, list]) => { if (key[0] !== 'd') list.forEach((g) => every.push({ key, g })); });
    if (!every.length) return '<div class="empty">Your goals for the week, month and year will show here.</div>';
    const soon = (x) => goalPeriod(x.key)[0] > td, over = (x) => goalPeriod(x.key)[1] < td;
    const row = (x, i, when) => {
      const c = goalCount(x.key, x.g), done = goalIsDone(x.key, x.g), id = esc(x.g.id), name = esc(x.g.t), up = topNames([x.g]);
      const right = byGoals(x.key) && !c.total && !done ? (over(x) ? '<span></span>' : `<button class="agi" data-gaddto="${id}" aria-label="${x.key[0] === 'y' || x.g.vb ? 'Add a month for' : 'Add a week for'} ${name}">${ICON_ADD}</button>`)
        : c.total && !done ? `<button class="chk" data-goal="${id}" aria-label="Open goal: ${name}"><span class="ringwrap">${ringSvg(c.done, c.total)}</span></button>`
        : `<button class="chk" ${c.total ? `data-goal="${id}" aria-label="Open goal: ${name}"` : `data-goaldone="${id}" role="checkbox" aria-checked="${done}" aria-label="${KindOf(x.key, x.g)} reached: ${name}"`}><span>${done ? ICON_CHECK : ''}</span></button>`;
      const meta = [when || x.key[0] === 's' ? esc(goalKeyLabel(x.key)) : '', up ? 'For ' + esc(up) : '', c.total ? countText(x.key, c) : byGoals(x.key) && !done && !over(x) ? needs(x.key, x.g) : ''].filter(Boolean).join(' · ');
      return `<div class="gl${done ? ' done' : ''}"><button class="tibtn" data-goal="${id}" aria-label="Open ${KIND[x.key[0]].toLowerCase()}: ${name}"><i class="gno">${i + 1}</i><span><span class="ti">${name}</span>${meta ? `<span class="meta">${meta}</span>` : ''}</span></button>${right}</div>`;
    };
    const part = (title, list, when) => (list.length ? `<h2 class="bgh">${title}</h2><div class="box glb${title === 'Past' ? ' old' : ''}">${list.map((x, i) => row(x, i, when)).join('')}</div>` : '');
    const now = every.filter((x) => !soon(x) && !over(x)), of = (re) => now.filter((x) => re.test(x.key)).sort(bigFirst);
    return part('This week', of(/^w/)) + part('This month', of(/^m/)) + part('This year', of(/^[ys]/))
      + part('Coming up', every.filter(soon).sort((a, b) => goalPeriod(a.key)[0].localeCompare(goalPeriod(b.key)[0]) || goalRank(a.key) - goalRank(b.key)), true)
      + part('Past', every.filter(over).sort((a, b) => goalPeriod(b.key)[1].localeCompare(goalPeriod(a.key)[1])), true);
  }
  // ---------- vision board: a hidden view, one more swipe left from All goals ----------
  // The year's goals as a photo collage, each with its title and a bar showing how far along it is.
  // The screen shows the A4 page itself (pinch or + and − to zoom), and the same page prints or saves as a PDF.
  const PLAN_VIEWS = ['day', 'week', 'month', 'year', 'all', 'vision'];
  // goal mode is the year and its vision board: swipe between them; months, weeks and days are opened by tapping
  const SWIPE_VIEWS = ['year', 'vision'];
  const swipeTo = (go) => (SWIPE_VIEWS.includes(plan.view) ? SWIPE_VIEWS[SWIPE_VIEWS.indexOf(plan.view) + go] : null);
  const ICON_PRINT = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 9V3h10v6M7 18H4v-7a2 2 0 012-2h12a2 2 0 012 2v7h-3"/><path d="M7 14h10v7H7z"/></svg>';
  const ICON_PHOTO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4.5" width="18" height="15" rx="3"/><circle cx="9" cy="10" r="1.8"/><path d="M21 15.5l-4.6-4.6L8 19.5"/></svg>';
  /** How far along a goal is: each linked reminder counts as done or not, and each smaller goal that feeds it counts by its own progress. */
  function pctOf(key, g, depth) {
    if (goalIsDone(key, g)) return 100;
    const it = byGoals(key) ? [] : goalItems(key, g), kids = (depth || 0) < 4 ? smallerGoals(key, g.id) : [];
    const n = it.length + kids.length;
    if (!n) return 0;
    const sum = it.filter((x) => isDone(x.t, x.k)).length + kids.reduce((s2, x) => s2 + pctOf(x.key, x.g, (depth || 0) + 1) / 100, 0);
    return Math.min(99, Math.round(100 * sum / n));
  }
  function visionData() {
    const y = Number(plan.at.slice(0, 4)), key = 'y:' + y;
    const tops = (goalsMap()[key] || []).map((g) => ({ key, g })).concat(spanGoals(String(y)).filter((x) => x.g.vb)).map((x) => Object.assign(x, { pct: pctOf(x.key, x.g), done: goalIsDone(x.key, x.g) }));
    const overall = tops.length ? Math.round(tops.reduce((s, x) => s + x.pct, 0) / tops.length) : 0;
    // which photo spot each vision sits in: as you arranged them, new ones in the first free spot
    const spots = tops.length <= 4 ? 4 : tops.length <= 7 ? 7 : 7 + Math.ceil((tops.length - 7) / 5) * 5;
    const saved = (((S.settings.vision || {})[y] || {}).order) || [], slots = new Array(spots).fill(null), placed = new Set();
    if (Array.isArray(saved)) saved.forEach((id, i) => { const x = id && i < spots && !placed.has(id) && tops.find((t) => t.g.id === id); if (x) { slots[i] = x; placed.add(id); } });
    tops.forEach((x) => { if (placed.has(x.g.id)) return; const i = slots.indexOf(null); if (i >= 0) { slots[i] = x; placed.add(x.g.id); } });
    return { y, tops, slots, overall, reached: tops.filter((x) => x.done).length };
  }

  // the board's photos stay on this device, by goal id
  const vbImg = {};
  let vbDb = null;
  function vbOpen() {
    if (!vbDb) vbDb = new Promise((res, rej) => {
      try { const r = indexedDB.open('easyai-vision', 1); r.onupgradeneeded = () => r.result.createObjectStore('img'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); } catch (e) { rej(e); }
    });
    return vbDb;
  }
  function vbSave(id, data) {
    return vbOpen().then((db) => new Promise((res, rej) => {
      const tx = db.transaction('img', 'readwrite');
      if (data) tx.objectStore('img').put(data, id); else tx.objectStore('img').delete(id);
      tx.oncomplete = res; tx.onerror = () => rej(tx.error);
    }));
  }
  vbOpen().then((db) => new Promise((res) => {
    const req = db.transaction('img', 'readonly').objectStore('img').openCursor();
    req.onsuccess = () => { const c = req.result; if (c) { vbImg[c.key] = c.value; c.continue(); } else res(); };
    req.onerror = () => res();
  })).then(() => { if (cur === 'plan' && plan.view === 'vision') renderPlan(); }).catch(() => { });
  /** A chosen photo, made small enough to keep (about 1400 px on the long side). */
  function vbShrink(file) {
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(file), im = new Image();
      im.onload = () => {
        const k = Math.min(1, 1400 / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(im.naturalWidth * k)); c.height = Math.max(1, Math.round(im.naturalHeight * k));
        c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        res(c.toDataURL('image/jpeg', 0.84));
      };
      im.onerror = () => { URL.revokeObjectURL(url); rej(new Error('not a photo')); };
      im.src = url;
    });
  }
  let vbFor = null;
  function vbPick(id) { vbFor = id; const f = $('#vb-file'); f.value = ''; f.click(); }
  $('#vb-file').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0], id = vbFor;
    vbFor = null;
    if (!file || !id) return;
    vbShrink(file).then((d) => {
      vbImg[id] = d;
      renderPlan();
      vbSave(id, d).catch(() => toast("Couldn't keep that photo on this device"));
    }, () => toast("That photo didn't open. Try another one"));
  });
  function vbRemove(id) {
    const old = vbImg[id];
    if (!old) return;
    delete vbImg[id];
    vbSave(id, null).catch(() => { });
    renderPlan();
    toast('Photo removed', false, { label: 'Undo', fn: () => { vbImg[id] = old; vbSave(id, old).catch(() => { }); renderPlan(); } });
  }
  // ---------- the collage ----------
  // Words on the board: the person's own (Settings › vision › year › key), else these.
  const VB_WORDS = {
    motto: 'One step at a time.',
    q1: 'Dream it. Plan it. Do it.',
    q2: 'Small steps every day add up to big things.\n\nShow up, even when it is hard.',
    q3: 'Done is better than perfect.',
    s1: 'Every small win counts.',
    s2: "Keep going. You're closer than you think.",
    hand: 'Believe in yourself',
    f1: 'Make it happen.', f2: 'Be proud of how far you have come.', f3: 'Stay consistent.', f4: 'Progress, not perfection.',
    f5: 'What you do today builds your tomorrow.', f6: 'Trust the process.', f7: 'Start where you are.'
  };
  /** Words on the board; spots added for more visions borrow the same calm sayings in turn. */
  const VB_MORE_Q = ['Little by little, a little becomes a lot.', 'Focus on the step in front of you.', 'Your future is built today.', 'Dream big. Start small. Act now.'];
  const VB_MORE_S = ['Celebrate every step.', 'One day or day one. You decide.', 'Keep showing up.'];
  const vbDefault = (k) => {
    if (VB_WORDS[k] != null) return VB_WORDS[k];
    let m = /^f(\d+)$/.exec(k); if (m) return VB_WORDS['f' + ((Number(m[1]) - 1) % 7 + 1)];
    m = /^m(\d+)([as])$/.exec(k); if (m) { const i = Number(m[1]), L = m[2] === 's' ? VB_MORE_S : VB_MORE_Q; return L[i % L.length]; }
    return '';
  };
  const vbWord = (y, k) => { const w = ((S.settings.vision || {})[y] || {})[k]; return typeof w === 'string' && w.trim() ? w : vbDefault(k); };
  function setVbWord(y, k, text) {
    const V = JSON.parse(JSON.stringify(S.settings.vision || {})), t = String(text || '').replace(/\r/g, '').trim().slice(0, 220);
    V[y] = V[y] || {};
    if (t && t !== vbDefault(k)) V[y][k] = t; else delete V[y][k];
    if (!Object.keys(V[y]).length) delete V[y];
    S.settings.vision = V;
    save();
    renderPlan();
  }
  // Pieces placed by hand on the page, in mm inside the margins (194 × 276), drawn in this order.
  // Goals fill the photo spots by n (1 is the biggest); a spot with no goal holds words, or a photo with words on it.
  const VB_T4 = [
    { k: 'goal', n: 1, x: 0, y: 0, w: 106, h: 124, r: -0.8, tape: 'tl' },
    { k: 'card', key: 'q1', st: 'caps', x: 104, y: 5, w: 90, h: 60, r: 1.3 },
    { k: 'goal', n: 2, x: 108, y: 68, w: 86, h: 104, r: 0.7, tape: 'tr' },
    { k: 'stmt', x: 0, y: 128, w: 106, h: 77, r: 0 },
    { k: 'card', key: 'q2', st: 'type', x: 111, y: 176, w: 83, h: 44, r: -1.2 },
    { k: 'goal', n: 3, x: 0, y: 207, w: 72, h: 69, r: 0.5 },
    { k: 'goal', n: 4, x: 70, y: 213, w: 63, h: 63, r: -0.6, tape: 'tr' },
    { k: 'card', key: 'q3', st: 'type', x: 134, y: 222, w: 60, h: 54, r: 1.1 },
    { k: 'strip', key: 's1', x: 60, y: 63, w: 110, h: 7.5, r: -5 },
    { k: 'hand', key: 'hand', x: 5, y: 202, w: 62, h: 13, r: -3 }
  ];
  const VB_T7 = [
    { k: 'card', key: 'q1', st: 'caps', x: 0, y: 0, w: 56, h: 92, r: -1.2 },
    { k: 'goal', n: 2, x: 54, y: 3, w: 78, h: 60, r: 0.6, tape: 'tl' },
    { k: 'goal', n: 1, x: 134, y: 0, w: 60, h: 106, r: 1.1 },
    { k: 'goal', n: 5, x: 0, y: 96, w: 50, h: 82, r: 0 },
    { k: 'stmt', x: 48, y: 70, w: 86, h: 110, r: 0 },
    { k: 'card', key: 'q2', st: 'type', x: 138, y: 109, w: 56, h: 79, r: 1.4 },
    { k: 'goal', n: 3, x: 0, y: 182, w: 50, h: 94, r: 0 },
    { k: 'goal', n: 7, x: 49, y: 214, w: 48, h: 62, r: 0 },
    { k: 'card', key: 'q3', st: 'type', x: 52, y: 184, w: 43, h: 35, r: -1.8 },
    { k: 'goal', n: 4, x: 96, y: 187, w: 50, h: 89, r: 0, tape: 'tr' },
    { k: 'goal', n: 6, x: 145, y: 193, w: 49, h: 83, r: 0 },
    { k: 'strip', key: 's1', x: 14, y: 65, w: 96, h: 7.5, r: -5 },
    { k: 'strip', key: 's2', x: 92, y: 181, w: 102, h: 7.5, r: 0.5 },
    { k: 'hand', key: 'hand', x: 1, y: 175, w: 60, h: 13, r: -2.5 }
  ];
  /** More than 7 visions: the same collage carries on below, five more photos and a saying in each part. */
  const VB_MORE_H = 190;
  function vbMoreLayout(cnt) {
    const out = VB_T7.slice(), parts = Math.ceil((cnt - 7) / 5);
    for (let b = 0; b < parts; b++) {
      const y0 = 276 + 4 + b * VB_MORE_H, n0 = 8 + b * 5, flip = b % 2 === 1; // every other part is mirrored, so it never looks repeated
      const X = (x, w) => (flip ? 194 - x - w : x);
      [
        { k: 'goal', n: n0, x: 0, y: 0, w: 62, h: 104, r: -0.9, tape: 'tl' },
        { k: 'goal', n: n0 + 1, x: 64, y: 4, w: 68, h: 64, r: 0.5 },
        { k: 'card', key: 'm' + b + 'a', st: b % 2 ? 'type' : 'caps', x: 134, y: 0, w: 60, h: 72, r: 1.3 },
        { k: 'goal', n: n0 + 2, x: 134, y: 76, w: 60, h: 110, r: 0.7, tape: 'tr' },
        { k: 'goal', n: n0 + 3, x: 64, y: 74, w: 68, h: 112, r: -0.4 },
        { k: 'goal', n: n0 + 4, x: 0, y: 108, w: 62, h: 78, r: 0 },
        { k: 'strip', key: 'm' + b + 's', x: 22, y: 66, w: 100, h: 7.5, r: -3 }
      ].forEach((p) => out.push(Object.assign({}, p, { x: X(p.x, p.w), y: y0 + p.y, r: flip ? -p.r : p.r, tape: p.tape && flip ? (p.tape === 'tl' ? 'tr' : 'tl') : p.tape })));
    }
    return out;
  }
  function vbBigLayout(cnt) {
    const cols = cnt <= 9 ? 3 : 4, rows = Math.ceil(cnt / cols), extra = rows > 1 ? cols * rows - cnt : 0, gap = 2.5;
    const top = 66, cw = (194 - gap * (cols - 1)) / cols, rh = (276 - top - gap * (rows - 1)) / rows;
    const used = [], out = [{ k: 'stmt', wide: true, x: 0, y: 0, w: 194, h: 58, r: 0 }];
    const free = (c, r0) => !used.some((u) => u[0] === c && u[1] === r0);
    let n = 1;
    for (let r0 = 0; r0 < rows; r0++) for (let c = 0; c < cols; c++) {
      if (!free(c, r0) || n > cnt) continue;
      const tall = n <= extra && r0 + 1 < rows;
      used.push([c, r0]); if (tall) used.push([c, r0 + 1]);
      out.push({ k: 'goal', n, x: c * (cw + gap), y: top + r0 * (rh + gap), w: cw, h: tall ? rh * 2 + gap : rh, r: [-0.8, 0.6, -0.3, 0.9, -0.6, 0.4][n % 6], tape: n % 4 === 1 ? 'tl' : n % 4 === 3 ? 'tr' : '' });
      n++;
    }
    out.push({ k: 'hand', key: 'hand', x: 128, y: 52, w: 62, h: 13, r: -2.5 });
    return out;
  }
  const vbText = (s) => esc(s).replace(/\n/g, '<br>');
  const vbPos = (p) => `left:${p.x}mm;top:${p.y}mm;width:${p.w}mm;height:${p.h}mm${p.r ? `;transform:rotate(${p.r}deg)` : ''}`;
  const vbTape = (p) => p.tape ? `<i class="vtape ${p.tape}" aria-hidden="true"></i>` : '';
  /** The A4 page as a collage. screen: pieces are buttons you can tap. */
  function vbSheet(v, screen) {
    const y = v.y, name = (S.settings.name || '').trim(), n = new Date(), cnt = v.tops.length;
    const layout = cnt <= 4 ? VB_T4 : cnt <= 7 ? VB_T7 : vbMoreLayout(cnt), more = cnt > 7 ? Math.ceil((cnt - 7) / 5) * VB_MORE_H : 0;
    const B = (cls, data, label, style, inner) => screen
      ? `<button type="button" class="vbx ${cls}" ${data} aria-label="${esc(label)}" style="${style}">${inner}</button>`
      : `<div class="vbx ${cls}" style="${style}">${inner}</div>`;
    const add = screen ? `<span class="vbp-add">${ICON_PHOTO}Add a photo</span>` : '';
    const pieces = layout.map((p) => {
      const pos = vbPos(p), size = p.w * p.h > 9000 ? 'lg' : p.w * p.h < 3600 ? 'sm' : 'md';
      if (p.k === 'goal') {
        const x = (v.slots || v.tops)[p.n - 1], dz = screen && desk() ? ` data-vbn="${p.n}"` : '';
        if (!x) { // a spot with no goal: words, or a photo with words on it
          const key = 'f' + p.n, img = vbImg[`free:${y}:${key}`], st = p.n % 2 ? 'caps' : 'type';
          return B(`vb-card ${img ? 'over' : st} ${size}`, `data-vbword="${key}"${dz}`, 'Words: ' + vbWord(y, key), pos, `${img ? `<img src="${img}" alt="">` : ''}<span class="vbw">${vbText(vbWord(y, key))}</span>${vbTape(p)}`);
        }
        const img = vbImg[x.g.id];
        return B(`vb-photo ${size}${img ? '' : ' nophoto'}${x.done ? ' won' : ''}`, `data-vbtile="${esc(x.g.id)}"${dz}${dz ? ` draggable="true" data-vbdrag="${esc(x.g.id)}"` : ''}`, `${x.g.t}, ${x.done ? 'reached' : x.pct + ' percent'}. ${img ? 'Photo options' : 'Add a photo'}`, pos,
          `${img ? `<img src="${img}" alt="">` : add}<span class="vbl"><span class="vbl-t">${esc(x.g.t)}</span><span class="vbl-p"><span class="vbl-bar"><i style="width:${x.pct}%"></i></span><b>${x.done ? ICON_CHECK + 'Reached' : x.pct + '%'}</b></span></span>${vbTape(p)}`);
      }
      if (p.k === 'stmt') return B(`vb-stmt${p.wide ? ' wide' : ''}`, 'data-vbword="motto"', 'Your words for the year', pos,
        `<span class="vbs-head"><span class="vbs-k">${name ? esc(name) + "'s vision board" : 'Vision board'}</span><span class="vbs-y">${y}</span></span><span class="vbs-body"><span class="vbs-m vbw">${vbText(vbWord(y, 'motto'))}</span><span class="vbs-p"><span class="vbs-bar"><i style="width:${v.overall}%"></i></span><b>${v.overall}%</b></span><span class="vbs-r">of the way · ${v.reached} of ${cnt} ${cnt === 1 ? 'goal' : 'goals'} reached</span></span>`);
      const cls = p.k === 'card' ? `vb-card ${p.st} ${size}` : p.k === 'strip' ? 'vb-strip' : 'vb-hand';
      return B(cls, `data-vbword="${p.key}"`, 'Words: ' + vbWord(y, p.key), pos, `<span class="vbw">${vbText(vbWord(y, p.key))}</span>`);
    }).join('');
    return `<div class="vbp"${more ? ` style="height:${297 + more}mm"` : ''}><div class="vbc"${more ? ` style="height:${276 + more}mm"` : ''}>${pieces}</div><footer class="vbp-foot">Made with Easy AI · ${n.getDate()} ${MON[n.getMonth()]} ${n.getFullYear()}</footer></div>`;
  }
  /** Shrinks words until they fit their card. */
  function vbFitText(root) {
    (root || document).querySelectorAll('.vbp .vbw').forEach((el) => {
      el.style.fontSize = '';
      let fs = parseFloat(getComputedStyle(el).fontSize), i = 0;
      const over = () => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
      while (over() && i++ < 24 && fs > 5) { fs *= 0.92; el.style.fontSize = fs + 'px'; }
    });
  }
  const vbMag = (zin) => `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21"/><path d="M7.5 10.5h6"/>${zin ? '' : '<path d="M10.5 7.5v6"/>'}</svg>`;
  function visionHtml() {
    const v = visionData(), ny = new Date().getFullYear(), to = v.y === ny ? ny + 1 : ny;
    const yearBtn = '';
    if (!v.tops.length) return `<div class="vb-empty"><b>Your ${v.y} vision board</b>Add a vision for the year on the Year page. Each one shows here with a photo you choose and how far along it is.</div>${yearBtn}`;
    return `<div class="vb-stage" id="vb-stage"><div class="vb-size" id="vb-size">${vbSheet(v, true)}</div></div>
      <div class="vb-tools"><button type="button" class="vbtool" data-vbz="toggle" id="vb-zl" aria-label="Zoom in">${vbMag(false)}</button><button type="button" class="vbtool" id="vb-more" aria-label="More" aria-expanded="false"><svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg></button><div class="vbmore" id="vb-moremenu" hidden><button type="button" id="p-vbprint">${ICON_PRINT}Print or save as PDF</button></div></div>${yearBtn}`;
  }
  // tap a piece: a goal's photo, or words (and, on a spot with no goal, a photo behind them)
  let vbMenuFor = null;
  function openVbMenu(kind, id) {
    const y = plan.at.slice(0, 4);
    let html = '';
    if (kind === 'goal') {
      const f = findGoal(id);
      if (!f) return;
      $('#vbm-title').textContent = f.g.t;
      html = `<button type="button" data-vbm="photo">Change photo</button><button type="button" data-vbm="open">Open vision</button><button type="button" class="danger" data-vbm="remove">Remove photo</button>`;
    } else {
      const free = /^f\d+$/.test(id), img = free && vbImg[`free:${y}:${id}`];
      $('#vbm-title').textContent = id === 'motto' ? 'Your words for ' + y : 'Words on your board';
      html = `<textarea id="vbm-text" rows="${/^(s\d|m\d+s|hand)$/.test(id) ? 2 : 4}" maxlength="220" aria-label="Words" placeholder="${esc(vbDefault(id))}"></textarea><button type="button" class="gpdone" data-vbm="save">Save</button>`
        + (free ? `<button type="button" data-vbm="photo">${img ? 'Change photo' : 'Add a photo behind the words'}</button>${img ? '<button type="button" class="danger" data-vbm="remove">Remove photo</button>' : ''}` : '');
    }
    vbMenuFor = { kind, id, y };
    $('#vbm-body').innerHTML = html;
    if (kind !== 'goal') $('#vbm-text').value = vbWord(y, id);
    $('#toast').classList.remove('on');
    $('#vbmenu').classList.add('on');
  }
  function closeVbMenu() { $('#vbmenu').classList.remove('on'); vbMenuFor = null; }
  function vbMenuDo(what) {
    const m = vbMenuFor;
    if (!m) return;
    const photoKey = m.kind === 'goal' ? m.id : `free:${m.y}:${m.id}`;
    const text = what === 'save' && $('#vbm-text') ? $('#vbm-text').value : null;
    closeVbMenu();
    if (what === 'photo') vbPick(photoKey);
    else if (what === 'open') openGoal(m.id);
    else if (what === 'remove') vbRemove(photoKey);
    else if (what === 'save') setVbWord(m.y, m.id, text);
  }

  // zoom: 1 is the whole page on screen, up to 4 times that
  const A4W = 793.7, A4H = 1122.5; // 210 × 297 mm at 96 px to the inch
  let vbZ = 1;
  function vbFit() {
    const st = $('#vb-stage');
    if (!st) return 1;
    const cs = getComputedStyle(st), w = st.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    return Math.min(w / A4W, Math.max(300, innerHeight - 200) / A4H);
  }
  /** Sizes the page for the zoom; keep = a point on the page that stays under the same spot on screen. */
  function vbApply(keep) {
    const st = $('#vb-stage'), sz = $('#vb-size');
    if (!st || !sz) return;
    const f = vbFit(), s = f * vbZ, cs = getComputedStyle(st), H = (sz.firstElementChild && sz.firstElementChild.offsetHeight) || A4H; // a longer board just carries on below
    st.style.height = Math.round(H * f + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom)) + 'px';
    sz.style.width = A4W * s + 'px';
    sz.style.height = H * s + 'px';
    sz.firstElementChild.style.transform = `scale(${s})`;
    st.classList.toggle('zoomed', vbZ > 1.001);
    const zl = $('#vb-zl');
    if (zl) { zl.innerHTML = vbMag(vbZ > 1.001); zl.setAttribute('aria-label', vbZ > 1.001 ? 'Zoom out' : 'Zoom in'); }
    if (keep) { st.scrollLeft = keep.x * s + sz.offsetLeft - keep.cx; st.scrollTop = keep.y * s + sz.offsetTop - keep.cy; }
  }
  function vbZoomTo(z, cx, cy) {
    const st = $('#vb-stage'), sz = $('#vb-size');
    if (!st || !sz) return;
    const r = st.getBoundingClientRect(), p = sz.getBoundingClientRect(), s = vbFit() * vbZ;
    if (cx == null) { cx = r.left + r.width / 2; cy = r.top + r.height / 2; }
    vbZ = Math.max(1, Math.min(4, z));
    vbApply({ x: (cx - p.left) / s, y: (cy - p.top) / s, cx: cx - r.left - st.clientLeft, cy: cy - r.top - st.clientTop });
  }
  // two fingers pinch; when zoomed in, one finger (or the mouse) moves the page around
  let vbPinch = null, vbPan = null;
  const vbQuiet = () => { suppressClick = true; setTimeout(() => { suppressClick = false; }, 350); };
  document.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 2 || !e.target.closest || !e.target.closest('#vb-stage')) return;
    const [a, b] = e.touches;
    vbPinch = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1, z: vbZ };
    vbPan = null; swipeState = null; clearTimeout(pressTimer);
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!vbPinch || e.touches.length !== 2) return;
    if (e.cancelable) e.preventDefault();
    const [a, b] = e.touches;
    vbZoomTo(vbPinch.z * Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / vbPinch.d, (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
  }, { passive: false });
  document.addEventListener('touchend', (e) => { if (vbPinch && e.touches.length < 2) { vbPinch = null; vbQuiet(); } }, { passive: true });
  document.addEventListener('pointerdown', (e) => {
    const st = e.target.closest && e.target.closest('#vb-stage.zoomed');
    vbPan = st && !vbPinch && e.button === 0 ? { id: e.pointerId, x: e.clientX, y: e.clientY, l: st.scrollLeft, t: st.scrollTop, moved: false } : null;
  }, true);
  document.addEventListener('pointermove', (e) => {
    const p = vbPan, st = $('#vb-stage');
    if (!p || e.pointerId !== p.id || vbPinch || !st) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    if (!p.moved && Math.hypot(dx, dy) < 6) return;
    p.moved = true;
    st.scrollLeft = p.l - dx;
    st.scrollTop = p.t - dy;
  }, true);
  const vbPanEnd = (e) => { if (vbPan && e.pointerId === vbPan.id) { if (vbPan.moved) vbQuiet(); vbPan = null; } };
  document.addEventListener('pointerup', vbPanEnd, true);
  document.addEventListener('pointercancel', vbPanEnd, true);
  window.addEventListener('resize', () => { if (cur === 'plan' && plan.view === 'vision') vbApply(); });

  /** The page to print is the one on screen, words already fitted. */
  function vbPrintCopy() { const sz = $('#vb-size'); $('#vbprint').innerHTML = sz ? sz.innerHTML : vbSheet(visionData(), false); }
  function printVision() {
    vbPrintCopy();
    document.documentElement.classList.add('vbprint');
    const title = 'Vision board ' + plan.at.slice(0, 4);
    try { if (!WEB && N.print) { N.print(title); return; } } catch (e) { }
    const old = document.title;
    document.title = title; // the name a saved PDF gets
    setTimeout(() => { try { window.print(); } catch (e) { } document.title = old; }, 60);
  }
  window.addEventListener('beforeprint', () => { if (cur === 'plan' && plan.view === 'vision') vbPrintCopy(); });
  // two-finger swipe on a trackpad moves between the views too, like a finger swipe; on the board, pinch (or Ctrl + scroll) zooms
  let wheelX = 0, wheelAt = 0, wheelLast = 0, wheelLock = false, wheelPrev = 0, wheelLow = 1e9, wheelDir = 0;
  /** Reads a two-finger swipe: returns 1 or -1 once per swipe, else 0. The glide after the fingers lift is ignored,
   *  but a new swipe is seen at once, even while the last glide is still running. */
  function wheelStep(e) {
    const now = e.timeStamp || Date.now(), gap = now - wheelLast, dx = e.deltaX * (e.deltaMode === 1 ? 16 : 1), ax = Math.abs(dx), dir = Math.sign(dx);
    wheelLast = now;
    if (wheelLock) {
      wheelLow = Math.min(wheelLow, ax);
      const fresh = gap > 120 || (dir && dir !== wheelDir) || (now - wheelAt > 180 && ax > 3 && ax > wheelLow * 2 && ax > wheelPrev * 1.4);
      wheelPrev = ax;
      if (!fresh) return 0;
      wheelLock = false; wheelX = 0;
    }
    if (gap > 150 || (dir && Math.sign(wheelX) && dir !== Math.sign(wheelX))) wheelX = 0;
    wheelX += dx; wheelPrev = ax;
    if (Math.abs(wheelX) < 40) return 0;
    const go = wheelX > 0 ? -1 : 1; // fingers to the left show what comes next, the way a page turns
    wheelDir = Math.sign(wheelX); wheelX = 0; wheelAt = now; wheelLock = true; wheelLow = ax;
    return go;
  }
  /** A trackpad swipe off the year page: months on the calendar's days, days on a day's plan. */
  function wheelSwipeOther(e, go) {
    const t = e.target.closest ? e.target : document.body;
    if (t.closest('#c-grid,#c-year,.calhead')) { viewMonth = calYear ? new Date(viewMonth.getFullYear() + go, viewMonth.getMonth(), 1) : new Date(viewMonth.getFullYear(), viewMonth.getMonth() + go, 1); renderCalendar(); return true; }
    if (t.closest('#s-today .plan,#s-today .top,#c-plan,#s-calendar')) {
      const base = cur === 'today' ? today() : selDay; selDay = addDays(base, go);
      const p = parse(selDay); viewMonth = new Date(p.getFullYear(), p.getMonth(), 1); calYear = false;
      if (cur !== 'calendar') { stack.length = 0; show('calendar', false); } else renderCalendar();
      return true;
    }
    return false;
  }
  window.addEventListener('wheel', (e) => {
    if (e.target.closest && e.target.closest('#goalsheet, #allsheet, #vsheet, #wksheet, #mosheet, #sheet, #quick, #s-list, #movesheet, #spansheet')) return;
    if (cur !== 'plan') {
      if (!['today', 'calendar'].includes(cur) || Math.abs(e.deltaX) <= Math.abs(e.deltaY) * 1.2) return;
      e.preventDefault();
      const go = wheelStep(e); if (!go) return;
      wheelSwipeOther(e, go);
      return;
    }
    const onBoard = e.target.closest && e.target.closest('#vb-stage');
    if (onBoard && e.ctrlKey) { e.preventDefault(); vbZoomTo(vbZ * Math.exp(-Math.max(-40, Math.min(40, e.deltaY)) * 0.01), e.clientX, e.clientY); return; }
    if (onBoard && vbZ > 1.001) return; // zoomed in: scrolling moves the page
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY) * 1.2) return;
    e.preventDefault();
    const go = wheelStep(e); if (!go) return;
    const nv = swipeTo(go);
    if (nv) { planView(nv); scrollPlanTop(); }
  }, { passive: false });
  const sideGo = (go) => { const nv = swipeTo(go); if (nv) { planView(nv); scrollPlanTop(); } };
  $('#p-side-l').addEventListener('click', () => sideGo(-1));
  $('#p-side-r').addEventListener('click', () => sideGo(1));
  // a photo or text on the board is never picked up by the browser while dragging to swipe
  document.getElementById('s-plan').addEventListener('dragstart', (e) => { if (!(desk() && e.target.closest && e.target.closest('[data-vdrag],[data-vbdrag]') && !$('#vb-stage.zoomed'))) e.preventDefault(); });
  // ---------- computer: drag a vision to a new place in the list, or a photo to another spot on the board ----------
  let drag = null;
  const dragMarks = () => $$('.dropb,.dropa,.vbdrop').forEach((x) => x.classList.remove('dropb', 'dropa', 'vbdrop'));
  document.addEventListener('dragstart', (e) => {
    if (!desk() || !e.target.closest) return;
    const v = e.target.closest('[data-vdrag]'), b = e.target.closest('[data-vbdrag]');
    if (!v && !b) return;
    drag = v ? { kind: 'vis', id: v.dataset.vdrag, el: v } : { kind: 'vb', id: b.dataset.vbdrag, el: b };
    try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', drag.id); } catch (er) { }
    setTimeout(() => { if (drag) drag.el.classList.add('dragging'); }, 0);
  });
  const dropAt = (e) => {
    if (!drag || !e.target.closest) return null;
    if (drag.kind === 'vis') { const t = e.target.closest('[data-vdrag]'); if (!t || t === drag.el || t.parentElement !== drag.el.parentElement) return null; const r = t.getBoundingClientRect(), side = getComputedStyle(t.parentElement).display === 'grid'; return { el: t, after: side ? e.clientX > r.left + r.width / 2 : e.clientY > r.top + r.height / 2 }; } // two columns: left half before, right half after
    const t = e.target.closest('[data-vbn]'); return t && t !== drag.el ? { el: t } : null;
  };
  document.addEventListener('dragover', (e) => {
    const at = dropAt(e); if (!at) return;
    e.preventDefault(); try { e.dataTransfer.dropEffect = 'move'; } catch (er) { }
    dragMarks(); at.el.classList.add(drag.kind === 'vb' ? 'vbdrop' : at.after ? 'dropa' : 'dropb');
  });
  document.addEventListener('drop', (e) => {
    const at = dropAt(e); if (!at) return;
    e.preventDefault(); dragMarks();
    const d = drag; drag = null; d.el.classList.remove('dragging');
    if (d.kind === 'vis') moveVision(d.id, at.el.dataset.vdrag, at.after); else vbMoveTo(d.id, Number(at.el.dataset.vbn));
  });
  document.addEventListener('dragend', () => { dragMarks(); if (drag) drag.el.classList.remove('dragging'); drag = null; });
  /** A vision moves before or after another of the same year; the numbers follow the new order. */
  function moveVision(id, toId, after) {
    const f = findGoal(id), t = findGoal(toId);
    if (!f || !t || id === toId || f.key !== t.key || f.key[0] !== 'y') return;
    editGoals((G) => { const l = G[f.key], g = l.splice(l.findIndex((x) => x.id === id), 1)[0]; let i = l.findIndex((x) => x.id === toId); if (after) i++; l.splice(i, 0, g); });
  }
  /** A photo goes to another spot on the board; whatever was there takes its old spot. */
  function vbMoveTo(id, n) {
    const v = visionData(), ids = v.slots.map((x) => (x ? x.g.id : null)), i = ids.indexOf(id), j = n - 1;
    if (i < 0 || j < 0 || j >= ids.length || i === j) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    const V = JSON.parse(JSON.stringify(S.settings.vision || {}));
    V[v.y] = V[v.y] || {}; V[v.y].order = ids;
    S.settings.vision = V; save(); renderPlan();
  }
  function openConnect(id) {
    if (!findGoal(id)) return;
    pickFor = { gid: id };
    renderGoalPick();
    $('#toast').classList.remove('on');
    $('#goalpick').classList.add('on');
  }
  // ---------- a vision's milestones: tap a picture on the vision board ----------
  // Vision (the year) -> milestones (a month, or several) -> weekly goals -> reminders
  let msFocus = null; // the milestone of a month tapped in Year: it stays clear, the rest fade
  let visOpen = null, msOpen = null, msForm = false, wkForm = null, msPick = [], msOnly = false;
  const isMilestone = (x) => /^[ms]/.test(x.key) && !x.g.vb;
  /** A big goal's milestones in the order they happen, so they can be numbered 1, 2, 3. */
  const msList = (key, id) => smallerGoals(key, id).filter(isMilestone).sort((a, b) => goalPeriod(a.key)[0].localeCompare(goalPeriod(b.key)[0]) || a.g.t.localeCompare(b.g.t));
  /** A milestone's number within its vision. */
  function msNo(x) {
    for (const id of x.g.up || []) { const u = findGoal(id); if (u && /^[ys]/.test(u.key)) { const i = msList(u.key, u.g.id).findIndex((m) => m.g.id === x.g.id); if (i >= 0) return i + 1; } }
    if (!/^[ms]/.test(x.key) || x.g.vb) return 0;
    const yr = goalPeriod(x.key)[0].slice(0, 4), hasVision = (g) => (g.up || []).some((id) => { const u = findGoal(id); return u && /^[ys]/.test(u.key); });
    const loose = Object.entries(goalsMap()).filter(([k]) => /^[ms]/.test(k) && goalPeriod(k)[0].slice(0, 4) === yr).flatMap(([k, l]) => l.filter((g) => !g.vb && !hasVision(g)).map((g) => ({ key: k, g })))
      .sort((a, b) => goalPeriod(a.key)[0].localeCompare(goalPeriod(b.key)[0]) || a.g.t.localeCompare(b.g.t));
    return loose.findIndex((m) => m.g.id === x.g.id) + 1; // every milestone has a number
  }
  /** A milestone with weekly goals under it shows green; one with none yet shows red. */
  const msSet = (x) => smallerGoals(x.key, x.g.id).some((w) => w.key[0] === 'w') || goalIsDone(x.key, x.g);
  const msCls = (x) => (isMilestone(x) ? (msSet(x) ? ' set' : ' unset') : '');
  /** Visions are numbered within their year, weekly goals within their milestone (or week). */
  const visList = (key) => { const y = key.slice(2, 6); return (goalsMap()['y:' + y] || []).map((g) => ({ key: 'y:' + y, g })).concat(spanGoals(y).filter((x) => x.g.vb)); };
  const visNo = (x) => visList(x.key).findIndex((v) => v.g.id === x.g.id) + 1;
  const wkSibs = (x) => { const up = (x.g.up || [])[0]; return up ? (() => { const f = findGoal(up); return f ? smallerGoals(f.key, up).filter((w) => w.key[0] === 'w').sort((a, b) => a.key.localeCompare(b.key)) : [x]; })() : (goalsMap()[x.key] || []).map((g) => ({ key: x.key, g })); };
  const wkNo = (x) => wkSibs(x).findIndex((w) => w.g.id === x.g.id) + 1;
  /** One badge for any layer: blue for a vision, red or green for a milestone, grey for a weekly goal. */
  const layerNum = (x) => { if (x.key[0] === 'y' || x.g.vb) { const n = visNo(x); return n ? `<i class="msn vis" title="Vision ${n}">${n}</i>` : ''; } if (/^[ms]/.test(x.key)) return msNum(x); if (x.key[0] === 'w') { const n = wkNo(x); return n ? `<i class="msn wkn" title="Week ${n}">${n}</i>` : ''; } return ''; };
  const layerWord = (x) => (x.key[0] === 'y' || x.g.vb ? 'yearly' : /^[ms]/.test(x.key) ? 'monthly' : x.key[0] === 'w' ? 'weekly' : '');
  const msNum = (x) => { const n = msNo(x); return n ? `<i class="msn${msCls(x)}" title="Step ${n}">${n}</i>` : ''; };
  const monthsOf = (key) => (key[0] === 'm' ? [key.slice(2)] : key.slice(2).split(','));
  function msLabel(key) {
    const ms = monthsOf(key), nm = (m) => MON3(Number(m.slice(5)) - 1);
    const no = (m) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5)), run = ms.every((m, i) => !i || no(m) === no(ms[i - 1]) + 1);
    return ms.length === 1 ? nm(ms[0]) : run ? nm(ms[0]) + ' – ' + nm(ms[ms.length - 1]) : ms.map(nm).join(', ');
  }
  function yearPop() {
    let pop = $('#ypop');
    if (pop) { pop.remove(); return; }
    const y = Number(plan.at.slice(0, 4)), ny = Number(today().slice(0, 4)), ys = [ny - 1, ny, ny + 1, ny + 2, ny + 3];
    pop = document.createElement('div'); pop.id = 'ypop'; pop.setAttribute('role', 'menu');
    pop.innerHTML = ys.map((v) => `<button type="button" role="menuitem" data-pyear="${v}" class="${v === y ? 'on' : ''}">${v}</button>`).join('');
    $('#p-title').after(pop);
  }
  document.addEventListener('click', (e) => { const p = $('#ypop'); if (p && !e.target.closest('#ypop, #p-title')) p.remove(); }, true);
  const toYear = () => { if (cur === 'plan' && plan.view === 'year') { yearPop(); return; } if (cur !== 'plan' || plan.view !== 'month') return; const y = plan.at.slice(0, 4); planStep(); plan.view = 'year'; plan.at = y === today().slice(0, 4) ? today() : y + '-01-01'; goalFilter = goalEdit = null; renderPlan(); scrollPlanTop(); };
  ['#p-title', '#p-sub'].forEach((id) => { const e = $(id); if (e) e.addEventListener('click', toYear); });
  function openVision(id) {
    visOpen = id; msFocus = null; msForm = false; wkForm = null; msPick = [];
    const f = findGoal(id);
    msOpen = null;
    renderVision();
    $('#toast').classList.remove('on');
    $('#vsheet').classList.add('on');
    $('#vs-body').scrollTop = 0;
  }
  function closeVision() { $('#vsheet').classList.remove('on', 'msonly'); visOpen = null; msFocus = null; msOnly = false; }
  // ---------- the keyboard: every pop-up glides up just above it, and glides back down when it closes; nothing jumps ----------
  let kbBase = 0, kbW = 0;
  function kbPlace() {
    const now = Math.round((window.visualViewport && window.visualViewport.height) || window.innerHeight), w = window.innerWidth;
    const typing = document.activeElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName);
    if (w !== kbW || !typing || now > kbBase) { kbW = w; kbBase = Math.max(now, typing ? kbBase : 0); }
    const kb = Math.max(0, kbBase - now), el = document.documentElement;
    el.style.setProperty('--kbh', kbBase + 'px');
    el.style.setProperty('--kb', (kb > 80 ? kb : 0) + 'px'); // small changes are a browser bar, not a keyboard
  }
  window.addEventListener('resize', kbPlace);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', kbPlace);
  document.addEventListener('focusin', kbPlace); document.addEventListener('focusout', () => setTimeout(kbPlace, 50));
  kbPlace();
  function renderVision() {
    const f = visOpen && findGoal(visOpen);
    if (!f) { closeVision(); return; }
    const { key, g } = f, td = today(), tm = td.slice(0, 7), ws = weekStart(td), img = vbImg[g.id];
    const ms = smallerGoals(key, g.id).filter(isMilestone), reached = ms.filter((x) => goalIsDone(x.key, x.g)).length;
    const year = goalPeriod(key)[1].slice(0, 4), pct = pctOf(key, g);
    const head = `<div class="vsh"><button type="button" class="vsp" data-vsphoto="${esc(g.id)}" aria-label="${img ? 'Photo options' : 'Add a photo'}">${img ? `<img src="${img}" alt="">` : ICON_PHOTO}</button><div><b>${esc(g.t)}</b><small>Vision for ${year}${ms.length ? ` · ${reached} of ${ms.length} month${ms.length > 1 ? 's' : ''} reached` : ''}</small></div></div>
      <div class="vsbar" role="img" aria-label="${pct}% of the way"><span style="width:${pct}%"></span></div><b class="vsl">Month by month</b>`;
    const rows = msRowsHtml(key, g);
    $('#vsheet').classList.toggle('msonly', msOnly);
    if (msOnly) { const fm = rows.slice(rows.indexOf('<div class="vform">')); $('#vs-body').innerHTML = `<div class="vsmini"><small>New month for</small><b>${esc(g.t)}</b></div>` + (fm.startsWith('<div class="vform">') ? fm : rows); return; }
    $('#vs-body').innerHTML = head + rows;
  }
  /** A big goal's milestones: months beside each one, its weeks inside when tapped. Used by the vision sheet and by Year. */
  let msGoal = null;
  function msRowsHtml(key, g) {
    msGoal = g.id;
    const td = today(), tm = td.slice(0, 7), ws = weekStart(td), year = goalPeriod(key)[1].slice(0, 4);
    const ms = msList(key, g.id);
    const rows = ms.map((x) => {
      const id = esc(x.g.id), c = goalCount(x.key, x.g), done = goalIsDone(x.key, x.g), [a, b] = goalPeriod(x.key);
      const st = done ? 'done' : b.slice(0, 7) < tm ? 'past' : a.slice(0, 7) <= tm ? 'now' : 'later', open = msOpen === x.g.id;
      const wk = smallerGoals(x.key, x.g.id).filter((w) => w.key[0] === 'w'), wd = wk.filter((w) => goalIsDone(w.key, w.g)).length;
      const icon = done ? `<i class="vok">${ICON_CHECK}</i>` : `<span class="ringwrap">${ringSvg(c.done, c.total)}</span>`;
      let html = `<button type="button" class="vm ${st}${open ? ' open' : ''}${msFocus && msFocus !== x.g.id ? ' dim' : msFocus ? ' foc' : ''}" data-msopen="${id}" aria-expanded="${open}">${icon}<span class="vmo">${msLabel(x.key)}</span><span class="vmt"><b>${msNum(x)}${esc(x.g.t)}</b>${wk.length ? `<em>${wd} of ${wk.length} week${wk.length > 1 ? 's' : ''}</em>` : ''}</span><i class="vcv" aria-hidden="true">${open ? '⌄' : '›'}</i></button>`;
      if (open) {
        const hasNow = wk.some((w) => w.key === 'w:' + ws), next = hasNow ? addDays(ws, 7) : ws;
        html += '<div class="vws">' + wk.map((w) => {
          const wc = goalCount(w.key, w.g), wdn = goalIsDone(w.key, w.g), k = w.key.slice(2);
          const when = k === ws ? 'This week' : k === addDays(ws, 7) ? 'Next week' : (MON3(Number(k.slice(5, 7)) - 1) + ' ' + Number(k.slice(8)));
          return `<button type="button" class="vw${wdn ? ' done' : ''}${k === ws ? ' cur' : ''}" data-goal="${esc(w.g.id)}"><small>${when}</small><span><b>${esc(w.g.t)}</b><em>${wc.total ? `${wc.done} of ${wc.total} reminder${wc.total > 1 ? 's' : ''}` : 'No reminders yet'}</em></span></button>`;
        }).join('')
          + (wkForm === x.g.id ? `<div class="vform"><input id="wk-in" maxlength="120" enterkeyhint="done" autocomplete="off" placeholder="${next === ws ? 'This' : 'Next'} week’s goal" aria-label="${next === ws ? 'This' : 'Next'} week’s goal"><div class="vfb"><button type="button" data-wkx="1">Cancel</button><button type="button" class="vsave" data-wksave="${id}">Save</button></div></div>`
            : st === 'done' || st === 'past' && !wk.length ? '' : `<button type="button" class="vadd" data-wkadd="${id}">+ ${next === ws ? 'This' : 'Next'} week’s goal</button>`)
          + `<button type="button" class="vedit" data-goal="${id}">Edit</button></div>`;
      }
      return html;
    }).join('');
    const rowsHtml_ = rows;
    let form = '';
    if (msForm) {
      const end = goalPeriod(key)[1].slice(0, 7), months = [];
      for (let m = tm; m <= end && months.length < 24; m = addDays(m + '-01', 32).slice(0, 7)) months.push(m);
      form = `<div class="vform"><input id="ms-in" maxlength="120" enterkeyhint="done" autocomplete="off" placeholder="What will you achieve?" aria-label="Name">
        <small class="vfl">When? Tap one month or several</small><div class="vmonths">${months.map((m) => `<button type="button" class="${msPick.includes(m) ? 'on' : ''}" data-msm="${m}">${MON3(Number(m.slice(5)) - 1)}${m.slice(0, 4) !== year ? ' ’' + m.slice(2, 4) : ''}</button>`).join('')}</div>
        <div class="vfb"><button type="button" data-msx="1">Cancel</button><button type="button" class="vsave" data-mssave="1">Save</button></div></div>`;
    }
    return (ms.length || msForm ? '' : '<p class="vnone">No months planned yet. What has to happen first?</p>') + rows + (msForm ? form : `<button type="button" class="gset vgset${msFocus ? ' dim' : ''}" data-msadd="1">+ Add a month</button>`);
  }
  const msRedraw = () => (visOpen ? renderVision() : renderPlan());
  /** The month a big goal's milestones start from when it is opened: this month's, if it has one. */
  function msNow(key, id) { const tm = today().slice(0, 7), x = smallerGoals(key, id).filter(isMilestone).find((m) => monthsOf(m.key).includes(tm)); return x ? x.g.id : null; }
  function saveMilestone() {
    const v = ($('#ms-in').value || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!v) { toast('Give it a name'); return; }
    if (!msPick.length) { toast('Tap the month it’s for'); return; }
    const months = [...msPick].sort();
    const k = months.length === 1 ? 'm:' + months[0] : 's:' + months.join(','), id = 'g' + uid().slice(1);
    msForm = false; msPick = []; msOpen = id;
    editGoals((G) => { G[k] = (G[k] || []).concat([{ id, t: v, done: false, links: [], up: [msGoal] }]); });
    if (msOnly) { closeVision(); if (cur === 'plan') { goalFilter = id; renderPlan(); } else if (cur === 'calendar') renderCalendar(); openWeekSheet(id); return; }
    goalReminder(k, id);
    msRedraw();
    askWeekly(id);
  }
  function saveWeekGoal(mid) {
    const v = ($('#wk-in').value || '').replace(/\s+/g, ' ').trim().slice(0, 120), f = findGoal(mid);
    if (!v || !f) { wkForm = null; msRedraw(); return; }
    const ws = weekStart(today()), hasNow = smallerGoals(f.key, mid).some((w) => w.key === 'w:' + ws), k = 'w:' + (hasNow ? addDays(ws, 7) : ws);
    wkForm = null;
    const nid = 'g' + uid().slice(1);
    editGoals((G) => { G[k] = (G[k] || []).concat([{ id: nid, t: v, done: false, links: [], up: [mid] }]); });
    goalReminder(k, nid);
    msRedraw();
  }
  function goHome() {
    closeVision(); if ($('#goalsheet').classList.contains('on')) closeGoal();
    goalEdit = null; planTrail.length = 0; stack.length = 0; show('today', false);
  }
  function renderPlan() {
    if (cur === 'calendar' && calVis) { renderCalendar(); return; }
    if ($('#c-goals')) $('#c-goals').innerHTML = ''; // one copy of the goal list at a time
    if (plan.view === 'month' || plan.view === 'week') { plan.view = 'year'; goalFilter = goalEdit = null; } // a month now lives in Vision's calendar; the plan page holds the year
    if (visOpen) renderVision();
    $('#s-plan').classList.toggle('mview', plan.view === 'month' || plan.view === 'year');
    $('#s-plan').classList.toggle('yview', plan.view === 'year');
    setFocus();
    // on a computer, faint side arrows do what a swipe does
    [['#p-side-l', -1], ['#p-side-r', 1]].forEach(([id, go]) => { const b = $(id), nv = swipeTo(go); if (b) { b.hidden = !nv; b.setAttribute('aria-label', nv === 'vision' ? 'Vision board' : 'Year'); } });
    const all = plan.view === 'all', vb = plan.view === 'vision';
    const typing = goalEdit && $('#p-goalin') ? $('#p-goalin').value : null;
    document.documentElement.classList.toggle('vbprint', vb);
    const h = planHead();
    $$('[data-pv]').forEach((b) => { const on = b.dataset.pv === plan.view; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
    $('#p-title').textContent = h.title;
    $('#p-sub').textContent = h.sub;
    // in a month or a week, that year's visions stay in sight: faint and tiny under the heading
    const vy = plan.at.slice(0, 4), visions = /^(month|week)$/.test(plan.view) ? (goalsMap()['y:' + vy] || []).concat(spanGoals(vy + '-01').filter((x) => x.g.vb).map((x) => x.g)) : [];
    const pv = $('#p-vis');
    pv.classList.toggle('hide', !visions.length);
    const mk0 = plan.view === 'month' ? plan.at.slice(0, 7) : '', tied = new Set();
    if (mk0) Object.entries(goalsMap()).filter(([k]) => /^[ms]/.test(k) && monthsOf(k).includes(mk0)).forEach(([, l]) => l.forEach((g) => { if (!g.vb) (g.up || []).forEach((id) => tied.add(id)); }));
    pv.innerHTML = visions.length ? visions.map((g, i) => { const t = esc(g.t); return tied.has(g.id) ? `<b>${t}</b>` : t; }).join('<i aria-hidden="true"> · </i>') : '';
    pv.setAttribute('aria-label', visions.length ? vy + ' visions: ' + visions.map((g) => g.t).join(', ') + '. Open ' + vy : '');
    // in a week, the month's milestones come next: year, then month, then this week
    const wm = plan.view === 'week' ? weekStart(plan.at).slice(0, 7) : plan.view === 'month' ? plan.at.slice(0, 7) : '', wm2 = plan.view === 'week' ? addDays(weekStart(plan.at), 6).slice(0, 7) : wm;
    const mss = wm ? Object.entries(goalsMap()).filter(([k]) => /^[ms]/.test(k)).flatMap(([k, l]) => l.filter((g) => !g.vb && (g.up || []).length).map((g) => ({ key: k, g }))).filter((x) => monthsOf(x.key).some((m) => m === wm || m === wm2)) : [];
    const pm = $('#p-ms');
    // a month lists its milestones as cards below, so its line only speaks up when there are none
    const sayMs = plan.view === 'week' || (plan.view === 'month' && !mss.length);
    pm.classList.toggle('hide', !wm || !sayMs);
    pm.classList.toggle('none', !mss.length);
    pm.dataset.month = wm;
    pm.innerHTML = mss.length ? mss.map((x) => msNum(x) + esc(x.g.t)).join('<i aria-hidden="true"> · </i>') : 'Nothing planned this month';
    const pw = $('#p-wk'), wkGoals = plan.view === 'week' ? (goalsMap()['w:' + weekStart(plan.at)] || []) : [];
    pw.classList.toggle('hide', plan.view !== 'week' || wkGoals.length > 0);
    pm.setAttribute('aria-label', mss.length ? 'This month: ' + mss.map((x) => x.g.t).join(', ') + '. Open the month' : 'Nothing planned this month. Open the month');
    $('#p-goal').innerHTML = vb || plan.view === 'day' ? '' : all ? allFormHtml() : goalsHtml(h);
    $('#p-body').classList.toggle('vb', vb);
    const oldStage = $('#vb-stage'), keepL = oldStage ? oldStage.scrollLeft : 0, keepT = oldStage ? oldStage.scrollTop : 0;
    $('#p-body').innerHTML = vb ? visionHtml() : all ? allGoalsHtml() : plan.view === 'day' ? planDayHtml() : plan.view === 'week' ? planWeekHtml() : plan.view === 'month' ? planMonthHtml() : planYearHtml();
    $('#p-body').classList.remove('bigf', 'fdays'); $('#p-goal').classList.remove('bigf');
    if (focusIds) {
      const rest = [...$('#p-body').children];
      const big = plan.view === 'year' && pageGoals().find((x) => x.g.id === goalFilter && /^[ys]/.test(x.key));
      // in the year and the month nothing is added or moved: the goal's months or days stay bright where they are and the rest fades
      // every view keeps its layout: nothing is added, hidden or reordered; the goal's own stays bright and the rest fades
      const keep = (x) => x.classList.contains('ygrid') || x.id === 'p-weeks' || plan.view === 'day' || plan.view === 'week';
      rest.forEach((x) => { if (!keep(x)) x.classList.add('rest'); });
      if (big) { $('#p-body').classList.add('bigf'); $('#p-goal').classList.add('bigf'); }
      else if (plan.view === 'month') $('#p-body').classList.add('fdays');
    }
    $('#p-goal').classList.toggle('focus', !!focusIds);
    $('#s-plan').classList.toggle('ysplit', desk() && plan.view === 'year'); // on a computer the visions and their months sit side by side
    $('#p-body').classList.toggle('pastday', plan.view === 'day' && plan.at < today());
    $('#p-sub').classList.toggle('hide', !h.sub);
    if (vb) {
      vbApply();
      const st = $('#vb-stage');
      if (st && oldStage) { st.scrollLeft = keepL; st.scrollTop = keepT; }
      vbFitText($('#vb-size'));
      if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { if (plan.view === 'vision') vbFitText($('#vb-size')); });
    }
    if (plan.view !== 'year' && monthSel.size) monthSel.clear();
    paintMonths();
    if (typing !== null && $('#p-goalin')) { $('#p-goalin').value = typing; $('#p-goalin').focus(); }
    fitMonth();
  }
  function scrollPlanTop() { const sc = $('#s-plan .scroll'); if (sc) sc.scrollTop = 0; }
  // every move inside the plan is remembered, so Back undoes just the last one
  const planTrail = [];
  function planStep() { planTrail.push({ view: plan.view, at: plan.at, top: $('#s-plan .scroll').scrollTop, f: goalFilter }); if (planTrail.length > 40) planTrail.shift(); goalMenu = null; }
  function planBack() {
    if (goalMenu) { goalMenu = null; renderPlan(); return; }
    if (monthSel.size) { clearMonths(); return; }
    if (goalFilter) { goalFilter = null; renderPlan(); return; }
    const p = planTrail.pop();
    if (!p) { goBack(); return; }
    plan = { view: p.view, at: p.at };
    goalEdit = null;
    goalFilter = p.f && findGoal(p.f) ? p.f : null; // coming back to Year keeps the goal that was picked
    if (p.view === 'vision') vbZ = 1;
    renderPlan();
    $('#s-plan .scroll').scrollTop = p.top;
  }
  document.addEventListener('click', (e) => {
    if (cur !== 'plan' || !goalFilter || suppressClick) return;
    const t = e.target;
    if (!t.closest('#s-plan') || t.closest('.gcard.on, .kv.on, .ytile.ms.has, .ytile.fhas, .fbox, .phead, .gmenu, #vsheet, #goalsheet, #goalpick')) return;
    e.preventDefault(); e.stopPropagation();
    goalFilter = goalMenu = null; msForm = false; wkForm = null; renderPlan();
  }, true);
  document.addEventListener('click', (e) => {
    if (cur !== 'calendar' || !calVis || !goalFilter || suppressClick) return;
    const t = e.target;
    if (!t.closest('#s-calendar') || t.closest('.kcal .km.open, .backyr, #goalsheet, #goalpick, #allsheet, .nav, [data-nav]')) return;
    e.preventDefault(); e.stopPropagation();
    goalFilter = null; renderCalendar();
  }, true);
  // double-tap (or double-click) the calendar's days: Calendar <-> Vision
  let lastCalTap = 0, lastFlip = 0;
  function flipCalendar() {
    const t = performance.now();
    if (t - lastFlip < 700) return;
    lastFlip = t;
    setTimeout(() => { const b = $(calVis ? '#nav [data-nav=calendar]' : '#nav [data-nav=vision]'); if (b) b.click(); toast(calVis ? 'Vision' : 'Calendar'); }, 30);
  }
  const onCalDays = (e) => !!(e.target.closest && e.target.closest('#c-grid')) && $('#s-calendar').classList.contains('on');
  document.addEventListener('pointerup', (e) => {
    if (!onCalDays(e)) { lastCalTap = 0; return; }
    const now = e.timeStamp;
    if (lastCalTap && now - lastCalTap < 500) { lastCalTap = 0; flipCalendar(); return; }
    lastCalTap = now;
  }, true);
  document.addEventListener('dblclick', (e) => { if (onCalDays(e)) flipCalendar(); }, true);
  function openPlan(from, at) {
    // goals open on the year; in December, on next year when that is where the yearly goals are
    const td = today(), G = goalsMap(), y = Number(td.slice(0, 4)), has = (yy) => (G['y:' + yy] || []).length > 0;
    const yy = td.slice(5, 7) === '12' && !has(y) && has(y + 1) ? y + 1 : y;
    plan = { view: 'year', at: yy === y ? td : yy + '-01-01' };
    planTrail.length = 0; goalFilter = goalMenu = null;
    goalEdit = null;
    show('plan');
    scrollPlanTop();
  }
  /** Is day k inside the period the plan is showing? */
  function planHas(k) {
    if (plan.view === 'all') return true;
    if (plan.view === 'vision') return plan.at.slice(0, 4) === k.slice(0, 4);
    const a = plan.at;
    if (plan.view === 'day') return a === k;
    if (plan.view === 'week') return weekStart(a) === weekStart(k);
    if (plan.view === 'month') return a.slice(0, 7) === k.slice(0, 7);
    return a.slice(0, 4) === k.slice(0, 4);
  }
  function planView(v) {
    const td = today();
    if (plan.view === v) { if (!planHas(td)) { planStep(); plan.at = td; goalEdit = null; renderPlan(); scrollPlanTop(); } return; }
    planStep();
    if (planHas(td)) plan.at = td;
    // the vision board opens on the year that has year goals: in December that may be next year
    if (v === 'vision') vbZ = 1;
    if (v === 'vision') { const y = Number(plan.at.slice(0, 4)), G = goalsMap(); const has = (n) => (G['y:' + n] || []).length || spanGoals(String(n)).some((x) => x.g.vb); if (!has(y) && has(y + 1)) plan.at = (y + 1) + '-01-01'; }
    plan.view = v;
    goalEdit = null;
    renderPlan();
  }
  function planShift(n) {
    if (plan.view === 'all') return;
    if (plan.view === 'vision') { plan.at = (Number(plan.at.slice(0, 4)) + n) + '-01-01'; renderPlan(); scrollPlanTop(); return; }
    const p = parse(plan.at), td = today();
    if (plan.view === 'day') plan.at = addDays(plan.at, n);
    else if (plan.view === 'week') plan.at = addDays(weekStart(plan.at), 7 * n);
    else if (plan.view === 'month') plan.at = ymd(new Date(p.getFullYear(), p.getMonth() + n, 1));
    else plan.at = (p.getFullYear() + n) + '-01-01';
    if (planHas(td)) plan.at = td;
    goalEdit = null;
    renderPlan();
    scrollPlanTop();
  }
  // ---------- goals: several per day, week, month or year; reminders count toward them like checklist steps ----------
  // S.settings.goals = { 'w:2026-12-13': [{ id, t: 'Finish Kinyua tasks', done, links: [taskId, …] }], … }
  let goalUp = new Set(); // bigger goals ticked while a new goal is being typed
  function startGoalEdit() {
    if (plan.view === 'all') { startAllGoal(null); return; }
    goalEdit = planKey() + '|new';
    goalUp = new Set();
    renderPlan();
    const inp = $('#p-goalin');
    
  }
  /** Old day and week goals are let go after a year so the list stays small. */
  function pruneGoals(G) {
    const cut = addDays(today(), -400);
    Object.keys(G).forEach((k) => { if ((/^[dw]:/.test(k) && k.slice(2) < cut) || !(G[k] || []).length) delete G[k]; });
    const ids = new Set(Object.values(G).flatMap((l) => l.map((g) => g.id)));
    Object.values(G).forEach((l) => l.forEach((g) => { if (g.up && g.up.some((id) => !ids.has(id))) g.up = g.up.filter((id) => ids.has(id)); }));
  }
  /** Changes the goals with fn(copy), then saves and redraws. */
  function editGoals(fn) {
    const G = {};
    Object.entries(goalsMap()).forEach(([k, list]) => { G[k] = list.map((g) => Object.assign({}, g, { links: (g.links || []).slice(), up: (g.up || []).slice() })); });
    const out = fn(G);
    pruneGoals(G);
    S.settings.goals = G;
    save();
    if (cur === 'plan' || base === 'plan') renderPlan();
    else if (cur === 'calendar') renderCalendar();
    if ($('#allsheet').classList.contains('on')) renderAllGoals(); // See all changes the moment you delete
    if ($('#goalsheet').classList.contains('on')) renderGoalSheet();
    return out;
  }
  /** A new weekly goal becomes a reminder every day of its week; a new milestone, one every week of its month(s).
      The milestone's can be made daily from the toast: only when the person says so. */
  function goalReminder(key, id) {
    const f = findGoal(id);
    if (!f || !/^[wms]/.test(key) || f.g.vb) return;
    const [a, b] = goalPeriod(key), td = today(), start = a < td ? td : a;
    if (start > b) return;
    const week = key[0] === 'w', t = { id: uid(), title: f.g.t, date: start, time: null, remind: null, repeat: week ? 'daily' : 'weekly', until: b, notes: '', done: false, doneDates: [], skipDates: [], created: Date.now(), star: true };
    S.tasks.push(t);
    if (week) f.g.links = (f.g.links || []).concat(t.id); // the week's goal is done when its days are
    save(); renderAll();
    if (week) toast('Daily until ' + shortDate(b));
    else toast('Weekly until ' + shortDate(b), false, { label: 'Daily', fn: () => { const x = findTask(t.id); if (x) { x.repeat = 'daily'; save(); renderAll(); toast('Daily until ' + shortDate(b)); } } });
  }
  /** Right after a milestone is made: would you like weekly goals for it? */
  let askFor = null;
  function askWeekly(id) {
    const f = findGoal(id);
    if (!f) return;
    askFor = id;
    $('#aw-title').textContent = 'Plan weeks to reach “' + f.g.t + '”?';
    $('#askweek').classList.add('on');
  }
  function closeAsk() { $('#askweek').classList.remove('on'); askFor = null; }
  function startWeekGoal() {
    const f = askFor && findGoal(askFor);
    closeAsk();
    if (!f) return;
    openWeekSheet(f.g.id); return;
    const [a, b] = goalPeriod(f.key), td = today(), day = td >= a && td <= b ? td : a < td ? td : a;
    closeVision();
    if (cur !== 'plan') show('plan');
    planStep(); plan.view = 'week'; plan.at = day; goalFilter = null;
    goalEdit = 'w:' + weekStart(day) + '|new'; goalUp = new Set([f.g.id]);
    renderPlan(); scrollPlanTop();
    
  }
  /** Add a weekly goal to a milestone: what, which week, which days. Saving as it opens fills the week with daily reminders. */
  let wkS = null; // { ms, weeks: Set, dows: Set of weekday numbers }
  function wkWeeks(ms) {
    const [a, b] = goalPeriod(ms.key), td = today(), out = [];
    for (let s = weekStart(a); s <= b; s = addDays(s, 7)) if (addDays(s, 6) >= td) out.push(s);
    return out;
  }
  const wkDaysOf = (s) => { const td = today(), out = []; for (let i = 0; i < 7; i++) { const k = addDays(s, i); if (k >= td) out.push(k); } return out; };
  /** The days to remind on: each picked weekday in each picked week, from today on. */
  const wkPicked = () => [...wkS.days.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([w, set]) => ({ w, days: [...set].sort() })).filter((x) => x.days.length);
  let moS = null; // { y, months: [], vis: id|null }
  /** A month's months, picked again (its name, weeks and reminders stay). */
  function openMonthsChange(id) {
    const f = findGoal(id); if (!f || !isMilestone(f)) return;
    moS = { y: monthsOf(f.key)[0].slice(0, 4), months: monthsOf(f.key).slice(), vis: null, move: id };
    $('#mosheet .wkl').textContent = f.g.t;
    renderMonthSheet(); $('#mosheet').classList.add('on');
    $('#mo-in').value = f.g.t;
  }
  function openMonthSheet(y) {
    const tm = today().slice(0, 7);
    moS = { y, months: [], vis: null };
    $('#mosheet .wkl').textContent = 'New month';
    renderMonthSheet(); $('#mosheet').classList.add('on');
    const i = $('#mo-in'); if (i) { i.value = ''; }
    $('#mo-save').textContent = 'Save';
    if (y + '-12' < tm) toast('That year has passed');
  }
  function closeMonthSheet() { $('#mosheet').classList.remove('on'); moS = null; }
  function renderMonthSheet() {
    const tm = today().slice(0, 7), ms = [];
    if (moS.move) { // changing months: from its first month (or now) for a year, across the new year if it needs to
      const first = [...moS.months].sort()[0], from = first < tm ? first : tm, last = [...moS.months].sort().slice(-1)[0];
      for (let m = from, n = 0; n < 12 || m <= last; m = addDays(m + '-01', 32).slice(0, 7), n++) ms.push(m);
    } else for (let m = moS.y + '-01'; m <= moS.y + '-12'; m = addDays(m + '-01', 32).slice(0, 7)) if (m >= tm) ms.push(m);
    const yrs = new Set(ms.map((m) => m.slice(0, 4))).size > 1;
    $('#mo-months').innerHTML = ms.map((m) => `<button type="button" class="${moS.months.includes(m) ? 'on' : ''}" data-mom="${m}">${MON3(Number(m.slice(5)) - 1)}${yrs && (m.slice(5) === '01' || m === ms[0]) ? ` <small>${m.slice(0, 4)}</small>` : ''}</button>`).join('') || '<p class="vnone">This year has passed.</p>';
    const vis = moS.move ? [] : visList('y:' + moS.y);
    $('#mosheet').classList.toggle('mvonly', !!moS.move); // changing months: only the months to tap
    $('#mo-visl').hidden = $('#mo-vis').hidden = !vis.length;
    const cv = vis.find((v) => v.g.id === moS.vis);
    $('#mo-visl').innerHTML = `Helps achieve vision${moS.edit ? '' : ' <button type="button" class="mochg" id="mo-chg">Change</button>'}`;
    $('#mo-vis').innerHTML = moS.edit ? `<select id="mo-vsel" class="pick wide" aria-label="Helps achieve vision"><option value="">No vision</option>${vis.map((v) => `<option value="${esc(v.g.id)}"${moS.vis === v.g.id ? ' selected' : ''}>${esc(v.g.t)}</option>`).join('')}</select>` : `<p class="movtxt">${cv ? esc(cv.g.t) : 'No vision'}</p>`;
    { const sel = $('#mo-vsel'); if (sel) sel.onchange = (e) => { moS.vis = e.target.value || null; }; }
  }
  function saveMonthSheet() {
    if (moS && moS.move) { // the same month, now over the months picked
      if (!moS.months.length) { toast('Tap at least one month'); return; }
      const f = findGoal(moS.move), m = [...moS.months].sort(), k = m.length === 1 ? 'm:' + m[0] : 's:' + m.join(',');
      closeMonthSheet();
      if (!f || f.key === k) return;
      editGoals((G) => { const g = (G[f.key] || []).find((x) => x.id === f.g.id); if (!g) return; G[f.key] = G[f.key].filter((x) => x.id !== g.id); G[k] = (G[k] || []).concat([g]); });
      if (goalOpen) renderGoalSheet();
      toast('Now ' + goalKeyLabel(k).replace(/ \d{4}$/, ''));
      return;
    }
    const v = ($('#mo-in').value || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!v) { toast('Give it a name'); return; }
    if (!moS.months.length) { toast('Tap the month it’s for'); return; }
    const m = [...moS.months].sort(), k = m.length === 1 ? 'm:' + m[0] : 's:' + m.join(','), id = 'g' + uid().slice(1), up = moS.vis ? [moS.vis] : [];
    closeMonthSheet();
    editGoals((G) => { G[k] = (G[k] || []).concat([{ id, t: v, done: false, links: [], up }]); });
    if ($('#allsheet').classList.contains('on')) renderAllGoals(); else if (cur === 'plan') { goalFilter = id; renderPlan(); } else if (cur === 'calendar') renderCalendar();
    openWeekSheet(id);
  }
  /** A week of reminders that belongs to no month: picked from the next three months. */
  function openFreeWeek(y) {
    const tm = today().slice(0, 7), m0 = y && y + '-01' > tm ? y + '-01' : tm, m1 = addDays(m0 + '-01', 32).slice(0, 7), m2 = addDays(m1 + '-01', 32).slice(0, 7);
    wkS = { ms: null, free: { key: 's:' + [m0, m1, m2].join(','), g: { id: null, t: '' } }, days: new Map() };
    renderWeekSheet();
    $('#wksheet').classList.add('on');
    const i = $('#wk-what'); if (i) { i.value = ''; }
  }
  const wkMs = () => (wkS && wkS.free) || (wkS && findGoal(wkS.ms));
  function openWeekSheet(msId) {
    const ms = findGoal(msId);
    if (!ms) return;
    if (!wkWeeks(ms).length) { toast('That month is over'); return; }
    wkS = { ms: msId, days: new Map() }; // picked week -> its picked days
    renderWeekSheet();
    $('#wksheet').classList.add('on');
    const i = $('#wk-what'); if (i) { i.value = ''; }
  }
  function closeWeekSheet() { $('#wksheet').classList.remove('on'); wkS = null; }
  function renderWeekSheet() {
    const ms = wkMs();
    if (!ms) { closeWeekSheet(); return; }
    const td = today(), ts = weekStart(td), weeks = wkWeeks(ms);
    // the same names as the month page: First week, Second week … Last week; the month is named only when the milestone spans several
    const [pa, pb] = goalPeriod(ms.key), many = monthsOf(ms.key).length > 1;
    const wfrom = (s) => (s < pa ? pa : s), wto = (s) => (addDays(s, 6) > pb ? pb : addDays(s, 6));
    $('#wk-for').innerHTML = wkS.free ? 'A week of reminders' : msNum(ms) + esc(ms.g.t);
    $('#wksheet').classList.toggle('free', !!wkS.free);
    const months_ = [...new Set(weeks.map((w) => (w < pa ? pa : w).slice(0, 7)))];
    $('#wk-wl').textContent = 'Select a week to set daily reminders';
    // one tap makes the milestone itself the weekly goal
    $('#wk-what').placeholder = wkS.free ? 'What will you do?' : ms.g.t + ' (change optional)'; // left empty, the week takes the month's name
    { const st = $('#wk-star'); if (st && !st.innerHTML) st.innerHTML = ICON_STAR; }
    const ORD = ['1st', '2nd', '3rd', '4th', '5th', '6th'];
    const wname = (s) => {
      const k = wfrom(s), m = k.slice(0, 7), i = Math.round((parse(s) - parse(weekStart(m + '-01'))) / 864e5 / 7);
      return String(i + 1);
    };
    const wdays = (s) => { const a = parse(wfrom(s)), b = parse(wto(s)); return a.getDate() === b.getDate() ? String(a.getDate()) : a.getDate() + '–' + b.getDate(); };
    // the weeks sit side by side, four to a row, so a month shows at once; a milestone over several months shows each month's weeks under its name
    const chip = (s) => { const on = wkS.weeks.has(s); return `<button type="button" class="${on ? 'on' : ''}" data-wkweek="${s}" aria-pressed="${on}" aria-label="${wname(s)} week, ${wdays(s)}"><b>${wname(s)}</b><small>${wdays(s)}</small></button>`; };
    // each month as a small calendar; a row of days is a week, tap it to pick it
    const can = new Set(weeks), mons = [...new Set(weeks.flatMap((w) => [wfrom(w).slice(0, 7), wto(w).slice(0, 7)]))].filter((m) => m >= pa.slice(0, 7) && m <= pb.slice(0, 7)).sort();
    $('#wk-weeks').innerHTML = mons.map((m) => {
      const end = monthEnd(m); let rows = '';
      for (let w = weekStart(m + '-01'); w <= end; w = addDays(w, 7)) {
        const ok = can.has(w), sel = wkS.days.get(w), on = !!sel;
        const cells = [0, 1, 2, 3, 4, 5, 6].map((d) => { const k = addDays(w, d), cls = k.slice(0, 7) !== m ? 'o' : k < td ? 'p' : '', n = Number(k.slice(8));
          if (!ok || k < td) return `<span class="${cls}">${n}</span>`;
          return on ? `<button type="button" class="wd ${cls}${sel.has(k) ? ' on' : ''}" data-wkd="${k}" data-wkw="${w}" aria-pressed="${sel.has(k)}" aria-label="${esc(shortDate(k))}">${n}</button>`
            : `<button type="button" class="wd ${cls}" data-wkweek="${w}" aria-label="Pick the week of ${esc(shortDate(w))}">${n}</button>`; }).join('');
        rows += `<div class="wkr${on ? ' on' : ''}${ok ? '' : ' off'}">${cells}</div>`;
      }
      return `<div class="wkcal"><small class="wkm">${MON[Number(m.slice(5)) - 1]}</small><div class="wkdw">${'SMTWTFS'.split('').map((c) => `<span>${c}</span>`).join('')}</div>${rows}</div>`;
    }).join('');
    const picked = [...wkS.days.keys()];
    $('#wk-dl').hidden = $('#wk-days').hidden = true;
    const n = picked.length ? wkPicked().reduce((a, x) => a + x.days.length, 0) : 0;
    $('#wk-save').textContent = !picked.length ? 'Pick a week' : !n ? 'Pick a day' : 'Remind me on ' + n + (n === 1 ? ' day' : ' days');
    $('#wk-save').disabled = !n;
  }
  function saveWeekSheet() {
    const ms = wkMs(), v = (($('#wk-what').value || '').replace(/\s+/g, ' ').trim() || (ms ? ms.g.t : '')).slice(0, 120);
    if (!v) { toast('Give it a name'); return; }
    const plan_ = ms ? wkPicked() : [];
    if (!plan_.length) return;
    let total = 0, last = '';
    const adds = plan_.map(({ w, days }) => {
      const ids = [], all = days.length === wkDaysOf(w).length && days.length > 1;
      const mk = (date, rep) => { const t = { id: uid(), title: v, date, time: '10:00', remind: Number(S.settings.defaultRemind) || 0, repeat: rep ? 'daily' : null, notes: '', done: false, doneDates: [], skipDates: [], created: Date.now(), star: true }; if (rep) t.until = days[days.length - 1]; S.tasks.push(t); ids.push(t.id); };
      if (all) mk(days[0], true); else days.forEach((d) => mk(d, false));
      total += days.length; last = days[days.length - 1];
      return { key: 'w:' + w, g: { id: 'g' + uid().slice(1), t: v, done: false, links: ids, up: ms.g.id ? [ms.g.id] : [] } };
    });
    closeWeekSheet();
    editGoals((G) => { adds.forEach(({ key, g }) => { G[key] = (G[key] || []).concat([g]); }); });
    toast(total + (total === 1 ? ' day' : ' days') + ' until ' + shortDate(last));
    if ($('#allsheet').classList.contains('on')) renderAllGoals();
  }
  function saveGoal() {
    const inp = $('#p-goalin');
    if (!inp || !goalEdit) return;
    const [key, which] = goalEdit.split('|'), v = inp.value.replace(/\s+/g, ' ').trim().slice(0, 120);
    goalEdit = null;
    if (!v) { renderPlan(); return; }
    if (which !== 'new') {
      editGoals((G) => { const g = (G[key] || []).find((x) => x.id === which); if (g) { g.t = v; g.up = [...goalUp]; } });
      toast(KindOf(key) + ' saved');
      return;
    }
    const nid = 'g' + uid().slice(1);
    editGoals((G) => { G[key] = (G[key] || []).concat([{ id: nid, t: v, done: false, links: [], up: [...goalUp] }]); });
    goalReminder(key, nid);
    if (/^[ms]/.test(key)) askWeekly(nid);
    if (key[0] === 'y' && cur === 'plan') { goalFilter = nid; renderPlan(); toast('Vision added. Now add its first month'); }
  }
  function findGoal(id) {
    for (const [key, list] of Object.entries(goalsMap())) { const g = list.find((x) => x.id === id); if (g) return { key, g }; }
    return null;
  }
  /** The first and last day of a goal's period. */
  function goalPeriod(key) {
    const v = key.slice(2);
    if (key[0] === 'd') return [v, v];
    if (key[0] === 'w') return [v, addDays(v, 6)];
    if (key[0] === 'm') return [v + '-01', monthEnd(v)];
    if (key[0] === 's') { const m = v.split(','); return [m[0] + '-01', monthEnd(m[m.length - 1])]; }
    return [v + '-01-01', v + '-12-31'];
  }
  function goalKeyLabel(key) {
    const td = today(), v = key.slice(2), nowY = String(new Date().getFullYear());
    if (key[0] === 'd') return v === td ? 'Today' : v === addDays(td, 1) ? 'Tomorrow' : shortDate(v);
    if (key[0] === 'w') { // the month page's names: Second week of Jan; a week that crosses into a new month is that month's first
      const m = addDays(v, 6).slice(0, 7), i = Math.round((parse(v) - parse(weekStart(m + '-01'))) / 864e5 / 7);
      return 'Week ' + (i + 1) + ' · ' + MON3(Number(m.slice(5)) - 1) + (m.slice(0, 4) !== nowY ? ' ' + m.slice(0, 4) : ''); }
    if (key[0] === 's') {
      const ms = v.split(','), nm = (m) => MON3(Number(m.slice(5)) - 1), no = (m) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5)), end = ms[ms.length - 1];
      const run = ms.every((m, i) => !i || no(m) === no(ms[i - 1]) + 1);
      return (run ? nm(ms[0]) + ' – ' + nm(end) : ms.map(nm).join(', ')) + (end.slice(0, 4) !== nowY ? ' ' + end.slice(0, 4) : '');
    }
    if (key[0] === 'm') { const p = parse(v + '-01'); return MON[p.getMonth()] + (v.slice(0, 4) !== nowY ? ' ' + v.slice(0, 4) : ''); }
    return v;
  }
  /** A goal's steps: each linked reminder once, or each day a repeating one happens in the goal's period. */
  function goalItems(key, g) {
    const [a, b] = goalPeriod(key), out = [];
    (g.links || []).forEach((id) => {
      const t = findTask(id);
      if (!t) return;
      if (!t.repeat) { out.push({ t, k: t.date }); return; }
      for (let k = a < t.date ? t.date : a; k <= b; k = addDays(k, 1)) if (occurs(t, k) && inGoal(key, k)) out.push({ t, k });
    });
    return out.sort((x, y) => (x.k + (x.t.time || '99:99')).localeCompare(y.k + (y.t.time || '99:99')));
  }
  /** The one rule: reminders finish weekly and monthly goals, and those finish the big ones (a year, or several months).
      A big goal is never ticked by hand and never holds reminders itself. */
  const byGoals = (key) => /^[ys]/.test(key);
  const countText = (key, c) => `${c.done} of ${c.total} ${byGoals(key) ? (key[0] === 'y' ? 'month' : 'week') + (c.total === 1 ? '' : 's') + ' reached' : 'done'}`;
  const NEEDS = 'Add a month to reach it', needs = (key, g) => (key[0] === 's' && !g.vb ? 'Add a week to reach it' : NEEDS);
  function goalCount(key, g) {
    const it = byGoals(key) ? [] : goalItems(key, g), kids = smallerGoals(key, g.id);
    return { total: it.length + kids.length, done: it.filter((x) => isDone(x.t, x.k)).length + kids.filter((x) => goalIsDone(x.key, x.g)).length };
  }
  /** Done when every linked reminder is done; a goal with none is ticked by hand. */
  function goalIsDone(key, g) { const c = goalCount(key, g); return c.total ? c.done === c.total : !byGoals(key) && !!g.done; }
  function doneGoalIds() {
    const s = new Set();
    Object.entries(goalsMap()).forEach(([key, list]) => list.forEach((g) => { if (goalIsDone(key, g)) s.add(g.id); }));
    return s;
  }
  const helps = (g) => { const up = topNames([g]); return up ? `<span class="ghelp">For ${esc(up)}</span>` : ''; };
  const ICON_PEN = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"/></svg>';
  /** Every reminder for a goal, its own and those of the smaller goals that feed it; a repeating one shows once. */
  function goalAllItems(key, g) {
    const rows = [], seen = new Set();
    const walk = (k0, g0, via, deep) => {
      const reps = new Map();
      goalItems(k0, g0).forEach(({ t, k }) => {
        if (t.repeat) { const r = reps.get(t.id) || { t, k, rep: true, via, n: 0, d: 0 }; r.n++; if (isDone(t, k)) r.d++; reps.set(t.id, r); return; }
        if (seen.has(t.id + k)) return;
        seen.add(t.id + k);
        rows.push({ t, k, via });
      });
      reps.forEach((r) => { if (!seen.has(r.t.id)) { seen.add(r.t.id); rows.push(r); } });
      if (deep < 4) smallerGoals(k0, g0.id).forEach((x) => walk(x.key, x.g, x.g.t, deep + 1));
    };
    walk(key, g, '', 0);
    return rows.sort((x, y) => (x.k + (x.t.time || '99:99')).localeCompare(y.k + (y.t.time || '99:99')));
  }
  function goalItemsHtml(key, g) {
    const rows = goalAllItems(key, g), MAX = 15;
    if (!rows.length) return `<div class="gitems"><p class="gnone">No reminders yet. Hold a reminder below to add it to this week.</p></div>`;
    const html = rows.slice(0, MAX).map((r) => {
      const via = r.via ? ` · <span class="gvia">${esc(r.via)}</span>` : '';
      if (r.rep) return `<button type="button" class="gitem rep${r.d === r.n ? ' done' : ''}" data-goal="${esc(g.id)}"><span class="sbox">${r.d === r.n ? ICON_CHECK : ''}</span><span class="gi"><span class="gi-t">${esc(stripLinks(r.t.title) || r.t.title)}</span><small>Repeats · ${r.d} of ${r.n} done${via}</small></span></button>`;
      const d = isDone(r.t, r.k), when = shortDate(r.k) + (r.t.time ? ' · ' + fmt12full(r.t.time) : '');
      return `<button type="button" class="gitem${d ? ' done' : ''}" data-gtick="${esc(r.t.id)}" data-day="${r.k}" role="checkbox" aria-checked="${d}"><span class="sbox">${d ? ICON_CHECK : ''}</span><span class="gi"><span class="gi-t">${esc(stripLinks(r.t.title) || r.t.title)}</span><small>${esc(when)}${via}</small></span></button>`;
    }).join('');
    return `<div class="gitems">${html}${rows.length > MAX ? `<p class="gnone">and ${rows.length - MAX} more</p>` : ''}</div>`;
  }
  function goalFormHtml(key, g) {
    const ups = biggerGoals(key);
    const ms = /^[ms]/.test(key), own0 = key[0];
    return `<div class="gedit"><input id="p-goalin" aria-label="Name" maxlength="120" placeholder="${ms ? 'What will you achieve?' : own0 === 'y' ? 'What’s your vision for the year?' : 'What will you do this week?'}" enterkeyhint="done" autocomplete="off"${g ? ` value="${esc(g.t)}"` : ''}>
        ${ups.length ? `<div class="ups"><small class="upl">Helps achieve</small>${upRows(ups, (id) => goalUp.has(id), 'data-gnewup')}</div>` : ''}
        <div class="gacts"><button id="p-goalcancel">Cancel</button><button class="gsave" id="p-goalsave">${g ? 'Save' : 'Save'}</button></div></div>`;
  }
  function goalsHtml(h) {
    const own = planKey(), list = pageGoals();
    if (plan.view === 'month') list.sort((a, b) => (msNo(a) || 99) - (msNo(b) || 99)); // milestones in their number order
    let out = own[0] === 'y' ? '<div class="ysech"><p class="ysec">Visions <span>· for the year</span></p><button type="button" class="allg" data-allgoals="1" aria-label="See all visions, months and weeks">See all</button></div>' : '';
    if (own[0] === 'y' && !list.some(({ key, g }) => goalEdit === key + '|' + g.id)) {
      const fg = goalFilter && findGoal(goalFilter), lit = !!fg && list.some(({ g }) => g.id === goalFilter || goalsAbove(fg.g).has(g.id));
      out += `<div class="kchart kyear${lit ? ' lit' : ''}">${list.map(({ g }) => visBlock({ key: own, g }, own.slice(2), true)).join('')}</div>`;
      if (goalEdit === own + '|new') out += `<div class="kchart kyear"><div class="kv knew"><div class="kvrow"><span class="kvs kvno" aria-hidden="true">${list.length + 1}</span><span class="kvt"><span class="kl">My vision ${list.length + 1} for ${own.slice(2)}</span><input id="p-goalin" class="kvin" aria-label="Vision ${list.length + 1}" maxlength="120" placeholder="Name your vision" enterkeyhint="done" autocomplete="off"></span></div><div class="gacts"><button id="p-goalcancel">Cancel</button><button class="gsave" id="p-goalsave">Add vision</button></div></div></div>`;
      else if (goalPeriod(own)[1] >= today()) out += `<button class="gset${list.length ? ' slim' : ''}" id="p-goaladd">${list.length ? '+ Add another vision' : '+ Add a vision'}</button>`;
      return `<div class="glist${lit ? ' lit' : ''}">${out}</div>`;
    }
    list.forEach(({ key, g }) => {
      if (goalEdit === key + '|' + g.id) { out += goalFormHtml(key, g); return; }
      const c = goalCount(key, g), done = goalIsDone(key, g);
      const mile = /^[ms]/.test(key) && !g.vb, wks = mile ? smallerGoals(key, g.id).filter((x) => x.key[0] === 'w').sort((x, y) => x.key.localeCompare(y.key)) : [];
      const vms = (key[0] === 'y' || g.vb) ? smallerGoals(key, g.id).filter(isMilestone).sort((a, b) => (msNo(a) || 99) - (msNo(b) || 99)) : [];
      const msLines = vms.length ? `<span class="gwl vml">${vms.map((x) => `<span class="gwb${goalIsDone(x.key, x.g) ? ' done' : ''}" data-msopen="${esc(monthsOf(x.key)[0])}" role="button" tabindex="0" aria-label="Open ${esc(x.g.t)} in its month">${msNum(x)}<span>${esc(x.g.t)}</span><small>${esc(goalKeyLabel(x.key))}</small></span>`).join('')}</span>` : '';
      const meta = wks.length
        ? `<span class="gwl">${wks.map((x) => `<span class="gwb${goalIsDone(x.key, x.g) ? ' done' : ''}${goalFilter === x.g.id ? ' on' : wks.some((z) => z.g.id === goalFilter) ? ' off' : ''}" data-wkfocus="${esc(x.g.id)}" role="button" tabindex="0" aria-label="Show the days for ${esc(x.g.t)}">${layerNum(x)}<span>${esc(x.g.t)}</span></span>`).join('')}</span>`
        : c.total
        ? `<span class="meta"><span class="mi">${ICON_LIST}${countText(key, c)}</span></span>`
        : `<span class="ghint">${byGoals(key) ? (done ? '' : needs(key, g)) : plan.view === 'week' ? 'Hold a reminder to add it' : /^[ms]/.test(key) ? 'Add a week to reach it' : 'Add reminders from Day or Week'}</span>`;
      const right = c.total
        ? `<button class="gchk" data-goal="${esc(g.id)}" aria-label="Open goal: ${c.done} of ${c.total} done"><span class="ringwrap">${done ? `<span class="gdone">${ICON_CHECK}</span>` : ringSvg(c.done, c.total)}</span></button>`
        : byGoals(key) && !done ? `<button class="gchk gplus" data-gaddto="${esc(g.id)}" aria-label="${key[0] === 'y' || g.vb ? 'Add a month for' : 'Add a week for'} ${esc(g.t)}">${ICON_ADD}</button>`
        : `<button class="gchk" data-goaldone="${esc(g.id)}" role="checkbox" aria-checked="${done}" aria-label="${KindOf(key, g)} reached"><span>${done ? ICON_CHECK : ''}</span></button>`;
      const on = goalFilter === g.id || wks.some((z) => z.g.id === goalFilter);
      out += `<div class="gcard${done ? ' done' : ''}${on ? ' on' : goalFilter ? ' mut' : ''}${goalMenu === g.id ? ' menu' : ''}"><button class="gtext" data-gfocus="${esc(g.id)}" aria-pressed="${on}" aria-label="Highlight the reminders for: ${esc(g.t)}"><span class="gname">${layerNum({ key, g })}${esc(g.t)} <i class="gfor">(${esc(goalKeyLabel(key))})</i></span>${meta}${msLines}${mile && plan.view === 'month' ? '' : helps(g)}</button><button class="gdots" data-gdots="${esc(g.id)}" aria-label="More for ${esc(g.t)}" aria-haspopup="true" aria-expanded="${goalMenu === g.id}">${ICON_DOTS}</button>${right}${goalMenu === g.id ? `<div class="gpop" role="menu">${/^[ms]/.test(key) && !g.vb ? `<button role="menuitem" data-gwk="${esc(g.id)}">Add a week</button>` : ''}<button role="menuitem" data-goal="${esc(g.id)}">Edit</button><button role="menuitem" class="danger" data-gdel="${esc(g.id)}">Delete</button></div>` : ''}</div>`;
    });
    if (goalEdit === own + '|new') out += goalFormHtml(own, null);
    else if (goalPeriod(own)[1] >= today()) out += plan.view === 'month' ? `<button class="gset" id="p-goaladd">${list.length ? '+ Add another month' : '+ Add a month'}</button>` : `<button class="gset${list.length ? ' slim' : ''}" id="p-goaladd">${own[0] === 'y' ? (list.length ? '+ Add another vision' : '+ Add a vision') : list.length ? '+ Add another week' : '+ Add a week'}</button>`;
    return `<div class="glist">${out}</div>`;
  }
  /** The goals a reminder counts toward on day k (a repeating one only counts inside the goal's period). */
  function goalsOfTask(t, k) {
    const out = [];
    Object.entries(goalsMap()).forEach(([key, list]) => list.forEach((g) => {
      if (!(g.links || []).includes(t.id)) return;
      if (t.repeat && !inGoal(key, k)) return;
      out.push({ key, g });
    }));
    return out.sort((x, y) => goalRank(x.key) - goalRank(y.key));
  }
  const goalFlag = (t, k) => (goalsOfTask(t, k).length ? `<span class="gflag" title="Helps a goal">${ICON_FLAG}</span>` : '');
  /** The biggest goals above these ones, by name: "Container shop". Nothing for a goal with nothing above it. */
  function topNames(goals) {
    const top = new Map();
    goals.forEach((g) => goalsAbove(g).forEach((p, id) => { if (!goalsAbove(p.g).size) top.set(id, p.g.t); }));
    return [...top.values()].join(', ');
  }
  /** What a reminder is for, quietly: its month goal "Pay lawyer (December)", or its vision "Vivara Genesis (vision)". */
  function forLine(t, k) {
    const seen = new Map();
    goalsOfTask(t, k).forEach((x) => {
      const chain = [x].concat([...goalsAbove(x.g).values()]);
      const mo = chain.find((c) => /^[ms]/.test(c.key) && !c.g.vb), vi = chain.find((c) => c.key[0] === 'y' || c.g.vb);
      if (mo) seen.set(mo.g.id, mo.g.t + ' (' + goalKeyLabel(mo.key).replace(/ \d{4}$/, '') + ')'); else if (vi) seen.set(vi.g.id, vi.g.t + ' (vision)');
    });
    return [...seen.values()].join(', ');
  }
  /** The same, marked up: a month in italics, a vision in its blue. */
  function forLineHtml(t, k) {
    const seen = new Map();
    goalsOfTask(t, k).forEach((x) => {
      const chain = [x].concat([...goalsAbove(x.g).values()]);
      const mo = chain.find((c) => /^[ms]/.test(c.key) && !c.g.vb), vi = chain.find((c) => c.key[0] === 'y' || c.g.vb);
      if (mo) seen.set(mo.g.id, `<i class="lmo">${esc(mo.g.t)} (${esc(goalKeyLabel(mo.key).replace(/ \d{4}$/, ''))})</i>`); else if (vi) seen.set(vi.g.id, `<b class="lvi">${esc(vi.g.t)}</b> (vision)`);
    });
    return [...seen.values()].join(', ');
  }
  /** What a reminder is for, in words: the biggest goal it helps. */
  function forGoals(t, k) {
    const names = new Set();
    goalsOfTask(t, k).forEach((x) => (topNames([x.g]) || x.g.t).split('\n').forEach((n) => names.add(n)));
    return [...names].join(', ');
  }

  // small goals feed bigger ones: g.up holds the ids of the bigger goals this one helps
  const goalRank = (key) => 'dwmsy'.indexOf(key[0]);
  const spanMonths = (key) => key.slice(2).split(',');
  /** Is day k inside the goal's period? A goal for January and March doesn't cover February. */
  const inGoal = (key, k) => { if (key[0] === 's') return spanMonths(key).includes(k.slice(0, 7)); const [a, b] = goalPeriod(key); return k >= a && k <= b; };
  const overlaps = (k1, k2) => {
    const parts = (key) => (key[0] === 's' ? spanMonths(key).map((m) => [m + '-01', monthEnd(m)]) : [goalPeriod(key)]);
    return parts(k1).some(([a, b]) => parts(k2).some(([c, d]) => c <= b && d >= a));
  };
  /** Goals over several months that touch a month ("2027-01") or a year ("2027"). */
  function spanGoals(period) {
    const out = [];
    Object.entries(goalsMap()).forEach(([key, list]) => { if (key[0] === 's' && spanMonths(key).some((m) => m.startsWith(period))) list.forEach((g) => out.push({ key, g })); });
    return out.sort((x, y) => x.key.localeCompare(y.key));
  }
  /** The goals at the top of the page: the period's own, plus goals over several months in Month and Year. */
  function pageGoals() {
    const key = planKey();
    return (goalsMap()[key] || []).map((g) => ({ key, g })).concat(/^[my]/.test(key) ? spanGoals(key.slice(2)).filter((x) => !(key[0] === 'y' && isMilestone(x))) : []); // the year lists only visions; every milestone lives in its months
  }
  /** Bigger goals whose period overlaps this one: a day's goal can help a week, month or year goal, and so on. */
  function biggerGoals(key) {
    const out = [];
    Object.entries(goalsMap()).forEach(([k2, list]) => { if (goalRank(k2) > goalRank(key) && overlaps(key, k2)) list.forEach((g) => out.push({ key: k2, g })); });
    return out.sort((x, y) => goalRank(x.key) - goalRank(y.key) || x.key.localeCompare(y.key));
  }
  function smallerGoals(key, id) {
    const out = [];
    Object.entries(goalsMap()).forEach(([k2, list]) => { if (goalRank(k2) < goalRank(key)) list.forEach((g) => { if ((g.up || []).includes(id)) out.push({ key: k2, g }); }); });
    return out.sort((x, y) => goalPeriod(x.key)[0].localeCompare(goalPeriod(y.key)[0]));
  }
  const KIND = { d: 'Daily goal', w: 'Week', m: 'Month', s: 'Months', y: 'Vision' };
  /** The one name for each layer: vision (year), milestone (month or months), weekly goal (week). */
  const kindOf = (key, g) => (key[0] === 'y' || (g && g.vb) ? 'vision' : /^[ms]/.test(key) ? 'month' : key[0] === 'w' ? 'week' : 'goal');
  const KindOf = (key, g) => { const k = kindOf(key, g); return k[0].toUpperCase() + k.slice(1); };
  const reachedText = (f) => { confetti(); return (f.key[0] === 'y' || f.g.vb ? 'Vision reached: ' : 'Done: ') + f.g.t; };
  /** A short, quiet burst of colour when a month, week or vision is reached. */
  function confetti() {
    try { if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return; } catch (e) { }
    const box = document.createElement('div'); box.className = 'confetti'; box.setAttribute('aria-hidden', 'true');
    const C = ['#2e7d43', '#e0a100', '#2b5fa8', '#c0392b', '#7fb8e6'];
    for (let i = 0; i < 64; i++) { const b = document.createElement('i'); b.style.left = (Math.random() * 100) + '%'; b.style.width = (6 + Math.random() * 6) + 'px'; b.style.height = (9 + Math.random() * 8) + 'px'; b.style.background = C[i % C.length]; b.style.setProperty('--dx', (Math.random() * 160 - 80) + 'px'); b.style.setProperty('--r', (Math.random() * 720 - 360) + 'deg'); b.style.animationDelay = (Math.random() * 0.5) + 's'; b.style.animationDuration = (1.8 + Math.random() * 1.4) + 's'; box.appendChild(b); }
    document.body.appendChild(box); setTimeout(() => box.remove(), 3800);
  }
  const goalTag = (key, short) => `<i class="gtag k${key[0]}">${short ? (key[0] === 's' ? 'Months' : KIND[key[0]].split(' ')[0]) : KIND[key[0]]}</i>`;
  const bigFirst = (a, b) => goalRank(b.key) - goalRank(a.key) || a.key.localeCompare(b.key);
  /** Every bigger goal above this one. */
  function goalsAbove(g, seen) {
    seen = seen || new Map();
    (g.up || []).forEach((id) => { const p = findGoal(id); if (p && !seen.has(id)) { seen.set(id, p); goalsAbove(p.g, seen); } });
    return seen;
  }
  /** Goals to choose from: this week's, then the month's, then the year's. */
  /** One plain list, months first, then weeks, then visions: each name with its time in small brackets. */
  function pickTree(list, on, attr, val) {
    const kind = (x) => (x.key[0] === 's' ? (x.g.vb ? 'y' : 'm') : x.key[0]);
    const rank = { m: 0, w: 1, y: 2 };
    const rows = list.map((x, i) => ({ x, i, k: kind(x) })).sort((p, q) => rank[p.k] - rank[q.k] || p.x.key.localeCompare(q.x.key) || p.i - q.i);
    const tag = (x, k) => k === 'y' ? 'vision' : k === 'w' ? wkName(x.key) : goalKeyLabel(x.key).replace(/ \d{4}$/, '');
    return '<div class="ptree flat">' + rows.map(({ x, k }) => `<button type="button" class="uprow" ${attr}="${esc(val ? val(x) : x.g.id)}" data-gid="${esc(x.g.id)}" role="checkbox" aria-checked="${!!on(x.g.id)}"><span class="sbox">${ICON_CHECK}</span><span class="upt">${k === 'm' ? msNum(x) : ''}${esc(x.g.t)} <small class="uptag">(${esc(tag(x, k))})</small></span></button>`).join('') + '</div>';
  }
  const upRows = (list, on, attr) => pickTree(list, on, attr);
  function sayReached(before) {
    const r = [...doneGoalIds()].filter((id) => !before.has(id)).map(findGoal).filter(Boolean).sort((x, y) => goalRank(y.key) - goalRank(x.key));
    return r[0] || null;
  }
  function toggleGoal(id) {
    const f = findGoal(id);
    if (!f) return;
    const before = doneGoalIds();
    editGoals((G) => { const g = G[f.key].find((x) => x.id === id); g.done = !g.done; });
    const r = sayReached(before);
    if (r) toast(reachedText(r));
  }

  // the goal card: the same card as a checklist, with the goal's reminders as its steps
  let goalOpen = null;
  /** The name box is only as wide as the name, so "Today's goal" sits right beside it. */
  let nameCtx = null;
  function fitGoalName() {
    const inp = $('#g-title'), cs = getComputedStyle(inp);
    nameCtx = nameCtx || document.createElement('canvas').getContext('2d');
    nameCtx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    inp.style.width = Math.ceil(nameCtx.measureText(inp.value || 'Goal').width) + 6 + 'px';
  }
  $('#g-title').addEventListener('input', fitGoalName);
  $('#g-rename').addEventListener('click', () => { const inp = $('#g-title'); inp.focus(); inp.select(); });
  $('#g-period').addEventListener('click', () => { if (goalOpen) openMonthsChange(goalOpen); });
  function saveGoalName() {
    const inp = $('#g-title'), f = goalOpen && findGoal(goalOpen);
    const v = inp.value.replace(/\s+/g, ' ').trim().slice(0, 120);
    if (f && v && v !== f.g.t) {
      const old = f.g.t;
      S.tasks.forEach((t) => { if ((f.g.links || []).includes(t.id) && t.title === old) { t.title = v; } });
      editGoals((G) => { G[f.key].find((x) => x.id === f.g.id).t = v; });
    }
  }
  const goalTrail = []; // a smaller goal opened from a bigger one: Back returns to the bigger one
  /** Delete a goal, with Undo. */
  function deleteGoal(f) {
    const copy = Object.assign({}, f.g, { links: (f.g.links || []).slice() }), at = (goalsMap()[f.key] || []).indexOf(f.g);
    if (goalOpen === f.g.id) { goalOpen = null; $('#goalsheet').classList.remove('on'); }
    if (goalFilter === f.g.id) goalFilter = null;
    goalMenu = null;
    editGoals((G) => { G[f.key] = G[f.key].filter((x) => x.id !== copy.id); });
    toast(KindOf(f.key, copy) + ' deleted', false, { label: 'Undo', fn: () => editGoals((G) => { const l = (G[f.key] || []).slice(); l.splice(Math.max(0, at), 0, copy); G[f.key] = l; }) });
  }
  function openGoal(id, isBack) {
    if (!findGoal(id)) return;
    if (goalOpen !== id) { goalMore = false; upMore = false; wkDaysOpen = false; }
    if (goalOpen && goalOpen !== id && !isBack) goalTrail.push(goalOpen);
    if (goalMenu) { goalMenu = null; if (cur === 'plan') renderPlan(); }
    if (goalOpen) { saveGoalName(); $('#g-title').blur(); }
    goalOpen = id;
    $('#goalsheet').classList.add('on');
    renderGoalSheet();
  }
  function closeGoal() {
    if (goalOpen) saveGoalName();
    goalOpen = null; goalTrail.length = 0;
    $('#goalsheet').classList.remove('on');
    renderAll();
    if ($('#allsheet').classList.contains('on')) renderAllGoals();
  }
  // ---------- everything at once: each vision, its milestones and their weekly goals; tap any to edit ----------
  const underVis = (m) => (m.g.up || []).some((id) => { const u = findGoal(id); return u && /^[ys]/.test(u.key); });
  /** The month cards of the All chart, also used by Vision's calendar (there a tap lights the month's days). */
  const when = (x) => { const l = goalKeyLabel(x.key); return l.replace(/ \d{4}$/, ''); };
  const wkName = (k) => { const v = k.slice(2), m = addDays(v, 6).slice(0, 7), i = Math.round((parse(v) - parse(weekStart(m + '-01'))) / 864e5 / 7); return 'Week ' + (i + 1) + ' · ' + MON3(Number(m.slice(5)) - 1); };
  const weeks = (m) => smallerGoals(m.key, m.g.id).filter((w) => w.key[0] === 'w').sort((a, b) => a.key.localeCompare(b.key));
  /** In Vision's calendar: does this month have any reminders for this goal yet? */
  const noRemIn = (m, mk) => { const ids = goalReach(m.key, m.g, new Set()); return !occList(mk + '-01', monthEnd(mk)).some(({ t }) => ids.has(t.id)); };
  const noRemThisMonth = (m) => noRemIn(m, viewMonth.getFullYear() + '-' + pad(viewMonth.getMonth() + 1));
  const branch = (m, wl, cal) => `<div class="kbr">${cal && noRemThisMonth(m) ? `<button type="button" class="kb kbmiss" data-gwk="${esc(m.g.id)}" aria-label="No reminders set for ${esc(MON[viewMonth.getMonth()])}. Add weekly reminders"><span class="kbd" aria-hidden="true"></span><span class="kbt">No reminders set this month</span><span class="kbw">${esc(MON[viewMonth.getMonth()])}</span></button>` : ''}${wl.map((w) => { const d = goalIsDone(w.key, w.g), on = cal && goalFilter === w.g.id; return `<button type="button" class="kb${d ? ' done' : ''}${on ? ' on' : ''}" ${cal && !on ? 'data-gfocus' : 'data-goal'}="${esc(w.g.id)}"><span class="kbd" aria-hidden="true">${d ? ICON_CHECK : ''}</span><span class="kbs" aria-hidden="true">${ICON_STAR}</span><span class="kbt">${esc(w.g.t)}</span><span class="kbw">${esc(wkName(w.key))}</span>${on ? `<span class="kbed" aria-hidden="true">${ICON_PEN}</span>` : ''}</button>`; }).join('')}${cal && wl.length ? '' : `<button type="button" class="kb kbadd" data-gwk="${esc(m.g.id)}">+ Weekly reminders${wl.length ? '' : ' <i class="kbnone">(none yet)</i>'}</button>`}</div>`;
  const steps = (list, cal) => { const lit = cal && !!goalFilter && list.some((x) => x.g.id === goalFilter || weeks(x).some((w) => w.g.id === goalFilter)); return list.map((m) => { const set = msSet(m), d = goalIsDone(m.key, m.g), wl = weeks(m), open = cal ? !!goalFilter && (goalFilter === m.g.id || wl.some((w) => w.g.id === goalFilter)) : agOpen.has(m.g.id), dim = lit && !open;
    return `<div class="km${set ? ' set' : ' unset'}${d ? ' done' : ''}${open ? ' open' : ''}${dim ? ' mut' : ''}"><div class="kmrow"><button type="button" class="kmh" ${cal ? 'data-gfocus' : 'data-agopen'}="${esc(m.g.id)}" aria-expanded="${open}">${underVis(m) ? `<span class="kmno" aria-label="Step ${msNo(m)}${d ? ', done' : ''}">${msNo(m)}</span>` : `<span class="kmf" aria-hidden="true">${ICON_FLAG.replace(/width="14" height="14"/, 'width="18" height="18"')}</span>`}<span class="kmt"><span class="kn">${esc(m.g.t)} <span class="kmw">(${esc(when(m))})</span></span></span><i class="kchev" aria-hidden="true"></i></button><button type="button" class="kmed" data-goal="${esc(m.g.id)}" aria-label="Edit ${esc(m.g.t)}">${ICON_PEN}</button></div>${open ? branch(m, wl, cal) : ''}</div>`; }).join(''); };
  /** One vision as a chart: the vision, the finish line, then its numbered months. On the Year page a tap on the vision lights its months below. */
  const goalTotal = () => Object.values(goalsMap()).reduce((n, l) => n + l.length, 0);
  // ---------- delete all: every vision, month and week go in one step (reminders stay), behind the fingerprint ----------
  let confirmThen = null, delArmed = 0;
  /** Asks for the fingerprint (or the phone's screen lock, or Touch ID). Where none can be asked, a second tap confirms. */
  function confirmIdentity(title, fn) {
    let asked = false;
    try { asked = !!(N.confirmIdentity && N.confirmIdentity(title)); } catch (e) { asked = false; }
    if (asked) { confirmThen = fn; return; }
    if (delArmed > Date.now()) { delArmed = 0; fn(); return; }
    delArmed = Date.now() + 4000; toast('Tap Delete all again to confirm'); const b = $('#ag-delall'); if (b) b.textContent = 'Tap again to delete all';
  }
  function onConfirm(ok) { const fn = confirmThen; confirmThen = null; if (ok && fn) fn(); }
  function deleteAllGoals() {
    const goals = JSON.parse(JSON.stringify(goalsMap())), n = Object.values(goals).reduce((a, l) => a + l.length, 0);
    if (!n) return;
    undoSnap = JSON.stringify({ tasks: S.tasks, trash: S.trash, goals });
    trashPush({ kind: 'goals', goals, n });
    S.settings.goals = {}; goalFilter = goalEdit = null; agOpen.clear();
    save(); renderAll();
    if ($('#allsheet').classList.contains('on')) renderAllGoals();
    toast('Deleted all visions, months and weeks. Reminders stay', true);
  }
  /** Tapping a lit month again steps back to its vision; a lit vision closes. */
  function focusParent(id) { const f = findGoal(id); if (!f || f.key[0] === 'y' || f.g.vb) return null; const up = (f.g.up || []).map(findGoal).find((x) => x && (x.key[0] === 'y' || x.g.vb || /^[ms]/.test(x.key))); return up ? up.g.id : null; }
  function addMonthFor(id) { const f = findGoal(id); if (!f) return; if (goalPeriod(f.key)[1] < today()) { toast('That year has passed'); return; } openMonthSheet(goalPeriod(f.key)[1].slice(0, 4)); moS.vis = f.g.id; renderMonthSheet(); }
  function visBlock(v, yr, year) {
    const ms = smallerGoals(v.key, v.g.id).filter(isMilestone).sort((a, b) => (msNo(a) || 99) - (msNo(b) || 99));
    const inside = year && !!goalFilter && ms.some((m) => m.g.id === goalFilter || smallerGoals(m.key, m.g.id).some((w) => w.g.id === goalFilter)), on = year ? goalFilter === v.g.id || inside : agOpen.has(v.g.id), dim = year && goalFilter && !on, n = visNo(v);
    const nd = ms.filter((m) => goalIsDone(m.key, m.g)).length, all = ms.length && nd === ms.length;
    // every card has the same three lines: label, name, bar. Reached: the label says Congratulations
    const pc = ms.length ? Math.round(100 * nd / ms.length) : 0;
    const prog = year && on && !ms.length && goalPeriod(v.key)[1] >= today()
      ? `<span class="kvaddin" data-agnewm="${esc(v.g.id)}" role="button">+ Monthly reminders <i>(none yet)</i></span>` // same line, same height
      : `<span class="kvp${all ? ' full' : ''}"><b style="width:${all ? 100 : pc ? Math.max(4, pc) : 0}%"></b></span><span class="kvpt">${pc}%</span>`;
    const head = `<div class="kvrow"><button type="button" class="kvh" ${year ? 'data-gfocus' : 'data-agopen'}="${esc(v.g.id)}" aria-expanded="${on}"><span class="kvs kvno${all ? ' won' : ''}${ms.length ? '' : ' nomo'}" aria-hidden="true">${n || ICON_SUN}</span><span class="kvt"><span class="kl${all ? ' kcg' : ''}">${all ? 'Congratulations!' : 'My vision for ' + yr}</span><span class="kn big">${esc(v.g.t)}</span>${prog}</span><i class="kchev" aria-hidden="true"></i></button><button type="button" class="kmed" data-goal="${esc(v.g.id)}" aria-label="Edit ${esc(v.g.t)}">${ICON_PEN}</button></div>`;
    const drag = desk() && v.key[0] === 'y' ? ` draggable="true" data-vdrag="${esc(v.g.id)}"` : ''; // on a computer a vision can be dragged to a new place
    return `<div class="kv${on ? ' on open' : ''}${dim ? ' mut' : ''}${all ? ' won' : ''}${ms.length ? '' : ' nomo'}"${drag}>${head}${!on ? '' : ms.length ? steps(ms, year) : year ? '' : `<button type="button" class="kb kbadd kvadd3" data-agnewm="${esc(v.g.id)}">+ Monthly reminders <i class="kbnone">(none yet)</i></button>`}</div>`;
  }
  function renderAllGoals() {
    // See all means all: every year that has a vision, month or week, oldest first
    const G = goalsMap(), yOf = (k) => k[0] === 'w' ? addDays(k.slice(2), 6).slice(0, 4) : k.slice(2, 6);
    const ys = [...new Set(Object.keys(G).filter((k) => /^[ymsw]:/.test(k) && (G[k] || []).length).map(yOf))].sort();
    let h = '';
    ys.forEach((yr) => {
      const vis = visList('y:' + yr);
      const loose = Object.entries(G).filter(([k]) => /^[ms]/.test(k) && k.slice(2, 6) === yr).flatMap(([k, l]) => l.filter((g) => !g.vb && !(g.up || []).some((id) => findGoal(id))).map((g) => ({ key: k, g }))); // no vision, or its vision was deleted
      if (!vis.length && !loose.length && !Object.keys(G).some((k) => k[0] === 'w' && addDays(k.slice(2), 6).slice(0, 4) === yr)) return;
      h += `<h3 class="agy">${yr}</h3>`;
      vis.forEach((v) => {
        const ms = smallerGoals(v.key, v.g.id).filter(isMilestone).sort((a, b) => (msNo(a) || 99) - (msNo(b) || 99));
        h += visBlock(v, yr, false);
      });
      if (loose.length) h += `<div class="kv loose"><p class="kml">Months not under a vision</p>${steps(loose)}</div>`;
      const lw = Object.entries(G).filter(([k]) => k[0] === 'w' && addDays(k.slice(2), 6).slice(0, 4) === yr).flatMap(([k, l]) => l.filter((g) => !(g.up || []).some((id) => findGoal(id))).map((g) => ({ key: k, g }))).sort((a, b) => a.key.localeCompare(b.key));
      if (lw.length) h += `<div class="kv loose"><p class="kml">Weeks not under a month</p><div class="kbr kbloose">${lw.map((w) => { const d = goalIsDone(w.key, w.g); return `<button type="button" class="kb${d ? ' done' : ''}" data-goal="${esc(w.g.id)}"><span class="kbd" aria-hidden="true">${d ? ICON_CHECK : ''}</span><span class="kbs" aria-hidden="true">${ICON_STAR}</span><span class="kbt">${esc(w.g.t)}</span><span class="kbw">${esc(wkName(w.key))}</span></button>`; }).join('')}</div></div>`;
    });
    $('#ag-list').classList.add('kchart'); $('#ag-list').innerHTML = (h || '<p class="agn">Nothing planned yet.</p>') + '<div class="agadd"><button type="button" class="addbtn" data-agnew="month">+ Monthly reminders</button><button type="button" class="addbtn" data-agnew="week">+ Weekly reminders</button></div>' + (goalTotal() && desk() ? `<button type="button" class="emptyall${agDelShown ? ' shown' : ''}" id="ag-delall"${agDelShown ? '' : ' hidden'}>Delete all visions, months and weeks</button>` : ''); // a computer-only extra, hidden until you scroll on past the end
  }
  const agOpen = new Set();
  // Delete all hides below the end of See all: once you're at the bottom, a fresh swipe further down brings it up
  let agDelShown = false, agWheelAt = 0, agWheelArmed = false, agWheelSum = 0;
  $('#allsheet .rmcard').addEventListener('wheel', (e) => {
    if (agDelShown || !desk()) return;
    const sc = e.currentTarget, atEnd = sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2, now = e.timeStamp;
    if (now - agWheelAt > 350) { agWheelArmed = atEnd; agWheelSum = 0; } // a new swipe starts here
    agWheelAt = now;
    if (!agWheelArmed || !atEnd || e.deltaY <= 0) return;
    agWheelSum += e.deltaY;
    if (agWheelSum < 60) return;
    agDelShown = true;
    const b = $('#ag-delall'); if (b) { b.hidden = false; b.classList.add('shown'); requestAnimationFrame(() => { sc.scrollTop = sc.scrollHeight; }); }
  }, { passive: true });
  function openAllGoals() { agOpen.clear(); agDelShown = false; renderAllGoals(); $('#allsheet').classList.add('on'); }
  function closeAllGoals() { $('#allsheet').classList.remove('on'); }
  let goalMore = false, upMore = false, wkDaysOpen = false;
  // the week's reminder card: its name is typed into straight away; a tap elsewhere on it shows its days
  $('#g-wkhead').addEventListener('click', (e) => { if (e.target.closest('input,button')) return; wkDaysOpen = !wkDaysOpen; renderGoalSheet(); });
  $('#g-wkhead').addEventListener('input', (e) => { if (e.target.id === 'g-wkname') $('#g-title').value = e.target.value; });
  $('#g-wkhead').addEventListener('keydown', (e) => { if (e.target.id === 'g-wkname' && e.key === 'Enter') { e.preventDefault(); e.target.blur(); } });
  $('#g-wkhead').addEventListener('focusout', (e) => { if (e.target.id === 'g-wkname') { saveGoalName(); if (goalOpen) renderGoalSheet(); } });
  /** Ticking a weekly goal ticks its reminders for that week; unticking clears them. */
  function tickWeekGoal(id) {
    const f = findGoal(id);
    if (!f) return;
    const it = goalItems(f.key, f.g), was = goalIsDone(f.key, f.g), before = doneGoalIds();
    snapshot();
    if (it.length) it.forEach(({ t, k }) => { if (isDone(t, k) === was) setDone(t, k, !was); });
    else { const g = (S.settings.goals[f.key] || []).find((x) => x.id === id); if (g) g.done = !was; }
    save(); renderAll(); if (goalOpen) renderGoalSheet();
    const reached = sayReached(before);
    toast(reached ? reachedText(reached) : was ? 'Not done: ' + f.g.t : 'Done: ' + f.g.t, true);
  }
  function renderGoalSheet() {
    const f = goalOpen && findGoal(goalOpen);
    if (!f) { $('#goalsheet').classList.remove('on'); goalOpen = null; return; }
    const { key, g } = f, items = goalItems(key, g), c = goalCount(key, g), [a, b] = goalPeriod(key);
    if (document.activeElement !== $('#g-title')) $('#g-title').value = g.t;
    $('#g-period').textContent = key[0] === 'd' ? goalKeyLabel(key) + "'s goal" : key[0] !== 'y' && !g.vb ? goalKeyLabel(key) : 'Vision for ' + goalKeyLabel(key);
    $('#g-delete').setAttribute('aria-label', key[0] === 'y' || g.vb ? 'Delete vision' : 'Delete');
    fitGoalName();
    $('#g-prog').classList.toggle('hide', !c.total);
    if (c.total) {
      $('#g-done').textContent = countText(key, c);
      $('#g-left').textContent = c.done === c.total ? KindOf(key, g) + ' reached' : `${c.total - c.done} left`;
      $('#g-barfill').style.width = Math.round(100 * c.done / c.total) + '%';
    }
    const X = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    const tree = (k0, id, deep) => smallerGoals(k0, id).map((x) => {
      const kc = goalCount(x.key, x.g), kd = goalIsDone(x.key, x.g);
      return `<div class="gkid${kd ? ' done' : ''}" style="margin-left:${deep * 18}px"><button class="gkbtn" data-goal="${esc(x.g.id)}" aria-label="Open ${kindOf(x.key, x.g)}: ${esc(x.g.t)}"><small>${esc(goalKeyLabel(x.key))}</small><span class="gkt"><b>${esc(x.g.t)}</b><i>${kd ? ICON_CHECK : kc.total ? kc.done + ' of ' + kc.total : ''}</i></span>${kc.total ? `<span class="gkbar"><span style="width:${Math.round(100 * kc.done / kc.total)}%"></span></span>` : ''}</button>${deep ? '' : `<button class="sdel" data-gkidout="${esc(x.g.id)}" aria-label="Unlink ${esc(x.g.t)}">${X}</button>`}</div>` + tree(x.key, x.g.id, deep + 1);
    }).join('');
    const vision = key[0] === 'y' || g.vb, mile = !vision && isMilestone(f);
    $('#goalsheet').classList.toggle('vis', !!vision);
    $('#goalsheet').classList.toggle('msv', mile);
    $('#goalsheet').classList.toggle('msunset', mile && !msSet(f));
    $('#g-badge').className = 'gbadge ' + (vision ? 'gbv' : mile ? 'gbm' : key[0] === 'w' ? 'gbw' : 'gbo');
    $('#g-badge').innerHTML = vision ? String(visNo(f) || '') || ICON_SUN : mile ? String(msNo(f) || '') || ICON_FLAG : key[0] === 'w' ? ICON_STAR : '';
    // a month's months are tapped to change them
    $('#g-period').disabled = !mile;
    $('#g-period').setAttribute('aria-label', mile ? 'Change the months: ' + goalKeyLabel(key) : goalKeyLabel(key));
    if (mile) {
      // a milestone shows only its weekly goals, each ticked here; everything else waits behind the faint arrow
      const [pa, pb] = goalPeriod(key), many = monthsOf(key).length > 1;
      const wl = (ws) => { const k0 = ws < pa ? pa : ws, m = k0.slice(0, 7), i = Math.round((parse(ws) - parse(weekStart(m + '-01'))) / 864e5 / 7);
        return (many ? MON3(parse(k0).getMonth()) + ' · ' : '') + 'Week ' + (i + 1); };
      const wks = smallerGoals(key, g.id).filter((x) => x.key[0] === 'w').sort((x, y) => x.key.localeCompare(y.key));
      const seeMk = cur === 'calendar' && calVis ? viewMonth.getFullYear() + '-' + pad(viewMonth.getMonth() + 1) : today().slice(0, 7);
      const miss = monthsOf(key).includes(seeMk) && noRemIn(f, seeMk) ? `<button type="button" class="gwmiss" data-gwk="${esc(g.id)}" aria-label="No reminders set for ${esc(MON[Number(seeMk.slice(5)) - 1])}. Add weekly reminders"><span class="sbox" aria-hidden="true"></span><span class="stx"><b>No reminders set this month</b><small>${esc(MON[Number(seeMk.slice(5)) - 1])}</small></span></button>` : '';
      $('#g-kids').innerHTML = miss + wks.map((x) => { const kc = goalCount(x.key, x.g), kd = goalIsDone(x.key, x.g);
        const days = [...new Set(goalItems(x.key, x.g).map((it) => it.k))].sort(), shown = days.slice(0, 4), extra = days.length - shown.length;
        const chips = `<span class="gwdays">${shown.map((k) => `<span class="gwday${goalItems(x.key, x.g).filter((it) => it.k === k).every((it) => isDone(it.t, it.k)) ? ' done' : ''}">${esc(dayShort(k))}</span>`).join('')}${extra > 0 ? `<span class="gwday more">+${extra} more</span>` : ''}<button type="button" class="gwday add" data-goal="${esc(x.g.id)}" aria-label="Add days to ${esc(x.g.t)}">+ Day</button></span>`;
        return `<div class="gwk rem${kd ? ' done' : ''}"><button type="button" class="chk" data-gwdone="${esc(x.g.id)}" role="checkbox" aria-checked="${kd}" aria-label="${esc(x.g.t)} done"><span>${kd ? ICON_CHECK : ''}</span></button><div class="gwmain"><button type="button" class="gwed" data-goal="${esc(x.g.id)}" aria-label="Open ${esc(x.g.t)}"><span class="ti">${ICON_STAR}${esc(x.g.t)}</span><span class="meta"><span class="mi">${esc(wl(x.key.slice(2)))}${kc.total ? ` · ${kc.done} of ${kc.total} days` : ''}</span></span></button>${chips}</div></div>`; }).join('')
        + (wks.length || miss ? '' : '<p class="vnone">No week planned yet.</p>')
        + `<button type="button" class="gset vgset" data-gwk="${esc(g.id)}">+ Add a week</button>`;
      $('#goalsheet').classList.remove('more');
    }
    if (!mile) $('#g-kids').innerHTML = vision
      ? msList(key, g.id).map((x) => `<div class="gms${goalIsDone(x.key, x.g) ? ' done' : ''}">${msNum(x)}<span><small>${esc(msLabel(x.key))}</small><b>${esc(x.g.t)}</b></span></div>`).join('') + `<button type="button" class="gset vgset" data-gaddms="${esc(g.id)}">+ Add a month</button>`
      : tree(key, g.id, 0);
    const ups = biggerGoals(key).filter((x) => key[0] === 'w' ? /^[ms]/.test(x.key) && !x.g.vb : /^[ms]/.test(key) && !g.vb ? x.key[0] === 'y' || x.g.vb : true);
    const mine = (g.up || []).map(findGoal).filter(Boolean);
    const partName = (x) => esc(x.g.t) + ' <i>(' + (x.key[0] === 'y' || x.g.vb ? 'vision' : esc(goalKeyLabel(x.key).replace(/ \d{4}$/, ''))) + ')</i>';
    const chain = []; mine.forEach((x) => { chain.push(x); goalsAbove(x.g).forEach((p) => { if (!chain.some((c) => c.g.id === p.g.id)) chain.push(p); }); });
    $('#g-ups').innerHTML = key[0] === 'w' ? '' : ups.length ? `<div class="gpart">${chain.length ? `<span class="gpl">Part of</span>${chain.map((x) => `<span class="gpn">${partName(x)}</span>`).join('')}` : '<span class="gpl">Not part of a month yet</span>'}<button type="button" class="gpmore" id="g-upmore" aria-expanded="${upMore}">${upMore ? 'Less' : chain.length ? 'Change' : 'Choose'}</button></div>${upMore ? upRows(ups, (id) => (g.up || []).includes(id), 'data-gup') : ''}` : '';
    if (key[0] === 's') $('#g-ups').insertAdjacentHTML('beforeend', `<button type="button" class="uprow" data-gvb="${esc(g.id)}" role="checkbox" aria-checked="${!!g.vb}"><span class="sbox">${ICON_CHECK}</span><span class="upt">Show on my vision board</span></button>`);
    $('#goalsheet').classList.toggle('wkv', key[0] === 'w');
    if (key[0] !== 'w') $('#g-wkhead').innerHTML = '';
    if (key[0] === 'w') {
      const ws = key.slice(2), we = addDays(ws, 6), mk = we.slice(0, 7), first = parse(mk + '-01'), st = addDays(mk + '-01', -first.getDay());
      const end = monthEnd(mk), cells = Math.ceil((first.getDay() + Number(end.slice(8))) / 7) * 7, byDay = new Map();
      items.forEach((x) => { if (!byDay.has(x.k)) byDay.set(x.k, []); byDay.get(x.k).push(x); });
      let gh = ['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((c) => `<span class="gdw">${c}</span>`).join('');
      for (let i = 0; i < cells; i++) {
        const k = addDays(st, i), l = byDay.get(k), inWk = k >= ws && k <= we, dn = l && l.every((x) => isDone(x.t, x.k));
        gh += l ? `<button type="button" class="gdd on${dn ? ' done' : ''}" data-gtickday="${k}" aria-pressed="${!!dn}" aria-label="${esc(shortDate(k))}${dn ? ', done' : ''}">${Number(k.slice(8))}</button>`
          : inWk && k >= today() ? `<button type="button" class="gdd wk add" data-gaddday="${k}" aria-label="Add ${esc(shortDate(k))}">${Number(k.slice(8))}</button>`
          : `<span class="gdd${inWk ? ' wk' : ''}${k.slice(0, 7) !== mk ? ' out' : ''}">${Number(k.slice(8))}</span>`;
      }
      const all = c.total && c.done === c.total, typing = document.activeElement && document.activeElement.id === 'g-wkname';
      if (!typing) $('#g-wkhead').innerHTML = `<div class="grem" id="g-wkcard" role="button" tabindex="0" aria-expanded="${wkDaysOpen}" aria-label="Show the days"><button type="button" class="grbox${all ? ' on' : ''}" data-gwdone="${esc(g.id)}" role="checkbox" aria-checked="${!!all}" aria-label="${esc(g.t)} done">${all ? ICON_CHECK : ''}</button><span class="grstar" aria-hidden="true">${ICON_STAR}</span><input class="grt" id="g-wkname" value="${esc(g.t)}" maxlength="120" enterkeyhint="done" autocomplete="off" aria-label="Name"><small>daily reminder · ${esc(goalKeyLabel(key))}${c.total ? ` · ${c.done} of ${c.total} days` : ''}</small></div>`;
      $('#g-items').innerHTML = wkDaysOpen ? `<p class="gmon">${esc(MON[first.getMonth()])} ${mk.slice(0, 4)}</p><div class="gdays">${gh}</div>` : '';
      $('#g-prog').classList.add('hide');
    } else $('#g-items').innerHTML = items.map(({ t, k }) => {
      const d = isDone(t, k);
      const when = shortDate(k) + (t.time ? ' · ' + fmt12full(t.time) : '');
      return `<div class="step${d ? ' done' : ''}">
        <button class="sbtn" data-gtick="${esc(t.id)}" data-day="${k}" role="checkbox" aria-checked="${d}"><span class="sbox">${d ? ICON_CHECK : ''}</span><span class="stx"><span class="gt">${esc(stripLinks(t.title) || t.title)}</span><small class="gwhen">${esc(when)}</small></span></button>
        <span></span>
        <button class="sdel" data-gunlink="${esc(t.id)}" aria-label="Take ${esc(t.title)} out of this goal"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      </div>`;
    }).join('');
    $('#g-hint').textContent = c.total ? '' : byGoals(key) ? needs(key, g) + '.' : 'Hold a reminder to add it to this ' + kindOf(key, g) + '.';
    fitGoalName(); // again, now the name has its kind's weight
  }
  /** A week's reminder on one more day: the same name, at the same time as its others. */
  function addWeekDay(id, day) {
    const f = findGoal(id); if (!f || f.key[0] !== 'w') return;
    const like = goalItems(f.key, f.g)[0], t0 = like && like.t;
    const t = { id: uid(), title: f.g.t, date: day, time: (t0 && t0.time) || '10:00', remind: t0 && t0.remind != null ? t0.remind : Number(S.settings.defaultRemind) || 0, repeat: null, notes: '', done: false, doneDates: [], skipDates: [], created: Date.now(), star: true };
    snapshot(); S.tasks.push(t);
    editGoals((G) => { const g = (G[f.key] || []).find((x) => x.id === f.g.id); if (g) g.links = (g.links || []).concat([t.id]); });
    renderAll(); renderGoalSheet();
    toast('Added ' + shortDate(day), false, { label: 'Undo', fn: () => { S.tasks = S.tasks.filter((x) => x.id !== t.id); editGoals((G) => { const g = (G[f.key] || []).find((x) => x.id === f.g.id); if (g) g.links = (g.links || []).filter((x) => x !== t.id); }); renderAll(); if (goalOpen) renderGoalSheet(); } });
  }
  /** Ticks a reminder, and says so when that finishes a goal. */
  function tickWithGoals(t, day, fromGoal) {
    const before = doneGoalIds(), was = isDone(t, day);
    snapshot(); setDone(t, day, !was);
    save(); renderAll();
    if (goalOpen) renderGoalSheet();
    const reached = sayReached(before);
    if (reached) toast(reachedText(reached), true);
    else if (!was) toast('Done: ' + t.title, true);
    return !!reached;
  }

  // long-press a reminder in Your plan: it joins a goal (hold and drag is priority or delete, everywhere)
  let pickFor = null;
  function goalsForDay(k) {
    const out = [];
    ['w:' + weekStart(k), 'm:' + k.slice(0, 7)].forEach((key) => (goalsMap()[key] || []).forEach((g) => out.push({ key, g })));
    return out.sort((x, y) => goalRank(x.key) - goalRank(y.key));
  }
  function goalPick(t, day, starred) {
    const list = goalsForDay(day);
    if (!list.length) { toast('Plan a week first, then hold a reminder to add it'); return; }
    if (list.length === 1 && !starred) {
      const { key, g } = list[0], had = (g.links || []).includes(t.id);
      linkGoal(key, g.id, t.id, !had);
      toast((had ? 'Taken out of “' : 'Added to “') + g.t + '”', false, { label: 'Undo', fn: () => linkGoal(key, g.id, t.id, had) });
      return;
    }
    pickFor = { id: t.id, day, starred: !!starred };
    { const u = $('#gp-unstar'); if (u) u.hidden = !(starred && t.star); }
    renderGoalPick();
    $('#toast').classList.remove('on');
    $('#goalpick').classList.add('on');
  }
  function linkGoal(key, gid, tid, on) {
    editGoals((G) => {
      const g = (G[key] || []).find((x) => x.id === gid);
      if (!g) return;
      g.links = (g.links || []).filter((x) => x !== tid);
      if (on) g.links.push(tid);
    });
  }
  function renderGoalPick() {
    if (pickFor && pickFor.gid) {
      const f = findGoal(pickFor.gid), ups = f ? biggerGoals(f.key) : [];
      if (!f) return;
      $('#gp-title').innerHTML = `${goalTag(f.key)}<span>“${esc(f.g.t)}” helps achieve…</span>`;
      $('#gp-list').innerHTML = ups.length ? upRows(ups, (id) => (f.g.up || []).includes(id), 'data-gconnect') : '<p class="lhint">Add a month or vision first. Then you can connect this one to it.</p>';
      return;
    }
    const t = pickFor && findTask(pickFor.id);
    if (!t) return;
    $('#gp-title').textContent = '“' + t.title + '” helps achieve';
    const choices = goalsForDay(pickFor.day), linked = new Set(choices.filter((x) => (x.g.links || []).includes(t.id)).map((x) => x.g.id));
    $('#gp-list').innerHTML = pickTree(choices, (id) => linked.has(id), 'data-gpick', (x) => x.key + '|' + x.g.id);
  }
  function closeGoalPick() { $('#goalpick').classList.remove('on'); pickFor = null; }

  // ---------- sharing: a reminder or a plan goes out as plain text (WhatsApp, SMS, email…) ----------
  const fullDay = (k) => { const p = parse(k); return DOW[p.getDay()] + ' ' + p.getDate() + ' ' + MON[p.getMonth()] + (p.getFullYear() !== new Date().getFullYear() ? ' ' + p.getFullYear() : ''); };
  const shortDate = (k) => { const p = parse(k); return DOW[p.getDay()].slice(0, 3) + ' ' + p.getDate() + ' ' + MON3(p.getMonth()); };
  const shareLine = (t, k, extra) => `${k && isDone(t, k) ? '✓' : '•'} ${t.time ? fmt12full(t.time) + ' ' : ''}${t.title}${t.star ? ' (priority)' : ''}${extra || ''}`;
  function reminderShareText(t, day) {
    const k = day || t.date;
    const out = [t.title, fullDay(k) + (t.time ? ' at ' + fmt12full(t.time) : '') + (t.repeat ? ' · ' + repeatLabel(t).toLowerCase() : '')];
    if (t.star) out.push('Priority');
    const st = stepsOf(t);
    if (st.length) {
      out.push('');
      st.forEach((x) => out.push(x.head ? x.text.toUpperCase() : `${stepDone(t, x, k) ? '✓' : '•'} ${x.text}`));
    }
    if (t.notes) out.push('', t.notes);
    out.push('', 'Shared from Easy AI');
    return out.join('\n');
  }
  /** Opens the phone's share sheet, or the computer's; copies the text where there is neither. */
  function shareText(text, title) {
    try { if (!WEB && N.share) { N.share(text, title || 'Easy AI'); return; } } catch (e) { }
    if (navigator.share) { navigator.share({ title: title || 'Easy AI', text }).catch((er) => { if (!er || er.name !== 'AbortError') copyText(text); }); return; }
    copyText(text);
  }
  function copyText(text) {
    const ok = () => toast('Copied. Paste it in WhatsApp, a text or an email');
    const old = () => {
      const ta = document.createElement('textarea');
      ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      let done = false; try { done = document.execCommand('copy'); } catch (e) { }
      ta.remove();
      if (done) ok(); else toast("Couldn't copy here");
    };
    try { if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).then(ok, old); return; } } catch (e) { }
    old();
  }

  // ---------- settings search ----------
  // Extra words for each section, so a search like "dark" or "ringtone" finds the right place.
  const SET_WORDS = {
    'Sync': 'account sign in email computer phone', 'Install': 'install app computer window',
    'Ringing setup': 'permissions notifications battery microphone test ring', 'Daily briefs': 'morning evening check in check out time call brief',
    "What's in my brief": 'brief tasks checklist overdue tomorrow week finished', 'Alarms': 'reminder warning silent alarm volume default',
    'Sounds': 'ringtone chime tone music sound play', 'History': 'trash bin deleted restore recycle', 'Personalise': 'greeting tone name personalize style talk',
    'Voice': 'speak speech elevenlabs read aloud voice', 'Appearance': 'dark light mode theme colour color night', 'Assistant': 'claude api key ai lock screen voice replies name talk'
  };
  function filterSettings() {
    const inp = $('#set-q'), body = $('#set-body');
    if (!inp || !body) return;
    const raw = inp.value.trim(), words = raw.toLowerCase().split(/\s+/).filter(Boolean);
    $('#set-qx').classList.toggle('hide', !raw);
    let any = false;
    $$('#set-body > .sec').forEach((sec) => {
      const h2 = sec.querySelector('h2'), title = h2 ? h2.textContent.trim() : '';
      const extra = (title + ' ' + (SET_WORDS[title] || '')).toLowerCase();
      let shown = 0;
      sec.querySelectorAll('.box').forEach((box) => {
        const items = box.classList.contains('keybox') || box.classList.contains('btnrow') ? [box] : Array.from(box.children);
        let inBox = 0;
        items.forEach((it) => {
          const ok = !words.length || words.every((w) => (it.textContent + ' ' + extra).toLowerCase().includes(w));
          if (it !== box) it.classList.toggle('sfx', !ok);
          if (ok) inBox++;
        });
        box.classList.toggle('sfx', !inBox);
        shown += inBox;
      });
      sec.querySelectorAll('.note').forEach((n) => n.classList.toggle('sfx', !!words.length));
      sec.classList.toggle('sfx', !shown); sec.classList.toggle('sopen', !!words.length && !!shown);
      if (shown) any = true;
    });
    $$('#set-body > .note').forEach((n) => n.classList.toggle('sfx', !!words.length));
    let none = $('#set-none');
    if (words.length && !any) {
      if (!none) { none = document.createElement('div'); none.id = 'set-none'; none.className = 'setnone'; body.appendChild(none); }
      none.innerHTML = `<b>No settings match “${esc(raw)}”</b>Try a word like alarm, voice or brief.`;
    } else if (none) none.remove();
  }

  // ---------- settings ----------

  const CHIMES = [['chime_cabin', 'Cabin · short, low'], ['chime_leather', 'Leather · short, low'], ['chime_dusk', 'Dusk · short, low'], ['chime_soft_glass', 'Soft Glass · calm'], ['chime_velvet', 'Velvet · calm'], ['chime_singing_bowl', 'Singing Bowl · calm'], ['chime_morning_dew', 'Morning Dew · bright'], ['chime_bright_steps', 'Bright Steps · energetic'], ['chime_sparkle', 'Sparkle · energetic'], ['default', 'Phone alarm sound']];
  const RINGS = [['ring_sunrise', 'Sunrise · calm'], ['ring_velvet', 'Velvet · calm'], ['ring_zen', 'Zen · calm'], ['ring_lagoon', 'Lagoon · easy'], ['ring_lift', 'Lift · energetic'], ['default', 'Phone ringtone']];
  const PLAY = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13a1 1 0 001.5.86l10.4-6.5a1 1 0 000-1.72L9.5 4.64A1 1 0 008 5.5z"/></svg>';
  const soundRow = (id, label, list, val) => `<div class="sr col"><div class="n">${label}</div><div class="soundrow"><select class="pick wide" id="${id}" aria-label="${label}">${list.map(([k, l]) => `<option value="${k}"${k === val ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select><button class="playbtn" data-play="${id}" aria-label="Play ${label}">${PLAY}</button></div></div>`;
  // play shows a stop square while the sound plays; tap it again to stop
  const SOUND_LEN = { chime_cabin: 1.6, chime_leather: 1.8, chime_dusk: 1.5, chime_soft_glass: 3.4, chime_velvet: 3.8, chime_singing_bowl: 6, chime_morning_dew: 3.2, chime_bright_steps: 3, chime_sparkle: 3.6, ring_sunrise: 7, ring_velvet: 7.2, ring_zen: 7.5, ring_lagoon: 6.4, ring_lift: 5.6, default: 5 };
  const STOP = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2.5"/></svg>';
  let previewT = 0;
  function stopPreview() {
    clearTimeout(previewT); try { N.stopSoundPreview(); } catch (er) { }
    document.querySelectorAll('.playbtn.playing').forEach((b) => { b.classList.remove('playing'); b.innerHTML = PLAY; b.setAttribute('aria-label', b.getAttribute('aria-label').replace(/^Stop/, 'Play')); });
  }
  function playPreview(key, brief, btn) {
    stopPreview();
    try { N.previewSound(key, brief); } catch (er) { return; }
    if (!btn) return;
    btn.classList.add('playing'); btn.innerHTML = STOP; btn.setAttribute('aria-label', btn.getAttribute('aria-label').replace(/^Play/, 'Stop'));
    previewT = setTimeout(stopPreview, ((SOUND_LEN[key] || 5) + 0.3) * 1000);
  }
  const tog = (id, on, label) => `<button class="tog${on ? ' on' : ''}" role="switch" aria-checked="${on}" aria-label="${esc(label)}" data-tog="${id}"></button>`;
  // settings open as a list of headings; each shows its content when tapped
  const SET_OPEN = new Set();
  const SI = (d) => `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const SET_ICON = {
    'Sync': SI('<path d="M4 12a8 8 0 0114-5.3L20 9M20 12a8 8 0 01-14 5.3L4 15"/><path d="M20 4v5h-5M4 20v-5h5"/>'),
    'Hidden features': SI('<path d="M12 3l1.8 4.6L18.5 9l-4.7 1.4L12 15l-1.8-4.6L5.5 9l4.7-1.4z"/><path d="M19 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/>'),
    'App lock': SI('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 018 0v3"/>'),
    'Install': SI('<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>'),
    'Ringing setup': SI('<path d="M6 16V11a6 6 0 0112 0v5l2 2H4z"/><path d="M10 21h4"/>'),
    'Daily briefs': SI('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
    "What's in my brief": SI('<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>'),
    'Alarms': SI('<circle cx="12" cy="13" r="7"/><path d="M12 10v3l2 2M5 4L2 7M19 4l3 3"/>'),
    'Sounds': SI('<path d="M11 5L6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 010 7M18.5 5.5a9 9 0 010 13"/>'),
    'Personalise': SI('<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0116 0"/>'),
    'Voice': SI('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0014 0M12 18v3"/>'),
    'Appearance': SI('<path d="M21 13A9 9 0 1111 3a7 7 0 0010 10z"/>'),
    'Assistant': SI('<path d="M12 3l1.8 4.6L18.5 9l-4.7 1.4L12 15l-1.8-4.6L5.5 9l4.7-1.4z"/>'),
    'History': SI('<path d="M3 12a9 9 0 103-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>'),
    'Phone app': SI('<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/>'),
    _: SI('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z"/>')
  };
  function foldSettings() {
    $$('#set-body > .sec').forEach((sec) => {
      const h2 = sec.querySelector(':scope > h2');
      if (!h2) return;
      const t = h2.textContent.trim(), b = document.createElement('button');
      b.type = 'button'; b.className = 'sech'; b.dataset.sech = t; b.setAttribute('aria-expanded', String(SET_OPEN.has(t)));
      b.innerHTML = `<span class="sei">${SET_ICON[t] || SET_ICON._}</span>`;
      h2.replaceWith(b); b.appendChild(h2);
      b.insertAdjacentHTML('beforeend', '<svg class="sechev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>');
      sec.classList.add('fold'); sec.classList.toggle('open', SET_OPEN.has(t));
    });
  }
  function renderSettings() {
    readPerms();
    if (elKey() && !elVoices && !elMsg) loadElVoices();
    const s = S.settings, B = s.brief;
    const key = hasKey();
    let hint = ''; try { hint = N.apiKeyHint(); } catch (e) { }
    const permRows = [
      ['notifications', 'Notifications', 'Needed for every alarm and brief'],
      ['exactAlarm', 'Alarms on time', 'Rings at the exact minute'],
      ['fullScreen', 'Full-screen alarms', 'Wakes the screen like a call'],
      ['battery', 'Run in background', 'Stops the phone from blocking alarms'],
      ['mic', 'Microphone', 'So you can talk to Easy AI']
    ].filter(([k]) => perms[k] !== undefined);
    const permHtml = permRows.length ? `<section class="sec" id="perm-sec"><h2>Ringing setup</h2><div class="box">${permRows.map(([k, n, d]) =>
      `<div class="sr"><div><div class="n">${n}</div><div class="d">${d}</div></div><button class="tog${perms[k] ? ' on' : ''}" role="switch" aria-checked="${!!perms[k]}" aria-label="${n}" data-fix="${k}"></button></div>`).join('')}</div>
      <div class="box btnrow"><button class="btn ghost" data-test="reminder">Test a reminder</button><button class="btn ghost" data-test="brief">Test a brief call</button></div>
      <p class="note">${WEB ? 'Reminders ring on this computer while Easy AI is open in a window or tab. A test rings in about 5 seconds.' : "Each switch opens your phone's setting, where you can turn it on or off. A test rings in about 5 seconds; lock your phone to see it wake up."}</p></section>` : '';
    const remindOpts = [[0, 'At the time'], [5, '5 min before'], [10, '10 min before'], [15, '15 min before'], [30, '30 min before'], [60, '1 hour before']]
      .map(([v, l]) => `<option value="${v}"${Number(s.defaultRemind) === v ? ' selected' : ''}>${l}</option>`).join('');
    const permMissing = permRows.some(([k]) => !perms[k] && k !== 'battery');
    purgeTrash();
    const nTrash = (S.trash || []).length;
    const keepOpts = [[7, '7 days'], [30, '30 days'], [90, '90 days']].map(([v, l]) => `<option value="${v}"${Number(s.keepDays) === v ? ' selected' : ''}>${l}</option>`).join('');
    const CHEV = '<svg class="chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
    const historyHtml = `<section class="sec"><h2>History</h2><div class="box">
        <button class="sr link" id="st-history"><div><div class="n">Deleted items</div><div class="d">Reminders, checklists and steps you deleted</div></div><span class="endbits">${nTrash ? `<span class="badge">${nTrash}</span>` : ''}${CHEV}</span></button>
        <div class="sr"><span class="n">Keep deleted items for</span><select class="pick" id="st-keep" aria-label="Keep deleted items for">${keepOpts}</select></div>
      </div></section>`;
    const ver = appVersion();
    const appSec = `<section class="sec"><h2>Phone app</h2><div class="box">
        ${update ? `<div class="sr"><div><div class="n">Easy AI ${esc(update.name)} is ready</div><div class="d">You have 1.0.${ver}. Tap Update, then open the file and tap Install.</div></div><button class="btn" id="st-update">Update</button></div>` : ''}
        <div class="sr"><div><div class="n">${WEB ? 'Easy AI on your Android phone' : 'Easy AI for Android'}</div><div class="d">${WEB ? 'Open this link on the phone to download the app' : 'Version 1.0.' + ver + (update ? '' : ', up to date')}</div></div><button class="btn ghost" id="st-getlink">${WEB ? 'Open link' : 'Share link'}</button></div>
      </div><p class="note">Download link for any Android phone: ${esc(GET_LINK.replace(/^https:\/\//, ''))}</p></section>`;
    $('#set-body').innerHTML = `
      ${syncSection()}
      <section class="sec"><h2>Hidden features</h2><div class="box">
        <div class="sr"><div><div class="n">Double-tap the calendar</div><div class="d">Switches to Vision and back</div></div></div>
        <div class="sr"><div><div class="n">Tap the month title</div><div class="d">Shows the whole year and its visions</div></div></div>
        <div class="sr"><div><div class="n">Swipe left on the year</div><div class="d">Opens your vision board</div></div></div>
        <div class="sr"><div><div class="n">Pull down on the calendar</div><div class="d">Shows the whole month (it starts on the day's list)</div></div></div>
        <div class="sr"><div><div class="n">Swipe left or right</div><div class="d">Moves to the next or the day before</div></div></div>
        <div class="sr"><div><div class="n">Push the month up</div><div class="d">Hides the month again</div></div></div>
      </div></section>
      ${lockSection()}
      ${installSection()}
      ${permMissing ? permHtml : ''}
      <section class="sec"><h2>Daily briefs</h2><div class="box">
        <div class="sr"><div><div class="n">Morning check-in</div><div class="d">Rings and reads your day</div></div><div style="display:flex;gap:10px;align-items:center"><input class="tinput" type="time" id="st-morning" value="${esc(s.morning)}" aria-label="Morning check-in time">${tog('morningOn', s.morningOn, 'Morning check-in')}</div></div>
        <div class="sr"><div><div class="n">Evening check-out</div><div class="d">What's done, what's tomorrow</div></div><div style="display:flex;gap:10px;align-items:center"><input class="tinput" type="time" id="st-evening" value="${esc(s.evening)}" aria-label="Evening check-out time">${tog('eveningOn', s.eveningOn, 'Evening check-out')}</div></div>
      </div></section>
      <section class="sec"><h2>What's in my brief</h2><div class="box">
        ${[['today', "Today's tasks", "Times and what's next"], ['steps', 'Unfinished checklist steps', 'Reads the steps still left on each list'], ['pending', 'Pending and overdue', 'Anything not done yet'], ['tomorrow', "Tomorrow's plan", 'A quick run through tomorrow'], ['finished', 'What I finished', 'Done tasks so far today'], ['week', 'The week ahead', 'Busy days coming up']]
          .map(([k, n, d]) => `<div class="sr"><div><div class="n">${n}</div><div class="d">${d}</div></div>${tog('brief.' + k, B[k], n)}</div>`).join('')}
      </div><p class="note">Used for the Brief me button and both daily check-ins.</p></section>
      <section class="sec"><h2>Alarms</h2><div class="box">
        <div class="sr"><span class="n">Default warning</span><select class="pick" id="st-remind" aria-label="Default warning">${remindOpts}</select></div>
        ${WEB ? '' : `<div class="sr"><div><div class="n">Ring even on silent</div><div class="d">Uses the alarm volume</div></div>${tog('ringSilent', s.ringSilent, 'Ring even on silent')}</div>`}
      </div></section>
      <section class="sec"><h2>Sounds</h2><div class="box">
        ${soundRow('st-chime', 'Reminder chime', CHIMES, s.chime)}
        ${soundRow('st-ring', 'Brief call ringtone', RINGS, s.ringtone)}
      </div><p class="note">Original sounds made for Easy AI. They play at alarm volume when "Ring even on silent" is on.</p></section>
      ${historyHtml}
      <section class="sec"><h2>Personalise</h2><div class="box">
        <div class="sr col"><div class="n">Morning greeting</div><input class="field" id="st-gm" maxlength="60" value="${esc(s.greetMorning)}" placeholder="${esc('Good morning' + (s.name ? ', ' + s.name : ''))}"></div>
        <div class="sr col"><div class="n">Evening greeting</div><input class="field" id="st-ge" maxlength="60" value="${esc(s.greetEvening)}" placeholder="${esc('Good evening' + (s.name ? ', ' + s.name : ''))}"></div>
        <div class="sr col"><div class="n">How Easy AI talks</div><div class="tones">${Object.entries(TONES).map(([k, v]) => `<button class="tone${tone() === k ? ' on' : ''}" data-tone="${k}">${esc(v.label)}</button>`).join('')}</div></div>
      </div><p class="note">Write {name} in a greeting to include your name.</p></section>
      <section class="sec"><h2>Voice</h2><div class="box keybox" id="elbox">${elevenHtml()}</div><div class="box" id="voicebox">${voiceHtml()}</div><p class="note">${elKey() ? "The phone voice below is used when there's no internet." : 'Without an ElevenLabs key, Easy AI uses the phone voice below.'}</p></section>
      <section class="sec"><h2>Appearance</h2><div class="box"><div class="sr col"><div class="n">Theme</div><div class="tones">${[['light', 'Light'], ['dark', 'Dark'], ['system', 'Match phone']].map(([k, l]) => `<button class="tone${s.theme === k ? ' on' : ''}" data-theme="${k}">${l}</button>`).join('')}</div></div></div></section>
      <section class="sec"><h2>Assistant</h2><div class="box keybox">
        <label for="st-key">Claude API key</label>
        <div class="keyrow"><input id="st-key" type="password" placeholder="${key ? esc(hint) : 'sk-ant-…'}" autocomplete="off" spellcheck="false"><button class="btn" id="st-keysave">Save</button></div>
        <span class="status ${key ? 'ok' : 'bad'}" id="st-keystat">${key ? 'Key saved' : 'Not set. Get a key at platform.claude.com'}</span>
        ${key ? '<button class="btn ghost" id="st-test">Test connection</button>' : ''}
      </div>
      <div class="box">
        ${WEB ? '' : `<div class="sr"><div><div class="n">Talk from the lock screen</div><div class="d">${lockInfo().on ? 'The power button opens Easy AI Talk, then asks for your fingerprint or PIN.' : 'The power button opens Easy AI Talk without unlocking. Anyone holding your phone could hear your plan.'}</div></div>${tog('talkLocked', s.talkLocked, 'Talk from the lock screen')}</div>`}
        <div class="sr"><div><div class="n">Voice replies</div><div class="d">Easy AI talks back out loud</div></div>${tog('voiceReplies', s.voiceReplies, 'Voice replies')}</div>
        ${WEB ? '' : `<div class="sr"><div><div class="n">Talk over Easy AI</div><div class="d">Start talking while it speaks and it stops to listen</div></div>${tog('talkOver', s.talkOver !== false, 'Talk over Easy AI')}</div>`}
        <div class="sr"><div><div class="n">Your name</div><div class="d">Used in greetings</div></div><input class="tinput" id="st-name" value="${esc(s.name)}" placeholder="Name" maxlength="30" style="width:120px;color:var(--ink)" aria-label="Your name"></div>
      </div></section>
      ${permMissing ? '' : permHtml}
      ${appSec}
      <p class="note" style="text-align:center">Easy AI keeps your tasks on this phone. Only what you say to the assistant is sent to Claude.</p>`;
    foldSettings(); filterSettings();
  }

  // ---------- sync ----------
  function syncInfo() { try { return window.EasySync ? EasySync.info() : { available: false }; } catch (e) { return { available: false }; } }
  let installEvt = null;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; if (cur === 'settings') renderSettings(); });
  function installSection() {
    if (!WEB || !installEvt) return '';
    return '<section class="sec"><h2>Install</h2><div class="box"><div class="sr"><div><div class="n">Install Easy AI on this computer</div><div class="d">Opens in its own window, like a normal app</div></div><button class="btn" id="w-install">Install</button></div></div></section>';
  }
  function syncSection() {
    const i = syncInfo();
    if (!i.available) return '';
    return `<section class="sec"><h2>Sync</h2><div class="box" id="syncbox">${syncBox()}</div><p class="note">${WEB ? 'Use the same Google account as on your phone.' : 'Use the same Google account on your computer to see the same plan there.'}</p></section>`;
  }
  let syEmail = false;
  function syncBox() {
    const i = syncInfo();
    if (i.signedIn) {
      const st = i.status === 'synced' ? '<span class="status ok">Synced</span>' : i.status === 'error' ? `<span class="status bad">Not syncing: ${esc(i.error).slice(0, 120)}</span>` : '<span class="status">Syncing…</span>';
      return updRow() + `<div class="sr"><div><div class="n">${esc(i.email)}</div><div class="d">${st}</div></div><button class="btn ghost" id="sy-out">Sign out</button></div>`;
    }
    return updRow() + `<div class="keybox">
      <label>Sync with your ${WEB ? 'phone' : 'computer'}</label>
      <button class="btn gbtn" id="sy-google">${ICON_G}<span>Continue with Google</span></button>
      <span class="status" id="sy-gmsg"></span>
      ${syEmail ? `<input class="field" id="sy-email" type="email" placeholder="Email" autocomplete="email">
      <input class="field" id="sy-pw" type="password" placeholder="Password" autocomplete="current-password">
      <div class="btnrow" style="padding:0"><button class="btn" id="sy-in">Sign in</button><button class="btn ghost" id="sy-up">Create account</button></div>
      <button class="linkbtn" id="sy-reset" style="align-self:flex-start;padding:0">Forgot password?</button>
      <span class="status" id="sy-msg"></span>` : '<button class="linkbtn gemail" id="sy-emailon">Use email and password instead</button>'}
    </div>`;
  }
  function syncRefresh() {
    syncLine();
    if (cur === 'settings' && $('#syncbox')) {
      const focused = document.activeElement && /^sy-/.test(document.activeElement.id);
      if (!focused || syncInfo().signedIn) $('#syncbox').innerHTML = syncBox();
    }
    const w = $('#welcome');
    if (w && syncInfo().signedIn) w.classList.remove('on');
  }
  async function googleAction(msgSel) {
    const msg = $(msgSel);
    if (msg) { msg.className = 'status'; msg.textContent = 'Opening Google…'; }
    try { await EasySync.google(); if (msg) msg.textContent = ''; toast('Signed in. Syncing your plan'); }
    catch (e) { if (msg) { const m = EasySync.message(e); msg.className = m ? 'status bad' : 'status'; msg.textContent = m; } }
  }
  async function syncAction(kind, emailSel, pwSel, msgSel) {
    const email = ($(emailSel) || {}).value || '', pw = ($(pwSel) || {}).value || '', msg = $(msgSel);
    if (!email.trim()) { if (msg) msg.textContent = 'Type your email.'; return; }
    if (kind !== 'reset' && pw.length < 6) { if (msg) msg.textContent = 'Use a password of at least 6 characters.'; return; }
    if (msg) { msg.className = 'status'; msg.textContent = kind === 'up' ? 'Creating your account…' : kind === 'reset' ? 'Sending…' : 'Signing in…'; }
    try {
      if (kind === 'in') await EasySync.signIn(email, pw);
      else if (kind === 'up') await EasySync.signUp(email, pw);
      else { await EasySync.reset(email); if (msg) { msg.className = 'status ok'; msg.textContent = 'Check your email for a reset link.'; } return; }
      toast('Signed in. Syncing your plan');
    } catch (e) {
      if (msg) { msg.className = 'status bad'; msg.textContent = EasySync.message(e); }
    }
  }

  // ---------- natural voice (ElevenLabs) ----------
  let elVoices = null, elMsg = '';
  function elKey() { try { return !!N.hasElevenKey(); } catch (e) { return false; } }
  function elevenHtml() {
    const key = elKey();
    let hint = ''; try { hint = N.elevenKeyHint() || ''; } catch (e) { }
    let cur = ''; try { cur = N.elevenVoice() || ''; } catch (e) { }
    const list = elVoices && elVoices.length ? elVoices : null;
    const pick = !key ? '' : list
      ? `<select class="pick wide" id="st-elvoice" aria-label="Natural voice">${list.map((v) => `<option value="${esc(v.id)}"${v.id === cur || (!cur && v.id === EL_DEFAULT) ? ' selected' : ''}>${esc(v.label)}</option>`).join('')}</select>`
      : elMsg ? `<span class="status">${esc(elMsg)}</span>` : '';
    return `<label for="st-elkey">Natural voice (ElevenLabs key)</label>
      <div class="keyrow"><input id="st-elkey" type="password" placeholder="${key ? esc(hint) : 'Paste your ElevenLabs key'}" autocomplete="off" spellcheck="false"><button class="btn" id="st-elsave">Save</button></div>
      <span class="status ${key ? 'ok' : ''}">${key ? 'On. Easy AI talks with a natural voice' : 'Off. Get a key at elevenlabs.io'}</span>
      ${pick}`;
  }
  const EL_DEFAULT = '21m00Tcm4TlvDq8ikWAM';
  let elLoading = false;
  function loadElVoices() { if (elLoading) return; elLoading = true; elMsg = ''; try { N.elevenVoices(); } catch (e) { elLoading = false; } }
  function gotElVoices(json) {
    elLoading = false;
    let r = {}; try { r = JSON.parse(json); } catch (e) { }
    let list = [];
    try { list = (JSON.parse(r.body || '{}').voices || []).map((v) => { const l = v.labels || {}; const bits = [l.gender, l.accent, l.age].filter(Boolean).join(', '); return { id: v.voice_id, label: v.name + (bits ? ' · ' + bits : '') }; }); } catch (e) { }
    elVoices = list;
    elMsg = list.length ? '' : r.status === 401 ? "That key didn't work, or it isn't allowed to read voices." : r.status ? "Couldn't load the voices. Easy AI still uses your chosen voice." : 'No internet. Voices will load when you are back online.';
    if (cur === 'settings' && $('#elbox') && !(document.activeElement && document.activeElement.id === 'st-elkey')) $('#elbox').innerHTML = elevenHtml();
  }

  // ---------- voices ----------
  let voiceInfo = null;
  function readVoices() { try { voiceInfo = JSON.parse(N.voiceList() || 'null'); } catch (e) { voiceInfo = null; } return voiceInfo; }
  function voiceHtml() {
    const v = S.settings.voice;
    const info = readVoices();
    if (!info || !info.voices || !info.voices.length) return '<div class="sr"><div><div class="n">Voices are loading…</div><div class="d">If this stays empty, install “Speech Services by Google” from the Play Store.</div></div></div>';
    const engines = (info.engines || []).length > 1 ? `<div class="sr"><span class="n">Voice engine</span><select class="pick" id="st-engine">${info.engines.map((e) => `<option value="${esc(e.name)}"${e.name === info.engine ? ' selected' : ''}>${esc(e.label)}</option>`).join('')}</select></div>` : '';
    const cur = info.current || v.name;
    return `${engines}
      <div class="sr col"><div class="n">Voice</div><select class="pick wide" id="st-voice">${info.voices.map((x) => `<option value="${esc(x.name)}"${x.name === cur ? ' selected' : ''}>${esc(x.label)}</option>`).join('')}</select></div>
      <div class="sr col"><div class="n">Speed <span class="d" id="st-ratev">${Number(v.rate).toFixed(2)}×</span></div><input type="range" class="slider" id="st-rate" min="0.7" max="1.3" step="0.05" value="${v.rate}"></div>
      <div class="sr col"><div class="n">Pitch <span class="d" id="st-pitchv">${Number(v.pitch).toFixed(2)}</span></div><input type="range" class="slider" id="st-pitch" min="0.8" max="1.2" step="0.05" value="${v.pitch}"></div>
      <div class="btnrow"><button class="btn ghost" id="st-preview">Play a sample</button><button class="btn ghost" id="st-voicereset">Reset to default</button></div>`;
  }
  function applyVoice(preview) {
    try { N.setVoice(JSON.stringify(S.settings.voice)); } catch (e) { }
    save();
    if (preview) previewVoice();
  }
  function previewVoice() {
    const b = buildBrief('manual');
    stopSpeaking();
    setTimeout(() => speak(b.head + ' ' + (b.body[0] || "I'll keep your day on track.")), 200);
  }

  // ---------- editor ----------
  let editing = null;
  function openEditor(t, day, mode) {
    editing = t ? { id: t.id, day } : null;
    const mv = mode === 'move' && !!t;
    $('#sheet').classList.toggle('timeonly', mode === 'time');
    $('#sheet').classList.toggle('movemode', mv);
    $('#e-title').textContent = mv ? 'Move “' + t.title + '” to…' : mode === 'time' ? t.title : t ? 'Edit reminder' : 'New reminder';
    $('#e-what').value = t ? t.title : '';
    $('#e-date').value = mv ? (day || t.date) : t ? (t.repeat ? t.date : t.date) : (day || today());
    dayText();
    $('#e-time').value = t ? (t.time || '') : '';
    $('#e-remind').value = t ? (t.remind == null ? (t.time ? '' : String(S.settings.defaultRemind)) : String(t.remind)) : String(S.settings.defaultRemind);
    if ($('#e-remind').selectedIndex < 0) $('#e-remind').value = '10';
    $('#e-repeat').value = t ? (t.repeat || '') : '';
    chipText();
    $('#e-err').textContent = '';
    $('#e-delete').classList.toggle('hide', !t);
    $('#toast').classList.remove('on');
    $('#sheet').classList.add('on');
    $('#e-timebox').insertBefore($('.wheels'), $('#e-notime'));
    setTimeOn(mv || !(t && !t.time));
    // moving a reminder starts an hour later than it was
    const later = t && t.time ? pad(Math.floor(Math.min(minsOf(t.time) + 60, 23 * 60 + 45) / 60)) + ':' + pad(Math.min(minsOf(t.time) + 60, 23 * 60 + 45) % 60) : nextHour();
    setWheelTime(mv ? later : t && t.time ? t.time : nextHour());
  }
  /** Saves the day and time picked for a reminder being moved (from a ringing alarm). */
  function moveFromSheet() {
    const t = editing && findTask(editing.id), from = (editing && editing.day) || today();
    const to = $('#e-date').value || from, time = wheelTime();
    closeEditor();
    if (!t) return;
    snapshot();
    if (t.repeat) { const nt = moveTask(t, from, to); updateTask(nt, { time }); }
    else { updateTask(t, { date: to, time }); t.done = false; }
    commit('Moved to ' + (to === today() ? '' : friendlyDay(to).replace(/, \d+ \w+( \d{4})?$/, '') + ', ') + fmt12(time), true);
  }
  function ringMove() {
    const r = ring;
    if (!r) return;
    if (locked) { needUnlock(ringMove); return; }
    try { N.ringAction('dismiss', JSON.stringify(r)); } catch (e) { }
    ring = null;
    try { N.ringClosed(); } catch (e) { }
    load();
    stack.length = 0;
    show('today', false);
    const t = findTask(r.taskId);
    if (t) openEditor(t, r.day || today(), 'move'); else toast("That reminder isn't there any more");
  }

  // ---------- tiny add bar ----------
  let quick = null;
  function qWheelOn() { return !$('#q-wheelslot').classList.contains('hide'); }
  function qText() {
    if (!quick) return;
    const t = quick.timeOn ? (qWheelOn() ? wheelTime() : quick.time) : '';
    $('#q-time').textContent = t ? fmt12full(t).toUpperCase().replace(/(AM|PM)$/, ' $1') : 'Any time';
    $('#q-time').classList.toggle('on', qWheelOn());
    $('#q-daytxt').textContent = friendlyDay($('#q-date').value || today()).replace(/, \d+ \w+( \d{4})?$/, (m) => (/^(Today|Tomorrow|Yesterday)/.test(friendlyDay($('#q-date').value || today())) ? '' : m));
    const r = $('#q-remind'), p = $('#q-repeat');
    $('#q-remtxt').textContent = r.options[r.selectedIndex] ? r.options[r.selectedIndex].text : 'Alarm 10 min before';
    $('#q-reptxt').textContent = p.options[p.selectedIndex] ? p.options[p.selectedIndex].text : "Doesn't repeat";
    $('#q-remind').parentElement.classList.toggle('hide', !quick.timeOn);
    $('#q-notime').classList.toggle('hide', !quick.timeOn);
  }
  function qWheel(on) {
    const slot = $('#q-wheelslot');
    if (on) {
      slot.appendChild($('.wheels'));
      slot.classList.remove('hide');
      setWheelTime(quick.time);
      $('#q-what').blur();
    } else {
      if (qWheelOn()) quick.time = wheelTime();
      slot.classList.add('hide');
    }
    qText();
  }
  function openQuick(day, task, wheel) {
    closeEditor();
    quick = { id: task ? task.id : null, timeOn: task ? !!task.time : true, time: task && task.time ? task.time : nextHour() };
    $('#q-what').value = task ? task.title : '';
    $('#q-date').value = task ? task.date : (day || today());
    $('#q-remind').value = task ? (task.remind == null ? (task.time ? '' : String(S.settings.defaultRemind)) : String(task.remind)) : String(S.settings.defaultRemind);
    if ($('#q-remind').selectedIndex < 0) $('#q-remind').value = '10';
    $('#q-repeat').value = task ? (task.repeat || '') : '';
    $('#q-more').classList.add('hide');
    $('#q-chev').classList.remove('open');
    $('#q-chev').setAttribute('aria-expanded', 'false');
    $('#toast').classList.remove('on');
    $('#quick').classList.add('on'); document.documentElement.classList.add('qon');
    $('#q-wheelslot').classList.add('hide');
    if (wheel) { quick.timeOn = true; qWheel(true); } else { qText();  }
    quickLinks();
  }
  function closeQuick() { $('#quick').classList.remove('on'); document.documentElement.classList.remove('qon'); $('#q-what').blur(); quick = null; quickLinks(); setTimeout(clearFab, 60); }
  /** The microphone floats over the page: if it would cover "+ Add a reminder", the page slides up just enough to free it. */
  function clearFab() {
    if (cur !== 'today') return;
    const sc = $('#s-today .scroll'), a = $('#s-today .addbtn'), f = $('#t-talk');
    if (!sc || !a || !f || !f.offsetParent) return;
    const ar = a.getBoundingClientRect(), fr = f.getBoundingClientRect(), need = ar.bottom - (fr.top - 14);
    if (need > 0 && ar.top < fr.bottom) sc.scrollBy({ top: need, behavior: 'smooth' });
  }
  function saveQuick() {
    if (!quick) return;
    const title = $('#q-what').value.trim();
    if (!title) { $('#q-what').placeholder = 'Type what to remember'; return; }
    const time = quick.timeOn ? (qWheelOn() ? wheelTime() : quick.time) : '';
    const rv = $('#q-remind').value;
    const f = { title, date: $('#q-date').value || today(), time, remind: time ? (rv === '' ? -1 : Number(rv)) : null, repeat: $('#q-repeat').value || null };
    snapshot();
    let t = quick.id && findTask(quick.id);
    const editingOne = !!t;
    if (t) updateTask(t, f); else t = addTask(f);
    closeQuick();
    commit(editingOne ? 'Updated' : '', editingOne);
  }
  // ---------- swipe left/right: anywhere in the reminders area changes day, on the month grid changes month ----------
  let pullY = null, pushY = null;
  const calWide = () => document.documentElement.classList.contains('wide');
  const foldCal = () => { calOpen = false; renderCalendar(); const sc = $('#s-calendar .scroll'); if (sc) sc.scrollTop = 0; };
  document.addEventListener('pointerdown', (e) => {
    const onCal = cur === 'calendar' && !calYear && !calWide() && e.target.closest('#s-calendar') && !e.target.closest('input,textarea,select');
    pullY = onCal && !calOpen && ($('#s-calendar .scroll').scrollTop || 0) <= 0 ? e.clientY : null;
    pushY = onCal && calOpen && e.target.closest('#c-grid,.calhead,.dows') ? e.clientY : null; // push the month up to hide it
  }, true);
  document.addEventListener('pointermove', (e) => {
    if (pullY != null && e.clientY - pullY > 70) { pullY = null; calOpen = true; renderCalendar(); }
    if (pushY != null && pushY - e.clientY > 70) { pushY = null; foldCal(); }
  }, true);
  document.addEventListener('pointerup', () => { pullY = pushY = null; }, true);
  // On a phone the page takes a vertical drag over as a scroll and stops sending pointer moves,
  // so the finger is read from touch events, which keep coming. The list follows the finger a little.
  let tPull = null, tPush = null;
  const calList = () => $('#c-plan') || $('#s-calendar .scroll');
  const calTop = () => { const sc = $('#s-calendar .scroll'); return !sc || sc.scrollTop <= 0; };
  document.addEventListener('touchstart', (e) => {
    tPull = tPush = null;
    if (e.touches.length !== 1 || cur !== 'calendar' || calYear || calWide()) return;
    const t = e.target, y = e.touches[0].clientY, x = e.touches[0].clientX;
    if (!t.closest || !t.closest('#s-calendar') || t.closest('input,textarea,select')) return;
    if (!calOpen && calTop()) tPull = { x, y, done: false };
    else if (calOpen && t.closest('#c-grid,.calhead,.dows')) tPush = { x, y };
  }, { capture: true, passive: true });
  document.addEventListener('touchmove', (e) => {
    const p = e.touches[0];
    if (tPull && !tPull.done) {
      const dy = p.clientY - tPull.y, dx = p.clientX - tPull.x;
      if (Math.abs(dx) > Math.abs(dy) || !calTop()) { tPull = null; const l = calList(); if (l) { l.style.transform = ''; } return; }
      const l = calList(); if (l && dy > 0) { l.style.transition = 'none'; l.style.transform = `translateY(${Math.min(48, dy * 0.4)}px)`; }
      if (dy > 64) { tPull.done = true; if (l) { l.style.transition = ''; l.style.transform = ''; } calOpen = true; renderCalendar(); }
    } else if (tPush) {
      const dy = tPush.y - p.clientY;
      if (dy > 64 && dy > Math.abs(p.clientX - tPush.x)) { tPush = null; foldCal(); }
    }
  }, { capture: true, passive: true });
  const tEnd = () => { if (tPull && !tPull.done) { const l = calList(); if (l) { l.style.transition = 'transform .18s ease'; l.style.transform = ''; } } tPull = tPush = null; };
  document.addEventListener('touchend', tEnd, true);
  document.addEventListener('touchcancel', tEnd, true);
  let pushW = 0, pushWAt = 0;
  window.addEventListener('wheel', (e) => { // two fingers up over the month hides it again
    if (cur !== 'calendar' || !calOpen || calYear || calWide() || Math.abs(e.deltaY) <= Math.abs(e.deltaX) || e.deltaY <= 0) return;
    if (!(e.target.closest && e.target.closest('#c-grid,.calhead,.dows'))) return;
    e.preventDefault();
    if (e.timeStamp - pushWAt > 300) pushW = 0;
    pushWAt = e.timeStamp; pushW += e.deltaY;
    if (pushW > 40) { pushW = 0; foldCal(); }
  }, { passive: false });
  let pullW = 0, pullWAt = 0;
  window.addEventListener('wheel', (e) => {
    if (cur !== 'calendar' || calOpen || Math.abs(e.deltaY) <= Math.abs(e.deltaX) || e.deltaY >= 0) return;
    if (($('#s-calendar .scroll').scrollTop || 0) > 0) return;
    if (e.timeStamp - pullWAt > 300) pullW = 0;
    pullWAt = e.timeStamp; pullW += -e.deltaY;
    if (pullW > 40) { pullW = 0; calOpen = true; renderCalendar(); }
  }, { passive: true });
  let swipeState = null, suppressClick = false;
  document.addEventListener('pointerdown', (e) => {
    if (e.target.closest('input,select,textarea,.wheel,#quick,#sheet,#movesheet,#rowmenu,#vbmenu,#vb-stage.zoomed,#s-list')) { swipeState = null; return; }
    const month = e.target.closest('#c-grid,#c-year,.calhead');
    const list = month ? null : e.target.closest('#s-today .plan,#s-today .top,#c-plan');
    const inPlan = !month && e.target.closest('#s-plan .scroll');
    const zone = inPlan ? $('#p-body') : month ? (calYear ? $('#c-year') : $('#c-grid')) : list;
    swipeState = zone ? { list: zone, month: !!month, plan: !!inPlan, x: e.clientX, y: e.clientY, dx: 0, active: false, id: e.pointerId } : null;
  }, true);
  document.addEventListener('pointermove', (e) => {
    const st = swipeState;
    if (!st || e.pointerId !== st.id) return;
    const dx = e.clientX - st.x, dy = e.clientY - st.y;
    if (!st.active) {
      if (Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.5) { st.active = true; clearTimeout(pressTimer); st.list.style.transition = 'none'; }
      else { if (Math.abs(dx) > 10 || Math.abs(dy) > 10) clearTimeout(pressTimer); if (Math.abs(dy) > 14) swipeState = null; return; }
    }
    st.dx = dx;
    st.list.style.transform = `translateX(${dx * 0.6}px)`;
    st.list.style.opacity = String(Math.max(0.35, 1 - Math.abs(dx) / 500));
  }, true);
  function endSwipe() {
    const st = swipeState;
    swipeState = null;
    if (!st || !st.active) return;
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 350);
    let go = Math.abs(st.dx) > 60 ? (st.dx < 0 ? 1 : -1) : 0;
    const nv = st.plan && swipeTo(go);
    if (st.plan && !nv) go = 0;
    st.list.style.transition = 'transform .16s ease, opacity .16s ease';
    if (!go) { st.list.style.transform = ''; st.list.style.opacity = ''; return; }
    st.list.style.transform = `translateX(${go > 0 ? -60 : 60}px)`;
    st.list.style.opacity = '0';
    if (st.plan) {
      setTimeout(() => {
        planView(nv);
        scrollPlanTop();
        const el = $('#p-body');
        el.style.transition = 'none';
        el.style.transform = `translateX(${go > 0 ? 60 : -60}px)`;
        requestAnimationFrame(() => requestAnimationFrame(() => { el.style.transition = 'transform .18s ease, opacity .18s ease'; el.style.transform = ''; el.style.opacity = ''; }));
      }, 150);
      return;
    }
    if (st.month) {
      // next or previous month (or year, in the year view)
      setTimeout(() => {
        viewMonth = calYear ? new Date(viewMonth.getFullYear() + go, viewMonth.getMonth(), 1) : new Date(viewMonth.getFullYear(), viewMonth.getMonth() + go, 1);
        renderCalendar();
        const el = calYear ? $('#c-year') : $('#c-grid');
        el.style.transition = 'none';
        el.style.transform = `translateX(${go > 0 ? 60 : -60}px)`;
        el.style.opacity = '0';
        requestAnimationFrame(() => requestAnimationFrame(() => {
          el.style.transition = 'transform .18s ease, opacity .18s ease';
          el.style.transform = '';
          el.style.opacity = '';
        }));
      }, 150);
      return;
    }
    setTimeout(() => {
      const base = cur === 'today' ? today() : selDay;
      selDay = addDays(base, go);
      const p = parse(selDay);
      viewMonth = new Date(p.getFullYear(), p.getMonth(), 1);
      calYear = false;
      if (cur !== 'calendar') { stack.length = 0; show('calendar', false); } else renderCalendar();
      const list = $('#c-plan');
      if (st.list !== list) { st.list.style.transition = 'none'; st.list.style.transform = ''; st.list.style.opacity = ''; }
      list.style.transition = 'none';
      list.style.transform = `translateX(${go > 0 ? 60 : -60}px)`;
      list.style.opacity = '0';
      requestAnimationFrame(() => requestAnimationFrame(() => {
        list.style.transition = 'transform .18s ease, opacity .18s ease';
        list.style.transform = '';
        list.style.opacity = '';
      }));
    }, 150);
  }
  document.addEventListener('pointerup', endSwipe, true);
  document.addEventListener('pointercancel', endSwipe, true);
  document.addEventListener('click', (e) => { if (suppressClick) { e.stopPropagation(); e.preventDefault(); } }, true);

  // ---------- priority: hold a reminder, then drag it right ----------
  let toastMore = null;
  /** Star a reminder (tap its star, or hold it). A new star asks which goal it is for, when there are goals that week or month. */
  function starTask(t) { toggleStar(t); } // holding a reminder just stars it (or unstars it)
  /** Tapping a reminder's star: which goal it's for, or take the star off. */
  function starOptions(t, day) {
    if (!goalsForDay(day).length) { toast('Starred. No goals cover this day yet', false, { label: 'Remove star', fn: () => toggleStar(t) }); return; }
    goalPick(t, day, true);
  }
  function toggleStar(t) {
    snapshot();
    t.star = !t.star;
    if (!t.star) delete t.star;
    commit(t.star ? 'Priority' : 'No longer a priority', true);
  }
  // ---------- the More menu: delete or edit ----------
  let menuFor = null;
  function openRowMenu(t, day) {
    menuFor = { id: t.id, day };
    $('#r-mtitle').textContent = t.title;
    $('#r-delete').textContent = t.repeat ? 'Delete this day only' : 'Delete';
    $('#r-deleteall').classList.toggle('hide', !t.repeat);
    $('#toast').classList.remove('on');
    $('#rowmenu').classList.add('on');
  }
  function closeRowMenu() { $('#rowmenu').classList.remove('on'); menuFor = null; }
  function deleteFromMenu(all) {
    const t = menuFor && findTask(menuFor.id), day = menuFor && menuFor.day;
    closeRowMenu();
    if (!t) return;
    snapshot();
    if (t.repeat && !all) { skipDay(t, day); commit('Removed for this day · in History', true); }
    else { deleteTask(t); commit('Deleted · in History', true); }
    if (cur === 'list') goBack();
  }
  function closeEditor() { $('#sheet').classList.remove('on'); editing = null; }

  // digital time wheels: hour, minutes, AM/PM
  const ITEM = 50;
  let wheelMins = [], timeOn = true;
  function fillWheel(el, items) {
    el.innerHTML = '<div class="pad"></div>' + items.map((v, i) => `<div class="it" data-i="${i}">${v}</div>`).join('') + '<div class="pad"></div>';
  }
  function wheelIndex(el) { return Math.max(0, Math.min(el.querySelectorAll('.it').length - 1, Math.round(el.scrollTop / ITEM))); }
  function markWheel(el) { const i = wheelIndex(el); el.querySelectorAll('.it').forEach((x, j) => x.classList.toggle('on', j === i)); }
  function setWheel(el, i, smooth) { el.scrollTo({ top: i * ITEM, behavior: smooth ? 'smooth' : 'auto' }); markWheel(el); }
  ['#w-h', '#w-m', '#w-ap'].forEach((sel) => {
    const el = $(sel);
    let t = null;
    el.addEventListener('scroll', () => { markWheel(el); if (sel === '#w-h') checkHourFlip(); clearTimeout(t); t = setTimeout(() => { setWheel(el, wheelIndex(el), true); if (quick && qWheelOn()) qText(); }, 140); });
    el.addEventListener('click', (e) => { const it = e.target.closest('.it'); if (it) setWheel(el, Number(it.dataset.i), true); });
  });
  // Hour wheel: repeats 1-12 many times so scrolling wraps. Crossing a 12/1 boundary toggles AM/PM.
  const HOUR_CYCLES = 20; // 20 × 12 = 240 slots, plenty of scroll room
  const HOUR_MID_CYCLE = 10; // start in the middle so user can scroll both ways
  let lastHourCycle = HOUR_MID_CYCLE; // track which cycle we're in to detect AM/PM flips
  function fillHourWheel() {
    const hours = [];
    for (let c = 0; c < HOUR_CYCLES; c++) for (let i = 1; i <= 12; i++) hours.push(String(i));
    fillWheel($('#w-h'), hours);
  }
  function hourToIndex(h12) { return HOUR_MID_CYCLE * 12 + (h12 - 1); }
  function indexToHour(i) { return (i % 12) + 1; }
  function indexToCycle(i) { return Math.floor(i / 12); }

  function setWheelTime(hhmm) {
    let [h, m] = hhmm.split(':').map(Number);
    wheelMins = Array.from({ length: 12 }, (_, i) => i * 5);
    if (!wheelMins.includes(m)) { wheelMins.push(m); wheelMins.sort((a, b) => a - b); }
    fillHourWheel();
    fillWheel($('#w-m'), wheelMins.map(pad));
    fillWheel($('#w-ap'), ['AM', 'PM']);
    const startIdx = hourToIndex((h % 12) || 12);
    lastHourCycle = indexToCycle(startIdx);
    requestAnimationFrame(() => {
      setWheel($('#w-h'), startIdx);
      setWheel($('#w-m'), wheelMins.indexOf(m));
      setWheel($('#w-ap'), h < 12 ? 0 : 1);
    });
  }
  // Detect AM/PM flip when hour wheel crosses a 12/1 boundary
  function checkHourFlip() {
    const idx = wheelIndex($('#w-h'));
    const cycle = indexToCycle(idx);
    if (cycle !== lastHourCycle) {
      // Each cycle boundary means crossing 12→1 or 1→12, toggle AM/PM
      const flips = Math.abs(cycle - lastHourCycle);
      if (flips % 2 === 1) {
        const apIdx = wheelIndex($('#w-ap'));
        setWheel($('#w-ap'), apIdx === 0 ? 1 : 0, true);
      }
      lastHourCycle = cycle;
    }
  }
  function wheelTime() {
    const idx = wheelIndex($('#w-h'));
    const h12 = indexToHour(idx), m = wheelMins[wheelIndex($('#w-m'))] || 0, pm = wheelIndex($('#w-ap')) === 1;
    const h = (h12 % 12) + (pm ? 12 : 0);
    return pad(h) + ':' + pad(m);
  }
  function setTimeOn(on) {
    timeOn = on;
    $('#e-timebox').classList.toggle('hide', !on);
    $('#e-anytime').classList.toggle('hide', on);
    $('#e-remindchip').classList.toggle('hide', !on);
  }
  function chipText() {
    const r = $('#e-remind'), p = $('#e-repeat');
    $('#e-remindtxt').textContent = r.options[r.selectedIndex] ? r.options[r.selectedIndex].text : '10 min before';
    $('#e-repeattxt').textContent = p.options[p.selectedIndex] ? p.options[p.selectedIndex].text : "Doesn't repeat";
  }
  function nextHour() { const d = new Date(); return pad((d.getHours() + 1) % 24) + ':00'; }
  function friendlyDay(d) {
    const p = parse(d), td = today();
    const base = p.getDate() + ' ' + MON[p.getMonth()];
    if (d === td) return 'Today, ' + base;
    if (d === addDays(td, 1)) return 'Tomorrow, ' + base;
    if (d === addDays(td, -1)) return 'Yesterday, ' + base;
    return DOW[p.getDay()] + ', ' + base + (p.getFullYear() !== new Date().getFullYear() ? ' ' + p.getFullYear() : '');
  }
  function dayText() { const v = $('#e-date').value || today(); $('#e-daytxt').textContent = friendlyDay(v); }

  // ---------- move to another day ----------
  let moving = null;
  function nextWeekday(from, wd) { const p = parse(from); let n = (wd - p.getDay() + 7) % 7; if (n === 0) n = 7; return addDays(from, n); }
  function openMove(t, from) {
    moving = { id: t.id, from };
    $('#m-title').textContent = 'Move “' + t.title + '” to…';
    const back = addDays(from, -1);
    const opts = [[from === today() ? 'Back to yesterday' : 'Back one day', back]];
    $('#m-opts').innerHTML = opts.map(([l, d]) => `<button data-moveto="${d}"><b>${esc(l)}</b><span>${esc(friendlyDay(d))}</span></button>`).join('');
    $('#m-date').value = addDays(from, 1);
    $('#toast').classList.remove('on');
    $('#movesheet').classList.add('on');
  }
  function closeMove() { $('#movesheet').classList.remove('on'); moving = null; }
  function doMove(to) {
    const t = moving && findTask(moving.id);
    if (!t || !validDate(to)) { closeMove(); return; }
    const from = moving.from;
    closeMove();
    if (to === from) return;
    snapshot(); moveTask(t, from, to);
    commit('Moved to ' + friendlyDay(to).replace(/, \d+ \w+( \d{4})?$/, ''), true);
  }
  // long-press on the move arrow opens the date choices; a normal tap moves to the next day
  let pressTimer = null, longPressed = false;
  document.addEventListener('pointerdown', (e) => {
    const b = e.target.closest('[data-move],[data-edit]');
    if (!b) return;
    longPressed = false;
    clearTimeout(pressTimer);
    pressTimer = setTimeout(() => {
      longPressed = true;
      try { navigator.vibrate && navigator.vibrate(30); } catch (er) { }
      const t = findTask(b.dataset.move || b.dataset.edit);
      if (!t) return;
      if (b.dataset.move) openMove(t, b.dataset.day);
      else { suppressClick = true; setTimeout(() => { suppressClick = false; longPressed = false; }, 400); starTask(t, b.dataset.day || today()); }
    }, 480);
    pressAt = { x: e.clientX, y: e.clientY };
  });
  // ---------- hold a reminder until it lifts, then drag: right is priority, left is delete ----------
  let pressAt = null, lift = null;
  const LIFT_GO = 64;
  function liftRow(b, t, e) {
    const row = b.closest('.row,.wr') || b, q = row.getBoundingClientRect(), gap = Math.max(0, 48 - q.height);
    const r = { left: q.left, width: q.width, top: q.top - gap / 2, height: q.height + gap };
    swipeState = null;
    const bed = document.createElement('div');
    bed.id = 'liftbed';
    bed.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px`;
    bed.innerHTML = `<span class="lfi star">${ICON_STAR}</span><span class="lfi bin">${ICON_TRASH}</span><div class="lfcard"><b>${esc(stripLinks(t.title) || t.title)}</b><span>${t.time ? esc(fmt12full(t.time)) : ''}</span></div>`;
    document.body.appendChild(bed);
    row.style.visibility = 'hidden';
    lift = { id: t.id, day: b.dataset.day, plan: !!b.closest('#s-plan'), row, bed, card: bed.querySelector('.lfcard'), pid: e.pointerId, x: pressAt.x, dx: 0, go: 0, far: false };
  }
  document.addEventListener('pointermove', (e) => {
    if (pressAt && !lift && Math.hypot(e.clientX - pressAt.x, e.clientY - pressAt.y) > 10) clearTimeout(pressTimer);
    if (!lift || e.pointerId !== lift.pid) return;
    lift.dx = e.clientX - lift.x;
    if (Math.abs(lift.dx) > 10) lift.far = true;
    lift.card.style.transform = `translateX(${lift.dx}px)`;
    const go = lift.dx > LIFT_GO ? 1 : lift.dx < -LIFT_GO ? -1 : 0;
    if (go !== lift.go) {
      lift.go = go;
      lift.bed.classList.toggle('star', go > 0);
      lift.bed.classList.toggle('bin', go < 0);
      if (go) try { navigator.vibrate && navigator.vibrate(15); } catch (er) { }
    }
  });
  document.addEventListener('touchmove', (e) => { if (lift && e.cancelable) e.preventDefault(); }, { passive: false });
  function dropRow(ok) {
    const l = lift;
    if (!l) return;
    lift = null;
    l.bed.remove();
    l.row.style.visibility = '';
    suppressClick = true;
    setTimeout(() => { suppressClick = false; longPressed = false; }, 350);
    const t = findTask(l.id);
    if (!ok || !t) return;
    if (l.go > 0) toggleStar(t);
    else if (l.go < 0) {
      if (t.repeat) openRowMenu(t, l.day);
      else { snapshot(); deleteTask(t); commit('Deleted', true); }
    } else if (l.plan && !l.far) goalPick(t, l.day);
  }
  document.addEventListener('pointerup', (e) => { if (lift && e.pointerId === lift.pid) dropRow(true); });
  document.addEventListener('pointercancel', (e) => { if (lift && e.pointerId === lift.pid) dropRow(false); });
  window.addEventListener('blur', () => dropRow(false));
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => document.addEventListener(ev, () => clearTimeout(pressTimer)));
  document.addEventListener('contextmenu', (e) => { if (e.target.closest('[data-move],[data-edit],[data-pmonth]')) e.preventDefault(); });
  // a tap anywhere else closes a goal's three-dot menu
  document.addEventListener('click', (e) => { if (goalMenu && !e.target.closest('.gpop,.gdots')) { goalMenu = null; if (cur === 'plan') setTimeout(() => { if (cur === 'plan') renderPlan(); }, 0); } });
  $('#spansheet').addEventListener('click', (e) => { if (e.target === $('#spansheet')) closeSpan(); });
  $('#vsheet').addEventListener('keydown', (e) => { if (e.key !== 'Enter') return; if (e.target.id === 'ms-in') { e.preventDefault(); e.target.blur(); } if (e.target.id === 'wk-in') { e.preventDefault(); saveWeekGoal(wkForm); } });
  // A tap closes a pop-up only if it also began outside the card: when the keyboard closes mid-tap the card shifts,
  // and a tap that began on Save must not count as a tap outside.
  let downEl = null;
  document.addEventListener('pointerdown', (e) => { downEl = e.target; }, true);
  const downOn = (id) => !downEl || downEl.id === id;
  // Save buttons keep the text box focused, so the keyboard doesn't close and move things under the finger
  // Any button in a pop-up keeps the text box focused during the tap, so the keyboard can't close and shift things under the finger;
  // after a choice (a week, a day) the keyboard closes, once the tap has landed
  document.addEventListener('mousedown', (e) => {
    const a = document.activeElement;
    if (!a || !/^(INPUT|TEXTAREA)$/.test(a.tagName) || e.target.closest('input, select, textarea')) return;
    const b = e.target.closest('button, [role="button"]');
    if (b && b.closest('#quick, #mosheet, #wksheet, #spansheet, #vsheet, #goalsheet, #sheet, #askweek, #goalpick, #s-list, #c-goals')) e.preventDefault();
  }, true);
  const settleKeyboard = () => setTimeout(() => { const a = document.activeElement; if (a && /^(INPUT|TEXTAREA)$/.test(a.tagName)) a.blur(); }, 0);
  $('#vsheet').addEventListener('click', (e) => { if (e.target.id === 'vsheet' && downOn('vsheet')) closeVision(); });
  $('#sp-in').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); spanYes(); } });

  // ---------- tap a reminder: its checklist opens ----------
  // Close list modal when clicking backdrop on desktop
  $('#s-list').addEventListener('click', (e) => { if (e.target === $('#s-list')) goBack(); });
  let listOpen = null;
  // the three dots on the card: share and delete, icons only
  function listMenu() { /* share and delete sit in the card's corner now: nothing to open */ }
  // on click, not on touch down: closing it moves the card under the finger
  function openList(t, day) {
    listMenu(false);
    listOpen = { id: t.id, day: day || today() };
    $('#l-addrow').classList.add('hide');
    $('#l-add').classList.remove('hide');
    $('#l-addtitle').classList.remove('hide');
    $('#l-input').value = '';
    show('list');
    const sc = $('#s-list .scroll'); if (sc) sc.scrollTop = 0;
    // Focus during the tap itself: iPhones only open the keyboard for a focus made inside the tap.
    const focusTitle = () => { const ti = $('#l-titleinput'); if (ti && document.activeElement !== ti) { ti.focus(); try { ti.setSelectionRange(ti.value.length, ti.value.length); } catch (e) { } } };
    
    
  }
  function renderList() {
    const t = listOpen && findTask(listOpen.id);
    if (!t) return;
    if (!t.repeat) listOpen.day = t.date;
    const day = listOpen.day;
    if (!$('#l-titleinput')) {
      // Desktop: always-editable title input
      const input = document.createElement('input');
      input.id = 'l-titleinput';
      input.value = t.title;
      input.maxLength = 140;
      input.setAttribute('enterkeyhint', 'done');
      input.setAttribute('aria-label', 'Reminder title');
      $('#l-title').classList.add('hide');
      $('#l-rename').classList.add('hide');
      $('#l-title').after(input);
      const pill = document.createElement('button');
      pill.id = 'l-timepill'; pill.type = 'button'; pill.className = 'qtime';
      pill.setAttribute('aria-label', 'Change day, time and alarm');
      pill.addEventListener('click', () => { const tt = listOpen && findTask(listOpen.id); if (tt) openEditor(tt, listOpen.day); });
      const ok = document.createElement('button');
      ok.id = 'l-ok'; ok.type = 'button'; ok.className = 'qsave';
      ok.setAttribute('aria-label', 'Done');
      ok.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
      ok.addEventListener('click', () => { input.blur(); goBack(); });
      input.after(pill); pill.after(ok);
      const save_ = () => {
        const v = input.value.trim(), now = findTask(t.id);
        if (now && v && v !== now.title) { snapshot(); updateTask(now, { title: v }); commit('Renamed', true); }
      };
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } });
      input.addEventListener('input', () => linksSoon(renderLinks));
      input.addEventListener('blur', save_);
    } else {
      $('#l-titleinput').value = t.title;
    }
    { const pl = $('#l-timepill'); if (pl) pl.textContent = (t.time ? fmt12full(t.time).toUpperCase().replace(/(AM|PM)$/, ' $1') : 'Any time') + (t.repeat ? ' · ' + (t.repeat === 'daily' ? 'Daily' : t.repeat === 'weekdays' ? 'Weekdays' : 'Every ' + DOW[parse(t.date).getDay()].slice(0, 3)) : ''); }
    const meta = [friendlyDay(day).replace(/^(Today|Tomorrow|Yesterday), .*/, '$1') + (t.time ? ', ' + fmt12full(t.time) : ', any time')];
    if (t.time && t.remind != null) meta.push(remindLabel(t.remind));
    if (repeatLabel(t)) meta.push(repeatLabel(t));
    $('#l-meta').innerHTML = ICON_BELL + '<span>' + esc(meta.join(' · ')) + '</span>';
    const c = stepCount(t, day);
    $('#l-prog').classList.toggle('hide', !c.total);
    if (c.total) {
      $('#l-done').textContent = `${c.done} of ${c.total} done`;
      $('#l-left').textContent = c.done === c.total ? 'All done' : `${c.total - c.done} left`;
      $('#l-barfill').style.width = Math.round(100 * c.done / c.total) + '%';
    }
    const all = stepsOf(t);
    $('#l-steps').innerHTML = all.length ? all.map((s, i) => {
      if (s.head) {
        // how many of the steps under this title are done
        let n = 0, dn = 0;
        for (let j = i + 1; j < all.length && !all[j].head; j++) { n++; if (stepDone(t, all[j], day)) dn++; }
        return `<div class="step head">
        <button class="sbtn" data-step="${esc(s.id)}" aria-label="Title: ${esc(s.text)}. Tap to rename"><span class="stx">${esc(s.text)}</span>${n ? `<span class="hcount">${dn}/${n}</span>` : ''}</button>
        <span class="sgrip" data-grip="${esc(s.id)}" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg></span>
        <button class="sdel" data-stepdel="${esc(s.id)}" aria-label="Delete title: ${esc(s.text)}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      </div>`;
      }
      const d = stepDone(t, s, day);
      return `<div class="step${d ? ' done' : ''}">
        <button class="sbtn" data-step="${esc(s.id)}" role="checkbox" aria-checked="${d}"><span class="sbox">${d ? ICON_CHECK : ''}</span><span class="stx">${linkify(s.text)}</span></button>
        <span class="sgrip" data-grip="${esc(s.id)}" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg></span>
        <button class="sdel" data-stepdel="${esc(s.id)}" aria-label="Delete checklist item: ${esc(s.text)}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      </div>`;
    }).join('') : '';
    $('#l-hint').classList.toggle('hide', !c.total);
    // what it is for, in one quiet line; tap a name to open that goal
    const gl = new Map();
    goalsOfTask(t, day).forEach((x) => { gl.set(x.g.id, x.g); goalsAbove(x.g).forEach((p, id) => { if (!goalsAbove(p.g).size) gl.set(id, p.g); }); });
    gl.clear(); goalsOfTask(t, day).forEach((x) => { const chain = [x].concat([...goalsAbove(x.g).values()]); const mo = chain.find((c) => /^[ms]/.test(c.key) && !c.g.vb), vi = chain.find((c) => c.key[0] === 'y' || c.g.vb); const p = mo || vi || x; gl.set(p.g.id, Object.assign({}, p.g, { t: p.g.t + (mo ? ' (' + goalKeyLabel(mo.key).replace(/ \d{4}$/, '') + ')' : vi ? ' (vision)' : '') })); });
    $('#l-goals').innerHTML = gl.size ? `<div class="lgp">${[...gl.values()].map((g) => `<button type="button" class="lgn" data-goal="${esc(g.id)}" aria-label="Open the goal this is for: ${esc(g.t)}">${esc(g.t)}</button>`).join('<span class="lgsep" aria-hidden="true">·</span>')}</div>` : '';
    renderLinks();
    $('#l-delete').innerHTML = ICON_TRASH.replace('width="16" height="16"', 'width="22" height="22"');
    $('#l-delete').setAttribute('aria-label', t.repeat ? 'Delete, choose this day or every repeat' : 'Delete this reminder');
  }
  let addMode = 'step';
  function setAddMode(m) {
    addMode = m;
    $('#l-addrow').classList.toggle('titlemode', m === 'title');
    $('#l-input').placeholder = m === 'title' ? 'Type a title, like Morning or Calls' : 'Type a checklist item';
    $('#l-input').setAttribute('aria-label', m === 'title' ? 'New title' : 'New checklist item');
  }
  function openAddStep(mode) {
    setAddMode(mode || 'step');
    $('#l-addrow').classList.remove('hide');
    $('#l-add').classList.add('hide');
    $('#l-addtitle').classList.add('hide');
    setTimeout(() => { $('#l-addrow').scrollIntoView({ block: 'nearest' }); }, 30);
  }
  function addStepFromInput(keepOpen) {
    const t = listOpen && findTask(listOpen.id);
    const v = $('#l-input').value.trim();
    if (t && v) {
      // pasted lines become separate steps; after a title, the next ones are its steps
      addSteps(t, v.split(/\n+/), listOpen.day, addMode === 'title');
      $('#l-input').value = '';
      if (addMode === 'title') setAddMode('step');
      save(); renderList(); renderAll();
    }
    if (!keepOpen) { $('#l-addrow').classList.add('hide'); $('#l-add').classList.remove('hide'); $('#l-addtitle').classList.remove('hide'); setAddMode('step'); }
    else setTimeout(() => { $('#l-input').focus(); $('#l-addrow').scrollIntoView({ block: 'nearest' }); }, 0);
  }
  function renameFromList() {
    const t = listOpen && findTask(listOpen.id);
    if (!t || $('#l-titleinput')) return;
    const input = document.createElement('input');
    input.id = 'l-titleinput';
    input.value = t.title;
    input.maxLength = 140;
    input.setAttribute('aria-label', 'Rename reminder');
    input.setAttribute('enterkeyhint', 'done');
    $('#l-title').classList.add('hide');
    $('#l-rename').classList.add('hide');
    $('#l-title').after(input);
    input.focus();
    try { input.setSelectionRange(input.value.length, input.value.length); } catch (e) { }
    let done = false;
    const finish = (keep) => {
      if (done) return;
      done = true;
      const v = input.value.trim();
      input.remove();
      $('#l-title').classList.remove('hide');
      $('#l-rename').classList.remove('hide');
      if (keep && v && v !== t.title) { snapshot(); updateTask(t, { title: v }); commit('Renamed', true); }
      renderList();
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); finish(true); } if (e.key === 'Escape') finish(false); });
    input.addEventListener('blur', () => finish(true));
  }

  // ---------- drag the grip to reorder checklist items ----------
  (() => {
    let drag = null;
    const box = () => $('#l-steps');
    box().addEventListener('pointerdown', (e) => {
      const g = e.target.closest('.sgrip'); if (!g) return;
      const row = g.closest('.step'); if (!row) return;
      e.preventDefault();
      try { g.setPointerCapture(e.pointerId); } catch (er) { }
      drag = { row, grip: g, y0: e.clientY, off: 0 };
      row.classList.add('dragging');
    });
    box().addEventListener('pointermove', (e) => {
      if (!drag) return;
      e.preventDefault();
      const { row } = drag;
      let dy = e.clientY - drag.y0;
      const prev = row.previousElementSibling, next = row.nextElementSibling;
      if (next && dy > next.offsetHeight / 2) { const h = next.offsetHeight; next.after(row); drag.y0 += h; dy -= h; }
      else if (prev && dy < -prev.offsetHeight / 2) { const h = prev.offsetHeight; prev.before(row); drag.y0 -= h; dy += h; }
      row.style.transform = `translateY(${dy}px)`;
    });
    const end = () => {
      if (!drag) return;
      const { row } = drag; drag = null;
      row.classList.remove('dragging'); row.style.transform = '';
      const t = listOpen && findTask(listOpen.id); if (!t) return;
      const ids = [...box().querySelectorAll('.sgrip')].map((x) => x.dataset.grip);
      const old = stepsOf(t).map((x) => x.id);
      if (ids.join() === old.join()) return;
      snapshot();
      t.steps = ids.map((id) => findStep(t, id)).filter(Boolean);
      save(); commit('Checklist reordered', true); renderList();
    };
    box().addEventListener('pointerup', end);
    box().addEventListener('pointercancel', end);
  })();
  function editStepText(t, s) {
    const btn = document.querySelector(`.sbtn[data-step="${s.id}"]`);
    const stx = btn && btn.querySelector('.stx');
    if (!stx || stx.querySelector('input')) return;
    const input = document.createElement('input');
    input.className = 'stx-edit';
    input.value = s.text;
    input.maxLength = 200;
    input.setAttribute('enterkeyhint', 'done');
    stx.textContent = '';
    stx.appendChild(input);
    input.focus();
    try { input.setSelectionRange(input.value.length, input.value.length); } catch (e) { }
    let done = false;
    const finish = (keep) => {
      if (done) return; done = true;
      const v = input.value.trim();
      if (keep && v && v !== s.text) { snapshot(); s.text = v; save(); commit('Checklist item renamed', true); }
      renderList();
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); finish(true); } if (e.key === 'Escape') finish(false); });
    input.addEventListener('blur', () => finish(true));
  }

  // ---------- history screen ----------
  let hFilter = 'all', emptyArmed = 0;
  const trashType = (e) => e.kind === 'goals' ? 'vision' : e.kind === 'step' ? 'step' : e.kind === 'task' && stepsOf(e.task).length ? 'checklist' : 'reminder';
  function clockOf(ms) { const d = new Date(ms); return fmt12(pad(d.getHours()) + ':' + pad(d.getMinutes())); }
  function shortDay(day) { const p = parse(day); return DOW[p.getDay()].slice(0, 3) + ' ' + p.getDate() + ' ' + MON[p.getMonth()].slice(0, 3); }
  function trashRow(e) {
    const type = trashType(e), when = ymd(new Date(e.at)) === today() ? clockOf(e.at) : shortDay(ymd(new Date(e.at)));
    let title, detail, icon, cls;
    if (e.kind === 'goals') {
      title = 'All visions, months and weeks'; detail = e.n + (e.n === 1 ? ' item' : ' items'); cls = 'stp';
      icon = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="1"/></svg>';
    } else if (e.kind === 'step') {
      title = e.step.text; detail = 'Step · ' + e.title; cls = 'stp';
      icon = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="4"/><path d="M8.5 12l2.5 2.5 4.5-5"/></svg>';
    } else if (e.kind === 'day') {
      title = e.title; detail = 'One day · ' + shortDay(e.day) + (e.time ? ', ' + fmt12(e.time) : ''); cls = 'rem';
      icon = ICON_BELL.replace(/width="13" height="13"/, 'width="18" height="18"');
    } else {
      const t = e.task, n = stepsOf(t).length;
      title = t.title;
      detail = (n ? 'Checklist · ' + n + (n === 1 ? ' step' : ' steps') : 'Reminder') + ' · ' + (t.repeat ? repeatLabel(t).replace('Repeats ', '') : shortDay(t.date) + (t.time ? ', ' + fmt12(t.time) : ''));
      cls = n ? '' : 'rem';
      icon = n ? ICON_LIST.replace(/width="13" height="13"/, 'width="18" height="18"') : ICON_BELL.replace(/width="13" height="13"/, 'width="18" height="18"');
    }
    return `<div class="hrow" data-type="${type}"><span class="hic ${cls}">${icon}</span><span class="htx"><b>${esc(title)}</b><span class="d">${esc(detail)} · ${esc(when)}</span></span><button class="restore" data-restore="${esc(e.tid)}" aria-label="Restore ${esc(title)}">Restore</button></div>`;
  }
  function renderHistory() {
    purgeTrash();
    const keep = Number(S.settings.keepDays) || 30;
    $('#h-sub').textContent = `Deleted items stay here for ${keep} days. Restore one to put it back where it was.`;
    $$('[data-hf]').forEach((b) => { const on = b.dataset.hf === hFilter; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
    const items = (S.trash || []).filter((e) => hFilter === 'all' || trashType(e) === hFilter);
    if (!items.length) {
      $('#h-body').innerHTML = `<div class="empty"><b>${S.trash.length ? 'Nothing here' : 'Nothing deleted'}</b>When you delete a reminder, a checklist or a step, it waits here for ${keep} days.</div>`;
      return;
    }
    const td = today(), yd = addDays(td, -1), groups = [['Today', []], ['Yesterday', []], ['Earlier', []]];
    items.forEach((e) => { const d = ymd(new Date(e.at)); groups[d === td ? 0 : d === yd ? 1 : 2][1].push(e); });
    $('#h-body').innerHTML = groups.filter((g) => g[1].length).map(([name, list]) =>
      `<section class="sec"><h2>${name}</h2><div class="box">${list.map(trashRow).join('')}</div></section>`).join('') +
      `<button class="emptyall" id="h-empty">${emptyArmed > Date.now() ? 'Tap again to delete for good' : 'Empty history'}</button>`;
  }

  // ---------- toast ----------
  let toastTimer = null;
  function toast(msg, canUndo, more) {
    toastMore = more || null;
    $('#toast-t').textContent = msg;
    $('#toast-undo').textContent = more ? more.label : 'Undo';
    $('#toast-undo').classList.toggle('hide', !canUndo && !more);
    $('#toast').classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => $('#toast').classList.remove('on'), 3500);
  }

  /** Days used to have goals; now they have priorities. A daily goal for today or later becomes a starred reminder
      (or stars the reminders it held), and what it helped is kept. Older ones stay as they are, out of sight.
      Gives the same result every time, so it isn't saved here: it goes out with the next real change. */
  function dayGoalsToPriorities() {
    const G = goalsMap(), td = today();
    Object.keys(G).forEach((k) => { if (byGoals(k)) G[k].forEach((g) => { g.links = []; g.done = false; }); });
    const keys = Object.keys(G).filter((k) => k[0] === 'd' && k.slice(2) >= td && G[k].length);
    if (!keys.length) return;
    keys.forEach((key) => {
      const k = key.slice(2);
      G[key].forEach((g) => {
        let ts = (g.links || []).map(findTask).filter(Boolean);
        if (ts.length) ts.forEach((t) => { t.star = true; });
        else if (!findTask('p' + g.id)) {
          const t = { id: 'p' + g.id, title: g.t, date: k, time: null, remind: null, repeat: null, notes: '', done: !!g.done, doneDates: [], skipDates: [], star: true, created: 1 };
          S.tasks.push(t); ts = [t];
        }
        (g.up || []).forEach((id) => { const f = findGoal(id); if (f && !byGoals(f.key)) f.g.links = [...new Set((f.g.links || []).concat(ts.map((t) => t.id)))]; });
      });
      delete G[key];
    });
  }
  function renderAll() {
    dayGoalsToPriorities();
    if (cur === 'today') renderToday();
    if (cur === 'calendar') renderCalendar();
    if (cur === 'list') renderList();
    if (cur === 'history') renderHistory();
    if (cur === 'plan' || (cur === 'list' && base === 'plan')) renderPlan();
  }

  // ---------- speech ----------
  // Speech goes out one sentence at a time, so replies can start before they are finished,
  // and Pause can resume from the sentence it stopped on.
  let sp = null, speakSeq = 0;
  function splitSentences(text) {
    const out = [], re = /[^.!?…]+[.!?…]+["')\]]*\s*|[^.!?…]+$/g;
    let m;
    while ((m = re.exec(String(text || ''))) !== null) { const t = m[0].trim(); if (t) out.push(t); if (!m[0]) re.lastIndex++; }
    return out;
  }
  function takeSentences(buf) {
    const re = /[.!?…]["')\]]*\s+/g;
    let last = -1, m;
    while ((m = re.exec(buf)) !== null) last = m.index + m[0].length;
    return last < 0 ? { done: [], rest: buf } : { done: splitSentences(buf.slice(0, last)), rest: buf.slice(last) };
  }
  function newSpeech() {
    bargeStop();
    stopSpeaking();
    const s = { parts: [], ids: [], idx: 0, sent: 0, closed: false, paused: false, over: false, t0: Date.now() };
    s.promise = new Promise((r) => { s.resolve = r; });
    sp = s;
    speechUi();
    return s;
  }
  function spPush(s, text) { if (!s || s.over) return; splitSentences(text).forEach((t) => s.parts.push(t)); pump(s); }
  function spClose(s) { if (!s || s.over) return; s.closed = true; pump(s); }
  function spFinish(s, how) { if (!s || s.over) return; s.over = true; if (sp === s) sp = null; s.resolve(how); speechUi(); }
  function pump(s) {
    if (s !== sp || s.paused || s.over) return;
    while (s.sent < s.parts.length) {
      const i = s.sent++, id = 'u' + (++speakSeq);
      s.ids[i] = id;
      try { N.speakQueued(s.parts[i], id, i === s.idx); } catch (e) { s.idx = s.parts.length; }
    }
    if (s.closed && s.idx >= s.parts.length) spFinish(s, 'done');
    speechUi();
  }
  function speak(text) { const s = newSpeech(); spPush(s, text); spClose(s); return s.promise; }
  function stopSpeaking() { const s = sp; try { N.stopSpeaking(); } catch (e) { } if (s) spFinish(s, 'stop'); }
  function pauseSpeech() { const s = sp; if (!s || s.paused) return; bargeStop(); s.paused = true; try { N.pauseSpeaking(); } catch (e) { } s.sent = s.idx; speechUi(); }
  function resumeSpeech() { const s = sp; if (!s || !s.paused) return; s.paused = false; pump(s); if (cur === 'talk') talkStatus('Speaking… tap pause or the mic', true); if (cur === 'call') callStatus('Speaking… tap Talk to reply', true); }
  function onSpoken(id) { const s = sp; if (!s || s.paused) return; if (s.ids[s.idx] === id) { s.idx++; if (s.closed && s.idx >= s.parts.length) spFinish(s, 'done'); } }
  const ICON_PAUSE = '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1.2"/><rect x="14" y="5" width="4" height="14" rx="1.2"/></svg>';
  const ICON_PLAY = '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13a1 1 0 001.5.86l10.4-6.5a1 1 0 000-1.72L9.5 4.64A1 1 0 008 5.5z"/></svg>';
  function speechUi() {
    const active = !!(sp && !sp.over && (sp.parts.length || !sp.closed)), paused = active && sp.paused;
    ['#k-pause', '#b-pause'].forEach((q) => {
      const b = document.querySelector(q);
      if (!b) return;
      b.classList.toggle('invis', !active);
      b.innerHTML = paused ? ICON_PLAY : ICON_PAUSE;
      b.setAttribute('aria-label', paused ? 'Resume' : 'Pause');
    });
    if (paused) {
      if (cur === 'talk') talkStatus('Paused · tap play to carry on', false);
      if (cur === 'call') callStatus('Paused · tap play to carry on', false);
    }
  }
  let listenHandler = null;
  function listen(handler) { listenHandler = handler; try { N.listen(); } catch (e) { handler({ type: 'error', code: 'unavailable' }); } }
  function stopListening() { barge = null; listenHandler = null; try { N.stopListening(); } catch (e) { } }

  // ---------- talking over Easy AI ----------
  // While it speaks, it also listens. As soon as you say something that isn't its own voice
  // coming back through the microphone, it stops talking and hears you out.
  let barge = null;
  const normWords = (t) => String(t || '').toLowerCase().replace(/(\d)([a-z])/g, '$1 $2').replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(Boolean);
  // a misheard word still counts as its own voice: "ed" for "Edd", "fancies" for "Fancy"
  function near(a, b) {
    if (a === b) return true;
    if (a.length >= 2 && b.length >= 2 && (a.startsWith(b) || b.startsWith(a))) return true;
    if (Math.abs(a.length - b.length) > 1 || a.length < 4) return false;
    let i = 0; while (i < a.length && a[i] === b[i]) i++;
    return a.slice(i + 1) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i) || a.slice(i) === b.slice(i + 1);
  }
  /** Words you said that aren't an echo of what it's saying (this sentence and the one before). */
  function newWords(heard, s) {
    const said = normWords(s.parts.slice(Math.max(0, s.idx - 1), s.idx + 1).join(' '));
    return normWords(heard).filter((w) => !said.some((x) => near(w, x)));
  }
  function isEcho(heard, s) {
    const w = normWords(heard);
    return !w.length || newWords(heard, s).length / w.length < 0.5;
  }
  // you've really cut in: 3 or more of your own words (or "stop"), and not in its first moments of talking
  const cutsIn = (heard, s) => Date.now() - s.t0 > 1500 && (/^(stop|wait|hold on|hang on|pause)\W*$/i.test(String(heard).trim()) || (newWords(heard, s).length >= 3 && !isEcho(heard, s)));
  function canBarge() {
    if (S.settings.talkOver === false || !hasKey() || typeof N.listenOver !== 'function') return false;
    return !!readPerms().mic;
  }
  /** Listen over speech s; onYou gets what you said once you cut in. */
  function bargeStart(s, onYou, setStatus, onHit) {
    if (!s || s.over || (barge && barge.s === s) || !canBarge()) return;
    bargeStop();
    const b = barge = { s, hit: false, text: '', tries: 0 };
    const cutIn = () => { b.hit = true; stopSpeaking(); if (onHit) onHit(); };
    const go = () => {
      if (barge !== b || s.over || s.paused) { if (barge === b && !b.hit) barge = null; return; }
      b.tries++;
      listenHandler = (ev) => {
        if (barge !== b) return;
        if (ev.type === 'partial' && ev.text) {
          if (!b.hit && cutsIn(ev.text, s)) cutIn();
          if (b.hit) { b.text = ev.text; setStatus(ev.text, true); }
        } else if (ev.type === 'final' || ev.type === 'error') {
          listenHandler = null;
          const heard = ev.type === 'final' ? (ev.text || '') : '';
          if (!b.hit && heard && cutsIn(heard, s)) cutIn();
          if (b.hit) { barge = null; const t = (heard || b.text).trim(); if (t) onYou(t); else setStatus('', false); return; }
          // it only heard its own voice, or nothing: keep listening while it talks
          if (!s.over && b.tries < 5) setTimeout(go, ev.type === 'error' ? 300 : 80);
          else if (barge === b) barge = null;
        }
      };
      try { N.listenOver(); } catch (e) { listenHandler = null; barge = null; }
    };
    go();
  }
  /** Stop listening over speech, unless you've already started talking. */
  function bargeStop() {
    const b = barge;
    if (!b || b.hit) return;
    barge = null;
    listenHandler = null;
    try { N.stopListening(); } catch (e) { }
  }

  // ---------- Claude ----------
  function hasKey() { try { return !!N.hasApiKey(); } catch (e) { return false; } }
  const claudeWaiters = {};
  let claudeSeq = 0;
  function claude(body) {
    return new Promise((resolve) => {
      const id = 'c' + (++claudeSeq);
      claudeWaiters[id] = resolve;
      try { N.askClaude(JSON.stringify(body), id); } catch (e) { delete claudeWaiters[id]; resolve({ status: 0, json: null }); }
    });
  }
  const streams = {};
  function claudeStream(body, onText) {
    if (!N.askClaudeStream) return claude(body);
    return new Promise((resolve) => {
      const id = 'c' + (++claudeSeq);
      streams[id] = { msg: { content: [], stop_reason: null }, json: {}, onText, resolve, err: null };
      try { N.askClaudeStream(JSON.stringify(Object.assign({}, body, { stream: true })), id); }
      catch (e) { delete streams[id]; claude(body).then(resolve); }
    });
  }
  const TOOLS = [
    { name: 'add_task', description: 'Add a task or reminder to the planner.', input_schema: { type: 'object', properties: {
      title: { type: 'string', description: 'Short task name, e.g. "Call Mum"' },
      date: { type: 'string', description: 'YYYY-MM-DD' },
      time: { type: 'string', description: '24-hour HH:MM. Omit for an any-time task.' },
      remind_minutes: { type: 'integer', description: 'Minutes before the time to ring. 0 = at the time, -1 = no alarm. Omit to use the default.' },
      repeat: { type: 'string', enum: ['none', 'daily', 'weekdays', 'weekly'] },
      notes: { type: 'string' },
      steps: { type: 'array', items: { type: 'string' }, description: 'Checklist steps in order. Use when the user lists several things to do under one reminder, e.g. "Kinyua tasks: call leads, post listings". Start a step with "# " to make it a title that groups the steps after it.' },
      priority: { type: 'boolean', description: 'true makes it a priority (starred)' } }, required: ['title', 'date'] } },
    { name: 'add_steps', description: "Add checklist steps to an existing task's checklist.", input_schema: { type: 'object', properties: {
      id: { type: 'string' }, steps: { type: 'array', items: { type: 'string' }, description: 'Start one with "# " to make it a title.' } }, required: ['id', 'steps'] } },
    { name: 'set_step_done', description: 'Tick or untick one checklist step for one day.', input_schema: { type: 'object', properties: {
      id: { type: 'string', description: 'Task id' }, step_id: { type: 'string' }, date: { type: 'string', description: 'YYYY-MM-DD, the day of the occurrence' }, done: { type: 'boolean' } }, required: ['id', 'step_id', 'date'] } },
    { name: 'delete_step', description: 'Remove one checklist step (it goes to History and can be restored).', input_schema: { type: 'object', properties: {
      id: { type: 'string' }, step_id: { type: 'string' } }, required: ['id', 'step_id'] } },
    { name: 'update_task', description: 'Change a task. Only send fields that change. time "" removes the time.', input_schema: { type: 'object', properties: {
      id: { type: 'string' }, title: { type: 'string' }, date: { type: 'string', description: 'YYYY-MM-DD (start date for repeating tasks)' },
      time: { type: 'string' }, remind_minutes: { type: 'integer' }, repeat: { type: 'string', enum: ['none', 'daily', 'weekdays', 'weekly'] }, notes: { type: 'string' },
      priority: { type: 'boolean', description: 'true makes it a priority (starred), false removes that' } }, required: ['id'] } },
    { name: 'set_done', description: 'Mark a task done or not done for one day.', input_schema: { type: 'object', properties: {
      id: { type: 'string' }, date: { type: 'string', description: 'The day of the occurrence, YYYY-MM-DD' }, done: { type: 'boolean' } }, required: ['id', 'date'] } },
    { name: 'move_task', description: 'Move one occurrence of a task to another day (e.g. to tomorrow).', input_schema: { type: 'object', properties: {
      id: { type: 'string' }, from_date: { type: 'string' }, to_date: { type: 'string' }, time: { type: 'string', description: 'Optional new time HH:MM' } }, required: ['id', 'from_date', 'to_date'] } },
    { name: 'delete_task', description: 'Delete a task completely (all repeats).', input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
    { name: 'mark_done_many', description: 'Mark several tasks done (or not done) in one go, e.g. all overdue tasks or everything left today.', input_schema: { type: 'object', properties: {
      items: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, date: { type: 'string', description: 'The day of that occurrence, YYYY-MM-DD' } }, required: ['id', 'date'] } }, done: { type: 'boolean' } }, required: ['items'] } },
    { name: 'move_many', description: 'Move several task occurrences to one day in one go, e.g. all overdue tasks to today.', input_schema: { type: 'object', properties: {
      items: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, from_date: { type: 'string' } }, required: ['id', 'from_date'] } }, to_date: { type: 'string' } }, required: ['items', 'to_date'] } },
    { name: 'delete_many', description: 'Delete several tasks completely in one go.', input_schema: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' } } }, required: ['ids'] } },
    { name: 'update_briefs', description: 'Change the daily brief call times or switch them on or off.', input_schema: { type: 'object', properties: {
      morning_time: { type: 'string', description: 'HH:MM' }, evening_time: { type: 'string', description: 'HH:MM' }, morning_on: { type: 'boolean' }, evening_on: { type: 'boolean' } } } }
  ];
  function taskForAI(t) {
    const o = { id: t.id, title: t.title, date: t.date };
    if (t.time) o.time = t.time;
    if (t.time) o.alarm = t.remind == null ? 'none' : t.remind + ' min before';
    if (t.repeat) { o.repeat = t.repeat; o.done_on = (t.doneDates || []).filter((d) => d >= addDays(today(), -7)); if ((t.skipDates || []).length) o.skipped_on = t.skipDates; }
    else o.done = !!t.done;
    o.day = dayLabel(t.date);
    if (t.star) o.priority = true;
    if (t.notes) o.notes = t.notes;
    if (stepsOf(t).length) o.steps = stepsOf(t).map((s) => s.head ? { step_id: s.id, title: s.text } : { step_id: s.id, text: s.text, done: stepDone(t, s, t.repeat ? today() : t.date) });
    return o;
  }
  /** How a day is named to the user: "today", "tomorrow" or "Thursday 10 December". */
  function dayLabel(day) {
    const td = today(), p = parse(day);
    if (day === td) return 'today';
    if (day === addDays(td, 1)) return 'tomorrow';
    if (day === addDays(td, -1)) return 'yesterday';
    return DOW[p.getDay()] + ' ' + p.getDate() + ' ' + MON[p.getMonth()] + (p.getFullYear() !== parse(td).getFullYear() ? ' ' + p.getFullYear() : '');
  }
  function planLine(t, day) {
    const done = isDone(t, day), c = stepCount(t, day);
    let s = `- ${t.time ? fmt12(t.time) : 'any time'}: ${t.title}${t.star ? ' [priority]' : ''}${done ? ' (done)' : ''}${t.repeat ? ' [' + repeatLabel(t).toLowerCase() + ']' : ''} (id ${t.id})`;
    if (t.time) s += t.remind == null ? ', no alarm' : `, alarm ${t.remind} min before`;
    if (t.notes) s += ` · notes: ${t.notes}`;
    if (c.total) s += `\n  checklist ${c.done} of ${c.total} done: ` + stepsOf(t).map((x) => x.head ? `[title: ${x.text}] (step ${x.id})` : `${x.text}${stepDone(t, x, day) ? ' [done]' : ''} (step ${x.id})`).join('; ');
    return s;
  }
  /**
   * The plan, already sorted into days by the app. The model reads days from here and never works
   * out a date on its own: that is what made it say a Thursday task was "tomorrow".
   */
  function planForAI() {
    const d = today(), out = [];
    out.push('Calendar (use these exact labels; never work dates out yourself):');
    for (let i = -1; i <= 13; i++) { const x = addDays(d, i); out.push(`- ${x} = ${dayLabel(x)}${i > 1 ? '' : ' (' + DOW[parse(x).getDay()] + ' ' + parse(x).getDate() + ' ' + MON[parse(x).getMonth()] + ')'}`); }
    out.push('', 'Plan by day (worked out by the app, it is correct):');
    for (let i = 0; i <= 13; i++) {
      const x = addDays(d, i), list = tasksOn(x), left = list.filter((t) => !isDone(t, x)).length;
      if (!list.length && i > 6) continue;
      out.push(`${dayLabel(x).toUpperCase()} (${x}): ${list.length ? `${list.length} ${list.length === 1 ? 'task' : 'tasks'}, ${list.length - left} done, ${left} left` : 'nothing planned'}`);
      list.forEach((t) => out.push(planLine(t, x)));
    }
    const od = overdueBefore(d);
    if (od.length) { out.push('OVERDUE (not done, from earlier days):'); od.forEach((t) => out.push(planLine(t, t.date) + ` · was due ${dayLabel(t.date)}`)); }
    const later = S.tasks.filter((t) => !t.repeat && t.date > addDays(d, 13)).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 25);
    if (later.length) { out.push('LATER:'); later.forEach((t) => out.push(planLine(t, t.date) + ` · on ${dayLabel(t.date)} (${t.date})`)); }
    const doneOld = S.tasks.filter((t) => !t.repeat && t.done && t.date < d && t.date >= addDays(d, -7));
    if (doneOld.length) { out.push('RECENTLY DONE (earlier days):'); doneOld.forEach((t) => out.push(planLine(t, t.date) + ` · was ${dayLabel(t.date)}`)); }
    return out.join('\n');
  }
  function systemPrompt() {
    const n = new Date(), d = today();
    let tz = ''; try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) { }
    const s = S.settings;
    return `You are Easy AI, the user's personal assistant inside their phone planner app.
Now: ${DOW[n.getDay()]} ${n.getDate()} ${MON[n.getMonth()]} ${n.getFullYear()} (${d}), ${pad(n.getHours())}:${pad(n.getMinutes())}${tz ? ' ' + tz : ''}.
Your replies are shown and read aloud, so write the way a person speaks: 1 to 3 short sentences, natural contractions, no markdown, no lists, no emoji, say times like "4pm" or "10:30am", say days like "tomorrow" or "Friday".
Your speaking style: ${TONES[tone()].say}, but always short and plain: no greetings, no pleasantries, no filler, no small talk unless they start it.
Asking for a brief or a rundown ("brief me", "brief me about tomorrow") is a question, never a command: don't change the brief times for it.
Commands (add, change, move, mark done, delete, set brief times): carry them out with the tools silently, then reply with exactly "Done." and nothing else. Do not repeat back what you did, the time, or the details. Several commands at once: still just "Done."
Only speak more when you must: if a command is unclear or missing something essential, ask one short question; if a tool fails, say so in one short sentence.
Questions (what's left, what's tomorrow, anything else): answer briefly and naturally, like a person talking. If they are just chatting, chat back briefly and warmly. If they say goodbye or that's all, say a short goodbye.
Use the tools to add, change, move, complete or delete tasks and to change brief times. When one command covers several tasks ("mark them all done", "clear everything overdue", "move the rest to tomorrow"), use one mark_done_many, move_many or delete_many call with every task in it, never one call per task. "Them", "those", "it" and "everything" mean the tasks you and the user were just talking about. Speech can come through misheard ("muk them is done" is "mark them as done"): go by what they clearly mean. A request to change a task is always a request to change it, even if the plan seems to show it already that way: carry it out. Never say you did something unless you called the tool and it worked. If which task is unclear, ask one short question.
"Remind me at 4pm" means a task at 16:00 with the default alarm (${s.defaultRemind} min before) unless they say otherwise. If they give no time, make it an any-time task.
A reminder can be a priority (starred: it goes first and the brief starts with it). "Make X a priority", "set a priority reminder to call Jane at 3", "X is urgent": set priority true (add_task or update_task). "Not a priority any more": priority false.
A reminder can have a checklist of steps. When the user lists several things to do under one reminder ("Kinyua tasks: call leads, post listings, book viewings"), make one task with those steps (add_task with steps). Use add_steps, set_step_done and delete_step to change a checklist. When asked what's left, mention unfinished steps briefly.
To answer questions about the plan (what's left, what's tomorrow, what's on Friday), read the plan below; don't call a tool.
Days and dates: the app has already sorted every task into its day below. Never work out a weekday or a date yourself. Say a task's day exactly as its section names it ("today", "tomorrow", "Thursday 10 December"). If a section says nothing planned, say so; never borrow a task from another day. Use the counts given; don't count yourself. For dates in tools, copy the YYYY-MM-DD from the calendar.
Morning check-in: ${s.morningOn ? s.morning : 'off'}. Evening check-out: ${s.eveningOn ? s.evening : 'off'}.${s.name ? ' User name: ' + s.name + '.' : ''}
Ids are for tools only, never say them.

${planForAI()}`;
  }
  function runTool(name, x) {
    x = x || {};
    try {
      if (name === 'add_task') {
        if (!x.title || !validDate(x.date)) return { ok: false, error: 'title and a YYYY-MM-DD date are required' };
        if (x.time && !validTime(x.time)) return { ok: false, error: 'time must be HH:MM 24-hour' };
        const t = addTask({ title: x.title, date: x.date, time: x.time || '', remind: x.remind_minutes, repeat: x.repeat === 'none' ? null : x.repeat, notes: x.notes });
        if (Array.isArray(x.steps) && x.steps.length) addSteps(t, x.steps);
        if (x.priority === true) t.star = true;
        return { ok: true, task: taskForAI(t) };
      }
      const t = findTask(x.id);
      if (name === 'mark_done_many' || name === 'move_many' || name === 'delete_many') {
        const list = name === 'delete_many' ? (Array.isArray(x.ids) ? x.ids.map((id) => ({ id })) : []) : Array.isArray(x.items) ? x.items : [];
        if (!list.length) return { ok: false, error: 'give at least one task' };
        if (name === 'move_many' && !validDate(x.to_date)) return { ok: false, error: 'to_date must be YYYY-MM-DD' };
        const done = [], failed = [];
        list.forEach((it) => {
          const tk = it && findTask(it.id);
          if (!tk) { failed.push({ id: it && it.id, error: 'no task with that id' }); return; }
          if (name === 'mark_done_many') { if (!validDate(it.date)) { failed.push({ id: it.id, error: 'date must be YYYY-MM-DD' }); return; } setDone(tk, it.date, x.done !== false); }
          else if (name === 'move_many') { if (!validDate(it.from_date)) { failed.push({ id: it.id, error: 'from_date must be YYYY-MM-DD' }); return; } moveTask(tk, it.from_date, x.to_date); }
          else deleteTask(tk);
          done.push(tk.title);
        });
        return { ok: done.length > 0, count: done.length, tasks: done, failed: failed.length ? failed : undefined };
      }
      if (name === 'update_briefs') {
        if (x.morning_time && validTime(x.morning_time)) S.settings.morning = normTime(x.morning_time);
        if (x.evening_time && validTime(x.evening_time)) S.settings.evening = normTime(x.evening_time);
        if (typeof x.morning_on === 'boolean') S.settings.morningOn = x.morning_on;
        if (typeof x.evening_on === 'boolean') S.settings.eveningOn = x.evening_on;
        return { ok: true, morning: S.settings.morningOn ? S.settings.morning : 'off', evening: S.settings.eveningOn ? S.settings.evening : 'off' };
      }
      if (!t) return { ok: false, error: 'no task with that id' };
      if (name === 'update_task') {
        if (x.time && !validTime(x.time)) return { ok: false, error: 'time must be HH:MM 24-hour' };
        if (x.date !== undefined && !validDate(x.date)) return { ok: false, error: 'date must be YYYY-MM-DD' };
        const f = {};
        ['title', 'date', 'time', 'notes'].forEach((k) => { if (x[k] !== undefined) f[k] = x[k]; });
        if (x.repeat !== undefined) f.repeat = x.repeat === 'none' ? null : x.repeat;
        if (x.remind_minutes !== undefined) f.remind = x.remind_minutes;
        const was = whenText(t);
        updateTask(t, f);
        if (x.priority === true) t.star = true; else if (x.priority === false) delete t.star;
        return { ok: true, changed: was !== whenText(t) ? `moved from ${was} to ${whenText(t)}` : 'updated', task: taskForAI(t) };
      }
      if (name === 'set_done') {
        if (!validDate(x.date)) return { ok: false, error: 'date must be YYYY-MM-DD' };
        setDone(t, x.date, x.done !== false);
        return { ok: true, task: taskForAI(t) };
      }
      if (name === 'move_task') {
        if (!validDate(x.from_date) || !validDate(x.to_date)) return { ok: false, error: 'dates must be YYYY-MM-DD' };
        const was = whenText(t);
        const moved = moveTask(t, x.from_date, x.to_date);
        if (x.time && validTime(x.time)) updateTask(moved, { time: x.time });
        return { ok: true, changed: `moved from ${was} to ${whenText(moved)}`, task: taskForAI(moved) };
      }
      if (name === 'delete_task') { deleteTask(t); return { ok: true, deleted: t.title, note: 'Kept in History for ' + (S.settings.keepDays || 30) + ' days' }; }
      if (name === 'add_steps') {
        if (!Array.isArray(x.steps) || !x.steps.length) return { ok: false, error: 'steps must be a list of strings' };
        addSteps(t, x.steps, t.repeat ? today() : t.date);
        return { ok: true, task: taskForAI(t) };
      }
      if (name === 'set_step_done') {
        if (!findStep(t, x.step_id)) return { ok: false, error: 'no step with that step_id on this task' };
        const day = validDate(x.date) ? x.date : (t.repeat ? today() : t.date);
        setStepDone(t, x.step_id, day, x.done !== false);
        return { ok: true, task: taskForAI(t) };
      }
      if (name === 'delete_step') {
        const s = deleteStep(t, x.step_id);
        if (!s) return { ok: false, error: 'no step with that step_id on this task' };
        syncDoneFromSteps(t, t.repeat ? today() : t.date);
        return { ok: true, deleted: s.text };
      }
      return { ok: false, error: 'unknown tool' };
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  }
  // ---------- date check: every sentence is checked against the real plan before it is shown or spoken ----------
  const STOPW = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'onto', 'your', 'you', 'his', 'her', 'their', 'our', 'about', 'then', 'that', 'this', 'have', 'has', 'got', 'get']);
  const sigWords = (s) => String(s || '').toLowerCase().replace(/[’`]/g, "'").split(/[^a-z0-9']+/).map((w) => w.replace(/'s$|'$/g, '')).filter((w) => w.length >= 3 && !STOPW.has(w));
  function wordMatch(w, x) { return x === w || (w.length >= 3 && x.startsWith(w)) || (x.length >= 4 && w.startsWith(x)) || (w.length >= 5 && x.length >= 5 && w.slice(0, 5) === x.slice(0, 5)); }
  function mentionsTask(sentence, title) {
    const tw = sigWords(title);
    if (!tw.length) return false;
    const sw = sigWords(sentence);
    const hits = tw.filter((w) => sw.some((x) => wordMatch(w, x))).length;
    return hits >= Math.min(2, tw.length) && hits / tw.length >= 0.6;
  }
  /** The days a sentence talks about: today, tomorrow, a weekday or a date. */
  function claimedDays(sentence) {
    const s = String(sentence).toLowerCase(), d = today(), out = new Set();
    if (/\b(today|tonight|this (morning|afternoon|evening))\b/.test(s)) out.add(d);
    if (/\btomorrow\b/.test(s)) out.add(addDays(d, 1));
    if (/\byesterday\b/.test(s)) out.add(addDays(d, -1));
    DOW.forEach((name, i) => {
      if (!new RegExp('\\b' + name.toLowerCase() + 's?\\b').test(s)) return;
      for (let k = -6; k <= 14; k++) { const x = addDays(d, k); if (parse(x).getDay() === i) out.add(x); }
    });
    const mre = new RegExp('\\b(\\d{1,2})(?:st|nd|rd|th)?(?: of)? (' + MON.join('|').toLowerCase() + ')\\b|\\b(' + MON.join('|').toLowerCase() + ') (\\d{1,2})(?:st|nd|rd|th)?\\b', 'g');
    let m;
    while ((m = mre.exec(s)) !== null) {
      const day = Number(m[1] || m[4]), mon = MON.findIndex((x) => x.toLowerCase() === (m[2] || m[3]));
      const y = parse(d).getFullYear();
      [y, y + 1].forEach((yy) => { const dt = new Date(yy, mon, day); if (dt.getDate() === day) out.add(ymd(dt)); });
    }
    return out;
  }
  function whenText(t) {
    const d = today();
    for (let i = 0; i <= 90; i++) { const x = addDays(d, i); if (occurs(t, x)) return (i <= 1 ? dayLabel(x) : 'on ' + dayLabel(x)) + (t.time ? ' at ' + fmt12(t.time) : ''); }
    return 'on ' + dayLabel(t.date) + (t.time ? ' at ' + fmt12(t.time) : '');
  }
  /** Tasks a sentence puts on a day they don't happen. */
  function dayErrors(sentence) {
    const days = claimedDays(sentence);
    if (!days.size) return [];
    return S.tasks.filter((t) => mentionsTask(sentence, t.title) && ![...days].some((x) => occurs(t, x)))
      .map((t) => ({ sentence: String(sentence).trim(), title: t.title, when: whenText(t) }));
  }
  const dayErrorsIn = (text) => splitSentences(text).flatMap(dayErrors);

  let convo = [];
  function trimConvo() {
    while (convo.length > 20) {
      convo.shift();
      while (convo.length && !(convo[0].role === 'user' && typeof convo[0].content === 'string')) convo.shift();
    }
  }
  function claudeError(r) {
    const j = r.json || {}, e = j.error || {}, msg = String(e.message || '');
    if (r.status === -1) return 'Add your Claude API key in Settings so I can chat. I can still read your brief.';
    if (r.status === 0) return "I couldn't reach the internet. Check your connection and try again.";
    if (r.status === 401) return "Your Claude API key isn't working. Check it in Settings.";
    if (/credit|billing|balance/i.test(msg)) return 'Your Claude account looks out of credit. Top it up at platform.claude.com.';
    if (r.status === 429 || r.status === 529 || r.status >= 500) return 'Claude is busy right now. Try again in a moment.';
    const detail = (msg || e.type || '').replace(/\s+/g, ' ').slice(0, 160);
    return `Claude couldn't answer (error ${r.status}${detail ? ': ' + detail : ''}). Send this to Claude in chat if it keeps happening.`;
  }
  const modelRefused = (r) => (r.status === 404 || r.status === 400 || r.status === 403) && /model|not[_ ]found|not available|does not exist|access/i.test(JSON.stringify((r.json || {}).error || ''));
  /** Sends a request, moving to the next model if this account can't use the current one. */
  async function askWithFallback(body, onText) {
    let r = null;
    const tried = new Set();
    for (let i = 0; i < MODELS.length; i++) {
      tried.add(MODEL);
      r = await claudeStream(Object.assign({}, body, { model: MODEL }), onText);
      if (!modelRefused(r)) return r;
      const next = MODELS.find((m) => !tried.has(m));
      if (!next) return r;
      MODEL = next;
      S.settings.model = next;
      save();
    }
    return r;
  }
  async function testConnection() {
    const out = $('#st-keystat');
    out.className = 'status'; out.textContent = 'Testing…';
    const r = await askWithFallback({ max_tokens: 20, messages: [{ role: 'user', content: 'Reply with the single word: ready' }] }, null);
    if (r.status === 200) { out.className = 'status ok'; out.textContent = 'Connected and working · ' + MODEL; }
    else { out.className = 'status bad'; out.textContent = claudeError(r); }
  }
  async function assistant(text, onText) {
    const start = convo.length;
    convo.push({ role: 'user', content: text });
    let changed = false, hadText = false, fixes = 0, sink = onText, checkMsg = null, nudged = false;
    // a note from the app goes with the last user turn, so turns always alternate
    const appNote = (t) => { const note = '[Easy AI app note, not said by the user] ' + t, last = convo[convo.length - 1];
      if (last && last.role === 'user') last.content = typeof last.content === 'string' ? [{ type: 'text', text: last.content }, { type: 'text', text: note }] : last.content.concat([{ type: 'text', text: note }]);
      else convo.push({ role: 'user', content: note }); };
    const sys = systemPrompt(), before = JSON.stringify(S.tasks);
    for (let round = 0; round < 7; round++) {
      if (round > 0 && hadText && sink) sink(' ');
      const r = await askWithFallback({ max_tokens: 1500, system: sys, tools: TOOLS, messages: convo }, sink);
      if (r.status !== 200 || !r.json || !Array.isArray(r.json.content)) { convo.length = start; if (changed) commit(); return { text: claudeError(r), error: true }; }
      const msg = r.json;
      msg.content = msg.content.filter((b) => b && !(b.type === 'text' && !String(b.text || '').trim()) && !(b.type === 'thinking' && (!b.thinking || !b.signature)));
      msg.content = msg.content.filter((b) => !(b.type === 'tool_use' && b.input == null)); // a tool call cut off half-way is dropped
      if (msg.content.some((b) => b.type === 'text')) hadText = true;
      const uses = msg.content.filter((b) => b.type === 'tool_use');
      if (!msg.content.length) { // nothing came back: ask once more instead of giving up
        if (nudged) break;
        nudged = true; appNote('You gave no reply. Answer the user\'s last message now: do what they asked with the tools, or ask one short question.');
        continue;
      }
      convo.push({ role: 'assistant', content: msg.content });
      if (uses.length) { // also when the reply ran out of room part-way: the finished calls still run, and it carries on
        const results = uses.map((u) => {
          const res = runTool(u.name, u.input);
          if (res.ok) changed = true;
          return { type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(res), is_error: !res.ok };
        });
        if (changed) save();
        convo.push({ role: 'user', content: results });
        continue;
      }
      const out = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
      if (!out && !changed && !nudged) { nudged = true; appNote('You gave no reply. Answer the user\'s last message now: do what they asked with the tools, or ask one short question.'); continue; }
      // check every day the answer names against the real plan; a wrong one is sent back to be fixed
      const errs = dayErrorsIn(out);
      if (!errs.length && checkMsg) { const i = convo.indexOf(checkMsg); if (i > 0) convo.splice(i - 1, 2); checkMsg = null; } // keep only the corrected answer
      if (errs.length && fixes < 1) {
        fixes++;
        sink = null; hadText = false;
        checkMsg = { role: 'user', content: '' };
        convo.push(checkMsg);
        checkMsg.content = ('[Easy AI app check, not said by the user] Your answer put a task on the wrong day. ' +
          errs.map((e) => `"${e.title}" is ${e.when}, not as you said in: "${e.sentence}"`).join(' ') +
          ' Give the whole answer again, corrected, in the same short spoken style. Read days only from the plan. Don\'t mention this check.');
        continue;
      }
      if (changed) commit();
      trimConvo();
      if (errs.length) {
        // still wrong after a second try: say the facts the app knows instead
        const fixed = errs.filter((e, i, a) => a.findIndex((x) => x.title === e.title) === i).map((e) => `${e.title} is ${e.when}.`).join(' ');
        return { text: fixed, corrected: true };
      }
      // the change was made, so "it's already like that" is never the right answer
      if (JSON.stringify(S.tasks) !== before && /\b(already|was set|is set|it'?s at)\b/i.test(out)) return { text: 'Done.', corrected: true };
      return { text: out || (changed ? 'Done.' : "Sorry, I couldn't do that. Could you say it another way?"), corrected: fixes > 0 };
    }
    if (changed) commit();
    // never leave the conversation on a question it can't answer next time
    while (convo.length > start && convo[convo.length - 1].role === 'assistant' && convo[convo.length - 1].content.some((b) => b.type === 'tool_use')) convo.pop();
    return { text: changed ? 'Done.' : "Sorry, I couldn't do that. Could you say it another way?" };
  }

  /** Opened by the power button: straight to Talk with the mic on. */
  function startLaunch(mode) {
    if (mode !== 'talk' && mode !== 'quicktalk') return;
    if (locked) { needUnlock(() => startLaunch(mode)); return; }
    talkLaunch = mode === 'talk';
    document.documentElement.classList.toggle('talkonly', talkLaunch);
    closeEditor(); closeQuick(); closeMove(); closeRowMenu();
    if (cur !== 'talk') { stack.length = 0; openTalk(); }
    stopSpeaking();
    setTimeout(() => { if (!listenHandler) talkListen(); }, 300);
  }

  // ---------- talk screen ----------
  let talkBusy = false, typing = false, talkLaunch = false;
  function addMsg(who, text, muted) {
    const el = document.createElement('div');
    el.className = who === 'me' ? 'me' : 'ai' + (muted ? ' muted' : '');
    el.textContent = text;
    $('#k-msgs').appendChild(el);
    $('#k-msgs').scrollTop = 1e9;
    return el;
  }
  function talkStatus(t, live) {
    $('#k-status').textContent = t;
    $('#k-bars').classList.toggle('live', !!live);
    $('#k-mic').classList.toggle('live', !!live);
  }
  let talkOpenedAt = 0;
  function openTalk() {
    if (locked) { needUnlock(openTalk); return; }
    talkOpenedAt = performance.now();
    show('talk');
    if (!$('#k-msgs').children.length) {
      addMsg('ai', hasKey() ? "Tell me what to remember, or ask what's on today." :
        "Hi! I can read your brief now. To chat freely and set reminders by voice, add your Claude API key in Settings.", false);
    }
    talkStatus(hasKey() ? 'Tap the mic and talk' : 'Try "Brief my day"', false);
  }
  // on a computer the talk panel sits at the side: a click anywhere outside it closes it (and does nothing else)
  document.addEventListener('click', (e) => {
    if (!desk() || cur !== 'talk' || talkLaunch || performance.now() - talkOpenedAt < 400) return;
    if (!e.target.closest || e.target.closest('#s-talk, #toast, #lock')) return;
    e.preventDefault(); e.stopPropagation();
    leaveTalk();
  }, true);
  function leaveTalk() {
    convoMode = false; stopListening(); stopSpeaking(); talkBusy = false;
    if (talkLaunch) {
      talkLaunch = false;
      document.documentElement.classList.remove('talkonly');
      try { N.finishTalk(); } catch (e) { }
      show('today', false);
      return;
    }
    show(stack.pop() || base || 'today', false);
  }
  let convoMode = false;
  const BYE = /^(no(pe)?|nothing( else)?|stop|bye|goodbye|thanks?( you)?|ok(ay)?,? thanks?|end)[.!]?$|\b(that'?s all|that is all|that'?s it|nothing else|no thanks|bye|goodbye|i'?m (good|done|okay)|see you|talk later)\b/i;
  async function reply(text, opts) {
    opts = opts || {};
    const el = addMsg('ai', text, opts.muted);
    if (opts.html) el.innerHTML = opts.html;
    const s = S.settings.voiceReplies && !opts.silent ? newSpeech() : null;
    if (s) spPush(s, text);
    await afterReply(s, opts);
  }
  async function afterReply(s, opts) {
    let res = 'done';
    if (s) {
      spClose(s);
      if (!s.over) { talkStatus('Speaking… tap pause or the mic', true); talkBarge(s); }
      res = await s.promise;
      bargeStop();
    }
    if (res === 'stop' || cur !== 'talk') return; // interrupted: whatever interrupted it takes over
    talkStatus(hasKey() ? 'Tap the mic and talk' : 'Try "Brief my day"', false);
    // keep the conversation going: listen again right after each reply
    if (convoMode && hasKey() && !opts.error && !opts.last) {
      setTimeout(() => { if (convoMode && cur === 'talk' && !listenHandler && !talkBusy && !sp) talkListen(); }, 80);
    } else convoMode = false;
  }
  function talkBarge(s) {
    if (cur !== 'talk') return;
    bargeStart(s, (t) => { talkStatus('', false); sendTalk(t); }, talkStatus, () => { convoMode = true; talkStatus('Listening…', true); });
  }
  /** Listen for the next thing you say; a quiet moment ends the conversation. */
  function talkListen() {
    convoMode = true;
    micTap(sendTalk, talkStatus, () => { convoMode = false; });
  }
  let talkRest = null;
  async function sendTalk(text) {
    text = String(text || '').trim();
    if (!text || talkBusy) return;
    talkBusy = true;
    addMsg('me', text);
    stopSpeaking();
    // "yes" to "Want the rest?", or "brief me about tomorrow": the app answers these itself
    const rest = talkRest; talkRest = null;
    const ask = rest && YES_RE.test(text) ? null : briefAsk(text);
    if ((rest && YES_RE.test(text)) || ask) {
      let b;
      if (ask) { talkStatus('Getting your brief…', true); const r = await askedBrief(ask); b = r.b; talkRest = b.lean ? r.rest : null; } else b = rest();
      talkBusy = false;
      await reply(briefText(b), { html: briefHtml(b) });
      return;
    }
    if (!hasKey()) {
      const local = localAnswer(text);
      talkBusy = false;
      await reply(local || 'To understand anything you say, add your Claude API key in Settings. Until then, try "Brief my day" or "What\'s left today?".', { muted: !local });
      return;
    }
    talkStatus('Thinking…', false);
    const last = BYE.test(text.trim());
    const bubble = addMsg('ai', '');
    const s = S.settings.voiceReplies ? newSpeech() : null;
    let buf = '', streamed = '', shown = '', blocked = false;
    const r = await assistant(text, (t) => {
      if (blocked) return;
      streamed += t;
      buf += t;
      const o = takeSentences(buf);
      buf = o.rest;
      for (const x of o.done) {
        // a sentence that names the wrong day is held back; the app gets it corrected first
        if (dayErrors(x).length) { blocked = true; break; }
        shown += (shown ? ' ' : '') + x;
        if (s) { spPush(s, x); talkStatus('Speaking… tap pause or the mic', true); talkBarge(s); }
      }
      bubble.textContent = blocked ? (shown || 'Checking…') : (shown + ' ' + buf).trim();
      $('#k-msgs').scrollTop = 1e9;
    });
    talkBusy = false;
    let s2 = s;
    if (r.error) { bubble.classList.add('muted'); bubble.textContent = (shown || streamed.trim() ? (shown || streamed.trim()) + ' ' : '') + r.text; if (s) spPush(s, r.text); }
    else if (blocked || r.corrected) { bubble.textContent = r.text; if (s) { stopSpeaking(); s2 = newSpeech(); spPush(s2, r.text); } }
    else if (!streamed.trim()) { bubble.textContent = r.text; if (s) spPush(s, r.text); }
    else if (s && buf.trim()) spPush(s, buf);
    await afterReply(s2, { error: r.error, last });
  }
  function localAnswer(text) {
    if (/brief|my day|morning|evening/i.test(text)) return briefText(buildBrief('manual'));
    if (/left|pending|remaining|what.*today|todo|to do/i.test(text)) return leftText();
    if (/move.*(unfinished|everything|all).*tomorrow/i.test(text)) return moveUnfinished();
    return '';
  }
  function leftText() {
    const d = today(), open = tasksOn(d).filter((t) => !isDone(t, d));
    if (!open.length) return 'Nothing left today.';
    return grouped(open, open.length === 1 ? '' : open.length + ' left.');
  }
  function moveUnfinished() {
    const d = today(), open = tasksOn(d).filter((t) => !isDone(t, d));
    if (!open.length) return "There's nothing unfinished to move.";
    snapshot();
    open.forEach((t) => moveTask(t, d, addDays(d, 1)));
    commit();
    toast(`Moved ${open.length} to tomorrow`, true);
    return 'Done.';
  }
  let micHeard = ''; // what the mic has heard so far, so Space can stop it and send that
  let spaceDown = 0, spaceOn = false, spaceTimer = 0;
  /** Stops the mic and sends what it heard; with nothing heard it just stops. */
  function micSend() { const t = micHeard; stopListening(); convoMode = false; micHeard = ''; if (t) { talkStatus('', false); sendTalk(t); } else talkStatus('Stopped listening', false); }
  document.addEventListener('keyup', (e) => {
    if (e.key !== ' ' || !spaceDown) return;
    spaceDown = 0; clearTimeout(spaceTimer);
    if (!spaceOn) return; // a quick tap: nothing happens
    spaceOn = false;
    if (listenHandler) micSend();
  });
  window.addEventListener('blur', () => { if (spaceDown) { spaceDown = 0; clearTimeout(spaceTimer); if (spaceOn && listenHandler) micSend(); spaceOn = false; } }); // the window lost the key
  function micTap(onText, setStatus, onQuiet) {
    bargeStop();
    if (listenHandler) { stopListening(); convoMode = false; setStatus('Stopped listening', false); return; }
    stopSpeaking();
    let last = ''; micHeard = '';
    setStatus('Listening…', true);
    listen((ev) => {
      if (ev.type === 'partial' && ev.text) { last = micHeard = ev.text; setStatus(ev.text, true); }
      else if (ev.type === 'final') { listenHandler = null; const t = ev.text || last; setStatus('', false); if (t) onText(t); else { if (onQuiet) { onQuiet(); setStatus('Tap the mic when you want to talk again.', false); } else setStatus("I didn't catch that. Tap the mic and try again.", false); } }
      else if (ev.type === 'error') {
        listenHandler = null;
        if (!last && onQuiet) { onQuiet(); if (ev.code === 7 || ev.code === 6) { setStatus('Tap the mic when you want to talk again.', false); return; } }
        const msg = ev.code === 7 || ev.code === 6 ? "I didn't catch that. Tap the mic and try again." :
          ev.code === 'denied' || ev.code === 9 ? 'Allow the microphone to talk to Easy AI.' :
          ev.code === 'unavailable' ? 'Voice typing is not available on this phone. Tap the pen to type instead.' :
          ev.code === 2 || ev.code === 1 ? 'Voice needs an internet connection.' : "I didn't catch that. Try again.";
        if (last) onText(last); else setStatus(msg, false);
      }
    });
  }

  // ---------- ringing screens ----------
  let ring = null;
  function openRing(r) {
    if (!r) return;
    closeEditor();
    stopListening();
    ring = r;
    // "Move" pressed on the phone's notification: straight to picking the new time
    if (r.move && r.kind !== 'brief') { ringMove(); return; }
    if (r.kind === 'brief') {
      if (r.answered) { startCall(r.brief || 'manual', r); return; }
      $('#i-sub').textContent = (r.brief === 'evening' ? 'Evening check-out' : 'Morning check-in') + (r.time ? ' · ' + fmt12full(r.time) : '');
      show('incoming');
      return;
    }
    const n = new Date();
    $('#r-clock').textContent = (n.getHours() % 12 || 12) + ':' + pad(n.getMinutes());
    $('#r-date').textContent = DOW[n.getDay()] + ', ' + n.getDate() + ' ' + MON[n.getMonth()];
    $('#r-title').textContent = r.title || 'Reminder';
    let sub = r.time ? fmt12full(r.time) : '';
    if (r.time && r.day === today()) {
      const diff = minsOf(r.time) - nowMins();
      if (diff > 1 && diff < 180) sub = `Starts in ${diff} minutes · ${fmt12full(r.time)}`;
      else if (diff >= -1 && diff <= 1) sub = `Now · ${fmt12full(r.time)}`;
    } else if (r.time) sub = (r.day === addDays(today(), 1) ? 'Tomorrow at ' : '') + fmt12full(r.time);
    $('#r-sub').textContent = sub;
    show('ring');
  }
  function ringDone(what) {
    if (!ring) { show('today', false); return; }
    try { N.ringAction(what, JSON.stringify(ring)); } catch (e) { }
    if (what === 'snooze' || what === 'later') toast(what === 'snooze' ? 'Snoozed for 10 minutes' : "I'll call again in 15 minutes");
    if (what === 'done') toast('Marked done');
    ring = null;
    try { N.ringClosed(); } catch (e) { }
    load();
    if (what === 'done') save();
    stack.length = 0;
    show('today', false);
  }

  // ---------- brief call ----------
  let call = null;
  async function startCall(kind, fromRing) {
    if (fromRing) { try { N.stopRinging(JSON.stringify(fromRing)); } catch (e) { } }
    if (locked) { needUnlock(() => startCall(kind, fromRing)); return; }
    stopSpeaking(); stopListening();
    load();
    wantShort.clear();
    let b = buildBrief(kind);
    call = { kind, label: b.label, started: Date.now(), timer: null, muted: false, speaker: true, turns: 0, text: briefText(b), fromRing: !!fromRing, ended: false };
    const me = call;
    $('#b-text').innerHTML = '';
    $('#b-speaker').classList.add('on');
    $('#b-talk').classList.remove('live');
    $('#b-talklbl').textContent = 'Talk';
    try { N.setSpeaker(true); } catch (e) { }
    const tick = () => { if (!call) return; const s = Math.floor((Date.now() - call.started) / 1000); $('#b-sub').textContent = `${call.label} · ${Math.floor(s / 60)}:${pad(s % 60)}`; };
    tick();
    call.timer = setInterval(tick, 1000);
    show('call');
    if (wantShort.size && hasKey()) {
      callStatus('Getting your brief…', true);
      await warmShort([...wantShort]);
      if (call !== me || me.ended) return;
      b = buildBrief(kind);
      call.text = briefText(b);
    }
    $('#b-text').innerHTML = briefHtml(b);
    call.rest = b.lean ? () => buildBrief(kind, { rest: true }) : null;
    callSay(call.text);
  }
  function callStatus(t, live) { $('#b-status').textContent = t; $('#b-bars').classList.toggle('live', !!live); }
  function callMicUi(on) { $('#b-talk').classList.toggle('live', on); $('#b-talklbl').textContent = on ? 'Listening' : 'Talk'; }
  /** Tap Talk during a call: interrupt the voice and listen to what you say. */
  function callTalk() {
    if (!call || call.ended) return;
    bargeStop();
    if (listenHandler) { stopListening(); callMicUi(false); callStatus('Tap Talk to speak, or End when done.', false); return; }
    stopSpeaking();
    call.turns = 0;
    callListen();
  }
  async function callSay(text) {
    if (!call || call.ended) return;
    callMicUi(false);
    callStatus('Speaking… tap Talk to reply', true);
    const p = speak(text);
    callBarge(sp);
    const res = await p;
    bargeStop();
    if (!call || call.ended || res === 'stop') return;
    callAfterSpeaking();
  }
  function callAfterSpeaking() {
    if (!call || call.ended) return;
    if (hasKey() && call.turns < 3) {
      readPerms();
      if (perms.mic) { callListen(); return; }
      callStatus('Tap Talk to reply, or End when done.', false);
      return;
    }
    callStatus('Tap Talk to ask me anything, or End when done.', false);
  }
  function callBarge(s) {
    if (!call || call.ended) return;
    bargeStart(s, (t) => { callMicUi(false); callReply(t); }, callStatus, () => { call.turns = 0; callMicUi(true); callStatus('Listening…', true); });
  }
  function callListen() {
    if (!call || call.ended) return;
    callStatus('Listening…', true);
    callMicUi(true);
    let last = '';
    listen((ev) => {
      if (!call || call.ended) return;
      if (ev.type === 'partial' && ev.text) { last = ev.text; callStatus(ev.text, true); }
      else if (ev.type === 'final' || ev.type === 'error') {
        listenHandler = null;
        callMicUi(false);
        const t = (ev.text || last || '').trim();
        if (t) callReply(t);
        else callStatus(ev.code === 'denied' || ev.code === 9 ? 'Allow the microphone to talk to Easy AI.' : 'Tap Talk to speak, or End when done.', false);
      }
    });
  }
  async function callReply(text) {
    if (!call) return;
    call.turns++;
    const you = document.createElement('p'); you.className = 'you'; you.textContent = '“' + text + '”';
    $('#b-text').appendChild(you);
    // "yes" to "Want the rest?", or "brief me about tomorrow": the app answers these itself
    const rest = call.rest; call.rest = null;
    const ask = rest && YES_RE.test(text) ? null : briefAsk(text);
    if ((rest && YES_RE.test(text)) || ask) {
      let b;
      if (ask) { callStatus('Getting your brief…', true); const r = await askedBrief(ask); b = r.b; if (!call || call.ended) return; call.rest = b.lean ? r.rest : null; } else b = rest();
      const div = document.createElement('div'); div.className = 'more'; div.innerHTML = briefHtml(b);
      $('#b-text').appendChild(div);
      $('#b-text').scrollTop = 1e9;
      callSay(briefText(b));
      return;
    }
    if (/^(no|nope|nothing|that'?s all|bye|goodbye|thanks|thank you|end)\b/i.test(text)) {
      const p = document.createElement('p'); p.className = 'b'; p.textContent = 'Okay. Have a great ' + (call.kind === 'evening' ? 'evening' : 'day') + '!';
      $('#b-text').appendChild(p);
      $('#b-text').scrollTop = 1e9;
      await speak(p.textContent);
      endCall();
      return;
    }
    callStatus('Thinking…', false);
    if (!hasKey()) {
      const local = localAnswer(text) || 'To answer anything you ask, add your Claude API key in Settings. I can tell you what\'s left today or move unfinished tasks to tomorrow.';
      const p0 = document.createElement('p'); p0.className = 'b'; p0.textContent = local;
      $('#b-text').appendChild(p0); $('#b-text').scrollTop = 1e9;
      callSay(local);
      return;
    }
    const p = document.createElement('p'); p.className = 'b';
    $('#b-text').appendChild(p);
    let s = newSpeech();
    let buf = '', streamed = '', shown = '', blocked = false;
    const r = await assistant(text, (t) => {
      if (blocked) return;
      streamed += t;
      buf += t;
      const o = takeSentences(buf);
      buf = o.rest;
      for (const x of o.done) {
        if (dayErrors(x).length) { blocked = true; break; }
        shown += (shown ? ' ' : '') + x;
        spPush(s, x); callStatus('Speaking… tap Talk to reply', true); callBarge(s);
      }
      p.textContent = blocked ? (shown || 'Checking…') : (shown + ' ' + buf).trim();
      $('#b-text').scrollTop = 1e9;
    });
    if (!call || call.ended) { if (sp === s) stopSpeaking(); return; }
    if (r.error || !streamed.trim()) { p.textContent = (shown ? shown + ' ' : '') + r.text; spPush(s, r.text); }
    else if (blocked || r.corrected) { p.textContent = r.text; stopSpeaking(); s = newSpeech(); spPush(s, r.text); }
    else if (buf.trim()) spPush(s, buf);
    spClose(s);
    callMicUi(false);
    if (!s.over) { callStatus('Speaking… tap Talk to reply', true); callBarge(s); }
    const res = await s.promise;
    bargeStop();
    if (!call || call.ended || res === 'stop') return;
    callAfterSpeaking();
  }
  function endCall() {
    if (!call) { show('today', false); return; }
    call.ended = true;
    clearInterval(call.timer);
    stopSpeaking(); stopListening();
    const fromRing = call.fromRing;
    call = null;
    if (fromRing) { try { N.ringClosed(); } catch (e) { } }
    stack.length = 0;
    show('today', false);
  }

  // ---------- events ----------
  document.addEventListener('click', (e) => {
    const lk = e.target.closest('a.lnk, a.lcard');
    if (lk) { e.preventDefault(); e.stopPropagation(); openLink(lk.getAttribute('href')); return; }
    { const sh = e.target.closest('[data-sech]'); if (sh) { const t = sh.dataset.sech, sec = sh.closest('.sec'), op = !sec.classList.contains('open'); sec.classList.toggle('open', op); sh.setAttribute('aria-expanded', String(op)); if (op) SET_OPEN.add(t); else SET_OPEN.delete(t); return; } }
    if (e.target.closest('[data-syncfix]')) { SET_OPEN.add('Sync'); show('settings'); setTimeout(() => { const b = $('#syncbox'); if (b) { b.scrollIntoView({ block: 'center', behavior: 'smooth' }); const f = $('#sy-google') || $('#sy-email'); if (f) f.focus(); } }, 250); return; }
    if (e.target.closest('[data-allgoals]')) { openAllGoals(); return; }
    const ago = e.target.closest('[data-agopen]'); if (ago) { const id = ago.dataset.agopen; if (agOpen.has(id)) agOpen.delete(id); else agOpen.add(id); if ($('#allsheet').classList.contains('on')) renderAllGoals(); else renderPlan(); return; }
    const sto = e.target.closest('[data-staropts]');
    if (sto) { e.stopPropagation(); const t = findTask(sto.dataset.staropts); if (t) starOptions(t, sto.dataset.day || today()); return; }
    const mso = e.target.closest('[data-msopen]');
    if (mso) { openMonthVision(mso.dataset.msopen); return; }
    const wkf = e.target.closest('[data-wkfocus]');
    if (wkf) { const id = wkf.dataset.wkfocus; goalMenu = null; goalFilter = goalFilter === id ? null : id; goalEdit = null; renderPlan(); return; }
    const nmi = e.target.closest('span[data-agnewm]');
    if (nmi) { addMonthFor(nmi.dataset.agnewm); return; }
    const el = e.target.closest('button');
    if (!el) return;
    const ds = el.dataset;
    if (ds.backyr && calFromYear) {
      const y = calFromYear; calFromYear = null; goalFilter = goalEdit = null;
      plan.view = 'year'; plan.at = y === today().slice(0, 4) ? today() : y + '-01-01';
      if (stack[stack.length - 1] === 'plan') stack.pop();
      show('plan', false); scrollPlanTop(); return;
    }
    if (ds.nav) {
      calFromYear = null;
      closeAllGoals(); // a sheet never stays open over another screen
      if (ds.nav === 'calendar' || ds.nav === 'vision') calOpen = MONTH_OPEN;
      if (desk() && ds.nav === 'vision' && cur === 'calendar' && calYear) { // the year stays the year: the same twelve months, now with the visions beside them
        const y = String(viewMonth.getFullYear()); stack.push('calendar'); calVis = true; calYear = false; plan.view = 'year'; plan.at = y === today().slice(0, 4) ? today() : y + '-01-01'; goalFilter = goalEdit = null; planTrail.length = 0; show('plan', false); renderPlan(); scrollPlanTop(); return;
      }
      if (desk() && ds.nav === 'calendar' && cur === 'plan' && plan.view === 'year') { // and back: the twelve months on their own
        const y = Number(plan.at.slice(0, 4)); calVis = false; calYear = true; viewMonth = new Date(y, y === new Date().getFullYear() ? new Date().getMonth() : 0, 1); goalFilter = goalEdit = null; stack.length = 0; show('calendar', false); renderCalendar(); return;
      }
      if (ds.nav === 'vision') { const mk = viewMonth.getFullYear() + '-' + pad(viewMonth.getMonth() + 1); if (cur !== 'calendar' && ['today', 'settings', 'plan', 'history'].includes(cur)) stack.push(cur); calVis = true; calEnter = true; calYear = false; goalFilter = goalEdit = null; show('calendar', false); void mk; renderCalendar(); return; }
      if (ds.nav === 'calendar') { calYear = false; calVis = false; goalFilter = goalEdit = null; }
      if (ds.nav === 'today') { stack.length = 0; closeVision(); if ($('#goalsheet').classList.contains('on')) closeGoal(); goalFilter = goalEdit = null; msForm = false; wkForm = null; } // home
      else {
        if (cur !== ds.nav && ['today', 'calendar', 'settings', 'plan', 'history'].includes(cur)) stack.push(cur);
        for (let i = stack.length - 1; i >= 0; i--) if (stack[i] === ds.nav) stack.splice(i, 1);
      }
      show(ds.nav, false);
      return;
    }
    if (ds.done) {
      const t = findTask(ds.done); if (!t) return;
      tickWithGoals(t, ds.day, false);
      return;
    }
    if (ds.move) {
      if (longPressed) { longPressed = false; return; }
      const t = findTask(ds.move); if (!t) return;
      const to = addDays(ds.day, 1);
      snapshot(); moveTask(t, ds.day, to);
      commit(to === addDays(today(), 1) ? 'Moved to tomorrow' : 'Moved to ' + DOW[parse(to).getDay()], true);
      return;
    }
    if (ds.moveto) { doMove(ds.moveto); return; }
    if (ds.month) { const [yy, mm] = ds.month.split('-').map(Number); viewMonth = new Date(yy, mm, 1); calYear = false; renderCalendar(); return; }
    if (ds.edit) { if (longPressed) { longPressed = false; return; } const t = findTask(ds.edit); if (t) openList(t, ds.day); return; }
    if (ds.step) {
      const t = listOpen && findTask(listOpen.id), s = t && findStep(t, ds.step);
      if (!s) return;
      // Only the box ticks it off; tapping anywhere else on the row edits the text. A title is only renamed.
      if (s.head || !e.target.closest('.sbox')) { editStepText(t, s); return; }
      const was = stepDone(t, s, listOpen.day);
      setStepDone(t, s.id, listOpen.day, !was);
      save(); renderList();
      const c = stepCount(t, listOpen.day);
      if (!was && c.done === c.total) toast('All steps done: ' + t.title);
      return;
    }
    if (ds.stepdel) {
      const t = listOpen && findTask(listOpen.id);
      if (!t) return;
      snapshot();
      const s = deleteStep(t, ds.stepdel);
      if (s) { syncDoneFromSteps(t, listOpen.day); commit((s.head ? 'Title' : 'Step') + ' deleted · in History', true); }
      return;
    }
    if (ds.restore) {
      const msg = restoreTrash(ds.restore);
      if (msg) { save(); renderHistory(); toast(msg); }
      return;
    }
    if (ds.hf) { hFilter = ds.hf; renderHistory(); return; }
    if (ds.pv) { planView(ds.pv); return; }
    if (ds.goal) { openGoal(ds.goal); return; }
    if (ds.vbtile) { if (vbImg[ds.vbtile]) openVbMenu('goal', ds.vbtile); else vbPick(ds.vbtile); return; } // a photo spot opens your photos
    if (ds.ymile) {
      const [gid, mk, mid] = ds.ymile.split('|');
      if (!mid && mk < today().slice(0, 7)) return;
      if (mid) { msFocus = null; openMonthVision(mk); return; } // a month with a milestone opens it in Vision's calendar
      openVision(gid);
      if (!mid) { msForm = true; msPick = [mk]; } else msFocus = mid; // a month with a milestone opens with its weeks closed: tap the milestone to see them
      renderVision();
      if (!mid) { const i = $('#ms-in'); if (i) { i.scrollIntoView({ block: 'center' }); } }
      return;
    }
    if (ds.vsphoto) { if (vbImg[ds.vsphoto]) openVbMenu('goal', ds.vsphoto); else vbPick(ds.vsphoto); return; }
    if (ds.msopen && msFocus && ds.msopen !== msFocus) { msFocus = null; msRedraw(); return; }
    if (ds.msopen) { msOpen = msOpen === ds.msopen ? null : ds.msopen; wkForm = null; msRedraw(); return; }
    if (ds.msadd && msFocus) { msFocus = null; msRedraw(); return; }
    if (ds.msadd) { msForm = true; msPick = []; wkForm = null; msRedraw(); const i = $('#ms-in'); if (i) { i.scrollIntoView({ block: 'center' }); } return; }
    if (ds.msm) { msPick = msPick.includes(ds.msm) ? msPick.filter((m) => m !== ds.msm) : msPick.concat([ds.msm]); el.classList.toggle('on', msPick.includes(ds.msm)); return; } // only the month changes: nothing else moves
    if (ds.msx) { msForm = false; msPick = []; if (msOnly) { closeVision(); return; } msRedraw(); return; }
    if (ds.mssave) { saveMilestone(); return; }
    if (ds.wkadd) { openWeekSheet(ds.wkadd); return; }
    if (ds.wkadd_old) { wkForm = ds.wkadd; msRedraw(); const i = $('#wk-in'); if (i) { i.scrollIntoView({ block: 'center' }); } return; }
    if (ds.wkx) { wkForm = null; msRedraw(); return; }
    if (ds.wksave) { saveWeekGoal(ds.wksave); return; }
    if (ds.vbword) { openVbMenu('word', ds.vbword); return; }
    if (ds.vbm) { vbMenuDo(ds.vbm); return; }
    if (ds.vbz) { vbZoomTo(ds.vbz === 'toggle' ? (vbZ > 1.001 ? 1 : 2) : ds.vbz === 'fit' ? 1 : vbZ * (ds.vbz === 'in' ? 1.5 : 1 / 1.5)); return; }
    if (el.id === 'vb-more') { const m = $('#vb-moremenu'); if (m) { m.hidden = !m.hidden; el.setAttribute('aria-expanded', String(!m.hidden)); } return; }
    if (ds.lk) { lockKey(ds.lk); return; }
    if (ds.lockset) { lockSetting(ds.lockset); return; }
    if (ds.galltype) { setGoalPeriod(periodKeys(ds.galltype, goalParent)[0]); return; }
    if (ds.gallkey) { setGoalPeriod(ds.gallkey); return; }
    if (ds.gaddto && (() => { const f = findGoal(ds.gaddto); return f && goalPeriod(f.key)[1] < today(); })()) { toast('That year has passed. Months can only be added from this month on'); return; }
    if (ds.gaddto) { const f = findGoal(ds.gaddto); if (f && (f.key[0] === 'y' || f.g.vb)) { openVision(f.g.id); msForm = true; msOnly = true; msPick = []; renderVision(); return; } if (plan.view !== 'all') { planStep(); plan.view = 'all'; } startAllGoal(ds.gaddto); return; }
    if (ds.glink) { openConnect(ds.glink); return; }
    if (ds.gconnect) { const f = pickFor && findGoal(pickFor.gid), up = ds.gconnect; if (f) { editGoals((G) => { const g = G[f.key].find((x) => x.id === f.g.id); g.up = g.up.includes(up) ? g.up.filter((x) => x !== up) : g.up.concat(up); }); renderGoalPick(); } return; }
    if (ds.mall) { if (monthOpen.weeks.has(ds.mall)) monthOpen.weeks.delete(ds.mall); else monthOpen.weeks.add(ds.mall); renderPlan(); return; }
    if (ds.starit) { const t = findTask(ds.starit); if (t) { if (t.star) starOptions(t, ds.day || plan.at); else toggleStar(t); } return; }
    if ((ds.wkweek || ds.wkd) && wkS) settleKeyboard();
    if (ds.mom && moS) { moS.months = moS.months.includes(ds.mom) ? moS.months.filter((x) => x !== ds.mom) : moS.months.concat([ds.mom]); renderMonthSheet(); return; }
    if (ds.mov && moS) { moS.vis = moS.vis === ds.mov ? null : ds.mov; renderMonthSheet(); return; }
    if (ds.agnewm) { addMonthFor(ds.agnewm); return; }
    if (ds.agnew) { const y = (cur === 'plan' && plan.at ? plan.at : today()).slice(0, 4); if (ds.agnew === 'month') openMonthSheet(y); else openFreeWeek(y); return; }
    if (ds.wkweek && wkS) { const [pa, pb] = goalPeriod(wkMs().key); wkS.days.set(ds.wkweek, new Set(wkDaysOf(ds.wkweek).filter((k) => k >= pa && k <= pb && parse(k).getDay() % 6 !== 0))); renderWeekSheet(); return; }
    if (ds.wkweek && wkS && !wkS.days.get(ds.wkweek).size) { wkS.days.set(ds.wkweek, new Set(wkDaysOf(ds.wkweek))); renderWeekSheet(); return; }
    if (ds.wkd && wkS) { const set = wkS.days.get(ds.wkw); if (set) { if (set.has(ds.wkd)) set.delete(ds.wkd); else set.add(ds.wkd); if (!set.size) wkS.days.delete(ds.wkw); } renderWeekSheet(); return; }
    if (ds.wkday && wkS) { const i = Number(ds.wkday); if (wkS.dows.has(i)) wkS.dows.delete(i); else wkS.dows.add(i); renderWeekSheet(); return; }
    if (ds.gwk) { goalMenu = null; renderPlan(); openWeekSheet(ds.gwk); return; }
    if (ds.gdel) { const f = findGoal(ds.gdel); if (f) deleteGoal(f); return; }
    if (ds.gaddms) { const id = ds.gaddms; if ($('#goalsheet').classList.contains('on')) closeGoal(); openVision(id); msForm = true; msOnly = true; msPick = []; renderVision(); return; }
    if (ds.gdots) { goalMenu = goalMenu === ds.gdots ? null : ds.gdots; renderPlan(); return; }
    if (ds.spanup) { const on = !spanUp.has(ds.spanup); if (on) spanUp.add(ds.spanup); else spanUp.delete(ds.spanup); renderSpan(); return; }
    if (ds.gvb) { const f = findGoal(ds.gvb); if (f) setVision(ds.gvb, !f.g.vb); return; }
    if (ds.gfocus) { goalMenu = null; goalFilter = goalFilter === ds.gfocus ? focusParent(ds.gfocus) : ds.gfocus; goalEdit = null; msForm = false; wkForm = null; msOpen = null; renderPlan(); return; }
    if (ds.gedit) {
      const f = findGoal(ds.gedit);
      if (!f) return;
      goalEdit = f.key + '|' + f.g.id; goalUp = new Set(f.g.up || []);
      renderPlan();
      const inp = $('#p-goalin');
      if (inp) {  }
      return;
    }
    if (ds.gnewup) { const on = !goalUp.has(ds.gnewup); if (on) goalUp.add(ds.gnewup); else goalUp.delete(ds.gnewup); const box = el.closest('.ups'); if (box) box.innerHTML = '<small class="upl">Helps achieve</small>' + upRows(biggerGoals(goalEdit.split('|')[0]), (id) => goalUp.has(id), 'data-gnewup'); return; }
    if (ds.gup) { const f = goalOpen && findGoal(goalOpen); if (f) editGoals((G) => { const g = G[f.key].find((x) => x.id === f.g.id); g.up = g.up.includes(ds.gup) ? g.up.filter((x) => x !== ds.gup) : g.up.concat(ds.gup); }); return; }
    if (ds.gwdone) { tickWeekGoal(ds.gwdone); return; }
    if (el.id === 'g-more') { goalMore = !goalMore; renderGoalSheet(); return; }
    if (ds.gkidout) { const f = findGoal(ds.gkidout), id = goalOpen; if (f && id) editGoals((G) => { const g = G[f.key].find((x) => x.id === f.g.id); g.up = g.up.filter((x) => x !== id); }); return; }
    if (ds.pyear) { const yp = $('#ypop'); if (yp) yp.remove(); planStep(); plan.at = ds.pyear === today().slice(0, 4) ? today() : ds.pyear + '-01-01'; goalEdit = null; renderPlan(); scrollPlanTop(); return; }
    if (ds.pday) { planStep(); plan.view = 'day'; plan.at = ds.pday; goalEdit = null; renderPlan(); scrollPlanTop(); return; }
    if (ds.goaldone) { toggleGoal(ds.goaldone); return; }
    if (ds.gaddday) { addWeekDay(goalOpen, ds.gaddday); return; }
    if (ds.gtickday) { const f = findGoal(goalOpen); if (f) { const l = goalItems(f.key, f.g).filter((x) => x.k === ds.gtickday), was = l.every((x) => isDone(x.t, x.k)); const before = doneGoalIds(); snapshot(); l.forEach((x) => { if (isDone(x.t, x.k) === was) setDone(x.t, x.k, !was); }); save(); renderAll(); renderGoalSheet(); const r = sayReached(before); if (r) toast(reachedText(r), true); } return; }
    if (el.id === 'g-upmore') { upMore = !upMore; renderGoalSheet(); return; }
    if (ds.gtick) { const t = findTask(ds.gtick); if (t) tickWithGoals(t, ds.day, true); return; }
    if (ds.gunlink) { const f = goalOpen && findGoal(goalOpen); if (f) linkGoal(f.key, f.g.id, ds.gunlink, false); return; }
    if (ds.gpick) { const [key, gid] = ds.gpick.split('|'), f = findGoal(gid), t = pickFor && findTask(pickFor.id); if (f && t) { linkGoal(key, gid, t.id, !(f.g.links || []).includes(t.id)); renderGoalPick(); } return; }
    if (ds.pmonth && monthHeld) { monthHeld = false; return; }
    if (ds.pmonth && monthSel.size) { pickMonth(ds.pmonth); return; }
    if (ds.pmonth && monthEnd(ds.pmonth) < today() && !Object.keys(goalsMap()).some((k) => /^[ms]/.test(k) && monthsOf(k).includes(ds.pmonth))) { toast('That month has passed. Pick this month or later'); return; }
    if (ds.pmonth) { openMonthVision(ds.pmonth); return; }
    if (ds.time) { const t = findTask(ds.time); if (t) openQuick(ds.day, t, true); return; }
    if (ds.add) { openQuick(ds.add === 'selected' ? selDay : /^\d{4}-/.test(ds.add) ? ds.add : today()); return; }
    if (ds.pick) { selDay = ds.pick; const p = parse(selDay); if (p.getMonth() !== viewMonth.getMonth()) viewMonth = new Date(p.getFullYear(), p.getMonth(), 1); renderCalendar(); return; }
    if (ds.tog) {
      const on = !el.classList.contains('on');
      if (ds.tog.startsWith('brief.')) S.settings.brief[ds.tog.slice(6)] = on; else S.settings[ds.tog] = on;
      el.classList.toggle('on', on); el.setAttribute('aria-checked', on);
      save(); return;
    }
    if (ds.theme) { S.settings.theme = ds.theme; save(); applyTheme(); $$('[data-theme]').forEach((b) => b.classList.toggle('on', b.dataset.theme === ds.theme)); return; }
    if (ds.play) { const btn = e.target.closest('[data-play]'); if (btn.classList.contains('playing')) stopPreview(); else playPreview($('#' + ds.play).value, ds.play === 'st-ring', btn); return; }
    if (ds.tone) { S.settings.tone = ds.tone; save(); convo = []; $$('.tone').forEach((b) => b.classList.toggle('on', b.dataset.tone === ds.tone)); toast(TONES[ds.tone].label + ' it is'); return; }
    if (ds.fix) { try { N.fixPermission(ds.fix); } catch (er) { } return; }
    if (ds.test) { try { N.testRing(ds.test); } catch (er) { } toast(ds.test === 'brief' ? 'A test brief call rings in 5 seconds' : 'A test reminder rings in 5 seconds'); return; }
    if (ds.chip) {
      if (ds.chip === 'brief') { addMsg('me', 'Brief my day'); freshBrief('manual', () => talkStatus('Getting your brief…', true)).then((b) => { talkRest = b.lean ? () => buildBrief('manual', { rest: true }) : null; reply(briefText(b), { html: briefHtml(b) }); }); }
      else if (ds.chip === 'left') { addMsg('me', "What's left today?"); reply(leftText()); }
      else if (ds.chip === 'move') { addMsg('me', 'Move unfinished to tomorrow'); reply(moveUnfinished()); }
      return;
    }
    switch (el.id) {
      case 't-briefme': startCall('manual', null); break;
      case 'n-talk': openTalk(); setTimeout(() => { if (cur === 'talk' && !listenHandler) talkListen(); }, 120); break;
      case 'w-install': if (installEvt) { installEvt.prompt(); installEvt = null; renderSettings(); } break;
      case 'n-theme': S.settings.theme = isDark ? 'light' : 'dark'; save(); applyTheme(); show(cur, false); break;
      case 't-talk': openTalk(); setTimeout(() => { if (cur === 'talk' && !listenHandler) talkListen(); }, 120); break;
      case 't-fix': SET_OPEN.add('Ringing setup'); stack.length = 0; show('settings', false); setTimeout(() => { const p = $('#perm-sec'); if (p) p.scrollIntoView(); }, 50); break;
      case 'c-prev': viewMonth = calYear ? new Date(viewMonth.getFullYear() - 1, viewMonth.getMonth(), 1) : new Date(viewMonth.getFullYear(), viewMonth.getMonth() - 1, 1); renderCalendar(); break;
      case 'c-next': viewMonth = calYear ? new Date(viewMonth.getFullYear() + 1, viewMonth.getMonth(), 1) : new Date(viewMonth.getFullYear(), viewMonth.getMonth() + 1, 1); renderCalendar(); break;
      case 'c-fold': calOpen = false; renderCalendar(); { const sc = $('#s-calendar .scroll'); if (sc) sc.scrollTop = 0; } break;
      case 'c-month': if (!calOpen && !calYear) calOpen = true; /* the date goes straight to the year */ if (calVis) { const y = String(viewMonth.getFullYear()); plan.view = 'year'; plan.at = y === today().slice(0, 4) ? today() : y + '-01-01'; goalFilter = goalEdit = null; planTrail.length = 0; show("plan"); renderPlan(); scrollPlanTop(); break; } calYear = !calYear; renderCalendar(); break;
      case 'k-close': leaveTalk(); break;
      case 'k-mic': if (listenHandler) { micTap(sendTalk, talkStatus); } else talkListen(); break;
      case 'k-type': typing = !typing; $('#k-typerow').classList.toggle('hide', !typing); if (typing) $('#k-input').focus(); break;
      case 'k-send': { const v = $('#k-input').value; $('#k-input').value = ''; convoMode = false; sendTalk(v); break; }
      case 'r-done': ringDone(ring && ring.test ? 'dismiss' : 'done'); break;
      case 'r-snooze': ringDone('snooze'); break;
      case 'r-dismiss': ringDone('dismiss'); break;
      case 'i-answer': if (ring) startCall(ring.brief || 'manual', ring); break;
      case 'i-later': ringDone('later'); break;
      case 'b-speaker': if (call) { call.speaker = !call.speaker; el.classList.toggle('on', call.speaker); try { N.setSpeaker(call.speaker); } catch (er) { } } break;
      case 'b-talk': callTalk(); break;
      case 'k-pause': case 'b-pause': if (sp && sp.paused) resumeSpeech(); else pauseSpeech(); break;
      case 'c-today': calYear = false; selDay = today(); viewMonth = new Date(); viewMonth.setDate(1); renderCalendar(); break;
      case 'b-plan': endCall(); break;
      case 'b-end': endCall(); break;
      case 'toast-undo':
        if (toastMore) { const m = toastMore; toastMore = null; $('#toast').classList.remove('on'); m.fn(); break; }
        if (undoSnap) {
          const u = JSON.parse(undoSnap);
          S.tasks = u.tasks || []; S.trash = u.trash || [];
          if (u.goals) { S.settings.goals = u.goals; if ($('#allsheet').classList.contains('on')) renderAllGoals(); }
          undoSnap = null; commit(); $('#toast').classList.remove('on');
          if (cur === 'list' && !(listOpen && findTask(listOpen.id))) goBack();
        }
        break;
      case 'st-preview': previewVoice(); break;
      case 'sy-google': googleAction('#sy-gmsg'); break;
      case 'sy-emailon': syEmail = true; $('#syncbox').innerHTML = syncBox(); setTimeout(() => { const f = $('#sy-email');  }, 50); break;
      case 'w-google': googleAction('#w-msg'); break;
      case 'w-emailon': $('#welcome').classList.add('wem');  break;
      case 'sy-in': syncAction('in', '#sy-email', '#sy-pw', '#sy-msg'); break;
      case 'sy-up': syncAction('up', '#sy-email', '#sy-pw', '#sy-msg'); break;
      case 'sy-reset': syncAction('reset', '#sy-email', '#sy-pw', '#sy-msg'); break;
      case 'sy-now': try { if (window.EasySync) EasySync.push(S); } catch (er) { } if (update) startUpdate(); else { updAuto = true; checkUpdate(true); } refreshUpdRow(); break;
      case 'ag-delall': confirmIdentity('Delete all visions, months and weeks', deleteAllGoals); break;
      case 'sy-out': EasySync.signOut().then(() => { toast('Signed out. Your plan stays on this device'); syncRefresh(); }); break;
      case 'w-in': syncAction('in', '#w-email', '#w-pw', '#w-msg'); break;
      case 'w-up': syncAction('up', '#w-email', '#w-pw', '#w-msg'); break;
      case 'w-skip': try { localStorage.setItem('easyai-skipsync', '1'); } catch (er) { } $('#welcome').classList.remove('on'); break;
      case 'st-voicereset':
        S.settings.voice = JSON.parse(JSON.stringify(DEF.voice));
        applyVoice(false);
        toast('Voice reset to default');
        setTimeout(() => { if ($('#voicebox')) $('#voicebox').innerHTML = voiceHtml(); }, 600);
        break;
      case 'st-test': testConnection(); break;
      case 'st-elpreview': previewVoice(); break;
      case 'st-elsave': {
        const v = $('#st-elkey').value.trim();
        try { N.setElevenKey(v); } catch (er) { }
        elVoices = null;
        renderSettings();
        toast(v ? 'ElevenLabs key saved' : 'ElevenLabs key removed. Using the phone voice');
        if (v) { loadElVoices(); setTimeout(previewVoice, 400); }
        break;
      }
      case 'st-keysave': {
        const v = $('#st-key').value.trim();
        if (v && !/^sk-ant-/.test(v)) { $('#st-keystat').className = 'status bad'; $('#st-keystat').textContent = 'That doesn\'t look like a Claude key. It starts with sk-ant-'; break; }
        try { N.setApiKey(v); } catch (er) { }
        convo = [];
        renderSettings();
        toast(v ? 'API key saved' : 'API key removed');
        if (v) testConnection();
        break;
      }
      case 'q-save': saveQuick(); break;
      case 'l-back': case 'h-back': goBack(); break;
      case 'l-details': { const t = listOpen && findTask(listOpen.id); if (t) openEditor(t, listOpen.day); break; }
      case 'l-meta': { const t = listOpen && findTask(listOpen.id); if (t) openQuick(listOpen.day, t, true); break; }
      case 'l-rename': renameFromList(); break;
      case 'l-add': openAddStep('step'); break;
      case 'l-addtitle': openAddStep('title'); break;
      case 'l-share': { listMenu(false); const t = listOpen && findTask(listOpen.id); if (t) shareText(reminderShareText(t, listOpen.day), t.title); break; }
      case 'r-move': ringMove(); break;
      case 'l-addsave': addStepFromInput(true); break;
      case 'l-delete': {
        listMenu(false);
        const t = listOpen && findTask(listOpen.id);
        if (!t) break;
        if (t.repeat) { openRowMenu(t, listOpen.day); break; }
        snapshot(); deleteTask(t); goBack(); commit('Deleted ' + t.title + ' · in History', true);
        break;
      }
      case 'st-history': show('history'); break;
      case 't-planlink': openPlan('today', today()); break;
      case 't-update': case 'st-update': startUpdate(); break;
      case 't-updlater': try { localStorage.setItem('easyai-updlater', String(Date.now() + 3 * 864e5)); } catch (er) { } renderSetupCard(); break;
      case 'st-getlink': if (WEB) openLink(GET_LINK); else shareText('Get Easy AI for Android: ' + GET_LINK, 'Easy AI'); break;
      case 'c-planlink': openPlan('calendar', selDay); break;
      case 'p-back': back(); break;
      case 'p-ms': planStep(); plan.view = 'month'; plan.at = $('#p-ms').dataset.month === today().slice(0, 7) ? today() : $('#p-ms').dataset.month + '-01'; goalFilter = goalEdit = null; renderPlan(); scrollPlanTop(); break;
      case 'p-vis': planStep(); plan.view = 'year'; plan.at = plan.at.slice(0, 4) === today().slice(0, 4) ? today() : plan.at.slice(0, 4) + '-01-01'; goalFilter = goalEdit = null; renderPlan(); scrollPlanTop(); break;
      case 'sel-go': openSpan(); break;
      case 'sel-x': clearMonths(); break;
      case 'sp-yes': spanYes(); break;
      case 'sp-no': closeSpan(); break;
      case 'p-vbprint': printVision(); break;
      case 'p-goaladd': startGoalEdit(); break;
      case 'aw-yes': startWeekGoal(); break;
      case 'aw-no': closeAsk(); break;
      case 'wk-save': saveWeekSheet(); break;
      case 'wk-cancel': closeWeekSheet(); break;
      case 'mo-chg': if (moS) { moS.edit = true; renderMonthSheet(); } break;
      case 'mo-cancel': closeMonthSheet(); break;
      case 'mo-save': saveMonthSheet(); break;
      case 'wk-same': { const i = $('#wk-what'); i.value = $('#wk-same').dataset.t || ''; break; }
      case 'p-goalcancel': goalEdit = null; renderPlan(); break;
      case 'p-goalsave': saveGoal(); break;
      case 'g-ok': closeGoal(); break;
      case 'gp-done': closeGoalPick(); break;
      case 'gp-unstar': { const t = pickFor && findTask(pickFor.id); closeGoalPick(); if (t && t.star) toggleStar(t); break; }
      case 'lk-link': lockLink(); break;
      case 'lk-pwgo': lockPassword(); break;
      case 'g-delete': {
        const f = goalOpen && findGoal(goalOpen);
        if (!f) break;
        deleteGoal(f);
        break;
      }
      case 'set-qx': $('#set-q').value = ''; filterSettings();  break;
      case 'h-empty':
        if (emptyArmed > Date.now()) { S.trash = []; emptyArmed = 0; save(); renderHistory(); toast('History emptied'); }
        else { emptyArmed = Date.now() + 4000; renderHistory(); setTimeout(() => { if (cur === 'history') renderHistory(); }, 4100); }
        break;
      case 'r-delete': deleteFromMenu(false); break;
      case 'r-deleteall': deleteFromMenu(true); break;
      case 'r-editfull': { const t = menuFor && findTask(menuFor.id), d = menuFor && menuFor.day; closeRowMenu(); if (t) openEditor(t, d); break; }
      case 'q-time': if (!quick) break; quick.timeOn = true; qWheel(!qWheelOn()); break;
      case 'q-notime': if (!quick) break; if (qWheelOn()) qWheel(false); quick.timeOn = false; qText(); break;
      case 'q-chev': { const open = $('#q-more').classList.toggle('hide') === false; el.classList.toggle('open', open); el.setAttribute('aria-expanded', open); if (open) qText(); break; }
      case 'e-notime': setTimeOn(false); break;
      case 'e-settime': setTimeOn(true); setWheelTime(nextHour()); break;
      case 'e-delete': {
        const t = editing && findTask(editing.id);
        if (t) { snapshot(); deleteTask(t); closeEditor(); commit('Deleted ' + t.title + ' · in History', true); if (cur === 'list') goBack(); }
        break;
      }
      default: break;
    }
  });
  $('#sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet' && downOn('sheet')) closeEditor(); });
  $('#movesheet').addEventListener('click', (e) => { if (e.target.id === 'movesheet' && downOn('movesheet')) closeMove(); });
  $('#quick').addEventListener('click', (e) => { if (e.target.id === 'quick' && downOn('quick')) closeQuick(); });
  // a tap outside a pop-up closes it
  $('#allsheet').addEventListener('click', (e) => { if (e.target.id === 'allsheet' && downOn('allsheet')) closeAllGoals(); });
  $('#mosheet').addEventListener('click', (e) => { if (e.target.id === 'mosheet' && downOn('mosheet')) closeMonthSheet(); });
  $('#wksheet').addEventListener('click', (e) => { if (e.target.id === 'wksheet' && downOn('wksheet')) closeWeekSheet(); });
  $('#askweek').addEventListener('click', (e) => { if (e.target.id === 'askweek' && downOn('askweek')) $('#aw-no').click(); });
  $('#rowmenu').addEventListener('click', (e) => { if (e.target.id === 'rowmenu' && downOn('rowmenu')) closeRowMenu(); });
  $('#vbmenu').addEventListener('click', (e) => { if (e.target.id === 'vbmenu' && downOn('vbmenu')) closeVbMenu(); });
  $('#goalsheet').addEventListener('click', (e) => { if (e.target.id === 'goalsheet' && downOn('goalsheet')) closeGoal(); });
  $('#goalpick').addEventListener('click', (e) => { if (e.target.id === 'goalpick' && downOn('goalpick')) closeGoalPick(); });
  $('#g-title').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); closeGoal(); } });
  $('#q-what').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveQuick(); } });
  $('#set-q').addEventListener('input', filterSettings);
  $('#q-what').addEventListener('input', () => linksSoon(quickLinks));
  $('#q-what').addEventListener('paste', () => setTimeout(quickLinks, 0));
  $('#set-q').addEventListener('keydown', (e) => { if (e.key === 'Escape' && e.target.value) { e.stopPropagation(); e.target.value = ''; filterSettings(); } if (e.key === 'Enter') e.target.blur(); });
  document.addEventListener('keydown', (e) => {
    if (e.target.id !== 'p-goalin') return;
    if (e.key === 'Enter') { e.preventDefault(); saveGoal(); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); goalEdit = null; renderPlan(); }
  });
  $('#l-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addStepFromInput(true); } if (e.key === 'Escape') { $('#l-input').value = ''; $('#l-input').blur(); } });
  $('#l-input').addEventListener('blur', () => { setTimeout(() => { if (document.activeElement !== $('#l-input') && !$('#l-addrow').classList.contains('hide')) addStepFromInput(false); }, 120); });
  $('#l-addsave').addEventListener('pointerdown', (e) => e.preventDefault());
  ['#q-date', '#q-remind', '#q-repeat'].forEach((q) => $(q).addEventListener('change', qText));
  $('#e-date').addEventListener('change', dayText);
  $('#e-remind').addEventListener('change', chipText);
  $('#e-repeat').addEventListener('change', chipText);
  $('#e-date').addEventListener('input', dayText);
  $('#m-date').addEventListener('change', (e) => { if (e.target.value) doMove(e.target.value); });
  $('#e-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if ($('#sheet').classList.contains('movemode')) { moveFromSheet(); return; }
    const title = $('#e-what').value.trim();
    if (!title) { $('#e-err').textContent = 'Give it a name.'; return; }
    const date = $('#e-date').value || today();
    const time = timeOn ? wheelTime() : '';
    const remind = $('#e-remind').value;
    const f = { title, date, time, remind: time ? (remind === '' ? -1 : Number(remind)) : null, repeat: $('#e-repeat').value || null };
    snapshot();
    let t = editing && findTask(editing.id);
    if (t) updateTask(t, f); else t = addTask(f);
    const timeOnly = $('#sheet').classList.contains('timeonly');
    closeEditor();
    commit(timeOnly ? (t.time ? 'Moved to ' + fmt12(t.time) : 'Now any time') : t.time && t.remind != null ? remindLabel(t.remind) : '', false);
  });
  $('#k-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); const v = e.target.value; e.target.value = ''; convoMode = false; sendTalk(v); } });
  document.addEventListener('input', (e) => {
    const id = e.target.id;
    if (id === 'st-rate') $('#st-ratev').textContent = Number(e.target.value).toFixed(2) + '×';
    if (id === 'st-pitch') $('#st-pitchv').textContent = Number(e.target.value).toFixed(2);
  });
  document.addEventListener('change', (e) => {
    const id = e.target.id;
    if (id === 'st-chime') { S.settings.chime = e.target.value; save(); playPreview(e.target.value, false, $('[data-play="st-chime"]')); }
    if (id === 'st-ring') { S.settings.ringtone = e.target.value; save(); playPreview(e.target.value, true, $('[data-play="st-ring"]')); }
    if (id === 'st-gm') { S.settings.greetMorning = e.target.value.slice(0, 60); save(); renderToday(); }
    if (id === 'st-ge') { S.settings.greetEvening = e.target.value.slice(0, 60); save(); }
    if (id === 'st-voice') { S.settings.voice.name = e.target.value; applyVoice(true); }
    if (id === 'st-elvoice') { try { N.setElevenVoice(e.target.value); } catch (er) { } previewVoice(); }
    if (id === 'st-engine') { S.settings.voice.engine = e.target.value; S.settings.voice.name = ''; applyVoice(false); toast('Switching voice engine…'); }
    if (id === 'st-rate') { S.settings.voice.rate = Number(e.target.value); applyVoice(true); }
    if (id === 'st-pitch') { S.settings.voice.pitch = Number(e.target.value); applyVoice(true); }
    if (id === 'st-morning' && validTime(e.target.value)) { S.settings.morning = normTime(e.target.value); save(); toast('Morning check-in at ' + fmt12(S.settings.morning)); }
    if (id === 'st-evening' && validTime(e.target.value)) { S.settings.evening = normTime(e.target.value); save(); toast('Evening check-out at ' + fmt12(S.settings.evening)); }
    if (id === 'st-remind') { S.settings.defaultRemind = Number(e.target.value); save(); }
    if (id === 'st-lockafter') { const i = lockInfo(); N.lockOptions(!!i.bio, Number(e.target.value)); }
    if (id === 'st-keep') { S.settings.keepDays = Number(e.target.value) || 30; purgeTrash(); save(); renderSettings(); }
    if (id === 'st-name') { S.settings.name = e.target.value.trim().slice(0, 30); save(); }
  });

  // logos
  function logoHtml(n) {
    const r = Math.round(n * 0.28);
    const img = Math.round(n * 0.9);
    return `<span class="logo" style="width:${n}px;height:${n}px;border-radius:${r}px"><img src="logo-mark.png" width="${img}" height="${img}" alt=""></span>`;
  }
  $$('[data-logo]').forEach((el) => { el.outerHTML = logoHtml(Number(el.dataset.logo)); });

  // ---------- called by the phone ----------
  // ---------- app lock ----------
  // locked: the plan is hidden until the PIN or fingerprint. lockUi: the PIN screen is up (to unlock, or to choose a PIN).
  let locked = false, lockUi = '', lockPin = '', lockFirst = '', lockThen = null, lockBusy = false, bioAsked = false, hiddenAt = 0, waitTimer = null, seenTimer = null, phoneAsked = false;
  function lockInfo() { try { return JSON.parse(N.lockInfo()); } catch (e) { return { on: false }; } }
  const ICON_FP = '<svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M6.5 5.2A9 9 0 0121 12.4c0 1.4-.1 2.6-.4 3.8M3.6 8.8A9 9 0 003 12.1c0 1.5-.2 2.6-.7 3.8M12 12c0 3.6-.8 6.3-2.3 8.8M15.8 20.8c.8-2.3 1.2-5 1.2-8.6a5 5 0 00-10 0c0 2.9-.5 5-1.6 7"/></svg>';
  const ICON_BACK = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5h10a2 2 0 012 2v10a2 2 0 01-2 2H9l-6-7z"/><path d="M12 9.5l5 5M17 9.5l-5 5"/></svg>';
  const LOCKSAY = { unlock: 'Enter your PIN', verify: 'Enter your PIN', new: 'Choose a 4-digit PIN', again: 'Enter it again', password: 'Sign in to choose a new PIN' };
  function lockPaint(msg, bad) {
    const i = lockInfo(), fp = lockUi === 'unlock' && i.bio && i.bioReady, pw = lockUi === 'password';
    $('#lk-sub').textContent = msg || LOCKSAY[lockUi] || '';
    $('#lk-sub').classList.toggle('bad', !!bad);
    $$('#lk-dots i').forEach((d, n) => d.classList.toggle('on', n < lockPin.length));
    $('#lk-dots').classList.toggle('hide', pw); $('#lk-pad').classList.toggle('hide', pw); $('#lk-form').classList.toggle('hide', !pw);
    $('#lk-pad').innerHTML = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button type="button" data-lk="${n}">${n}</button>`).join('')
      + (fp ? `<button type="button" class="x" data-lk="fp" aria-label="Use fingerprint">${ICON_FP}</button>` : '<span></span>')
      + `<button type="button" data-lk="0">0</button><button type="button" class="x" data-lk="del" aria-label="Delete last digit">${ICON_BACK}</button>`;
    $('#lk-link').textContent = lockUi === 'unlock' ? 'Forgot PIN?' : pw ? 'Back to PIN' : 'Cancel';
  }
  function lockOpen(mode, then) {
    lockUi = mode; lockPin = ''; lockThen = then || null; clearInterval(waitTimer);
    document.documentElement.classList.add('locked');
    lockPaint();
  }
  function lockClose() {
    lockUi = ''; lockPin = lockFirst = ''; clearInterval(waitTimer); $('#lk-pw').value = '';
    document.documentElement.classList.remove('locked', 'lockfront');
  }
  /** Hides the plan. A call or a talk in progress ends first, so nothing is read out behind the lock. */
  function lockNow() {
    if (locked || !lockInfo().on) return;
    if (cur === 'call') endCall(); else if (cur === 'talk') leaveTalk();
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    locked = true; bioAsked = false;
    lockOpen('unlock');
  }
  function unlocked() {
    const go = lockThen;
    locked = false; hiddenAt = 0;
    lockClose();
    renderAll();
    if (go) go();
  }
  const ringing = () => (cur === 'ring' || cur === 'incoming') && !document.documentElement.classList.contains('lockfront');
  /** Asks for the fingerprint by itself, once, as soon as the PIN screen can be seen. */
  function lockSeen() {
    clearTimeout(seenTimer);
    // a moment's pause, so a reminder that opened the app is on screen first and isn't covered
    seenTimer = setTimeout(() => {
      if (!locked || lockUi !== 'unlock' || bioAsked || phoneAsked || document.hidden || ringing()) return;
      const i = lockInfo();
      if (!i.bio || !i.bioReady) return;
      bioAsked = true;
      try { N.lockFingerprint(); } catch (e) { }
    }, 300);
  }
  /** Something on a ringing reminder or Talk needs the plan: unlock first, then carry on. */
  function needUnlock(fn) {
    if (ring) { try { N.stopRinging(JSON.stringify(ring)); } catch (e) { } }
    lockOpen('unlock', fn);
    document.documentElement.classList.add('lockfront');
    bioAsked = false;
    lockSeen();
  }
  function lockBack() {
    if (lockUi === 'password') { lockOpen('unlock', lockThen); return true; }
    if (!locked) { lockClose(); return true; }
    if (ring && document.documentElement.classList.contains('lockfront')) { lockThen = null; document.documentElement.classList.remove('lockfront'); return true; }
    return false;
  }
  function lockWaiting(s) {
    clearInterval(waitTimer);
    const end = Date.now() + s * 1000;
    const tick = () => {
      const left = Math.ceil((end - Date.now()) / 1000);
      if (left <= 0 || (lockUi !== 'unlock' && lockUi !== 'verify')) { clearInterval(waitTimer); if (lockUi) lockPaint(); return; }
      lockPaint('Too many tries. Wait ' + (left > 59 ? Math.ceil(left / 60) + ' min' : left + ' s'), true);
    };
    tick(); waitTimer = setInterval(tick, 1000);
  }
  async function lockKey(k) {
    if (lockBusy || !lockUi) return;
    if (k === 'fp') { try { N.lockFingerprint(); } catch (e) { } return; }
    if (k === 'del') { lockPin = lockPin.slice(0, -1); lockPaint(); return; }
    if (lockPin.length >= 4) return;
    lockPin += k;
    lockPaint();
    if (lockPin.length < 4) return;
    const pin = lockPin, mode = lockUi;
    lockBusy = true;
    await new Promise((r) => setTimeout(r, 90)); // let the last dot show
    try {
      if (mode === 'new') { lockFirst = pin; lockUi = 'again'; lockPin = ''; lockPaint(); return; }
      if (mode === 'again') {
        if (pin !== lockFirst) { lockUi = 'new'; lockPin = lockFirst = ''; lockPaint("Those didn't match. Choose a PIN", true); return; }
        if (!(await N.lockSetPin(pin))) { lockUi = 'new'; lockPin = ''; lockPaint("Couldn't save that PIN. Try again", true); return; }
        const go = lockThen;
        if (locked) { unlocked(); return; }
        lockClose(); if (go) go();
        return;
      }
      const r = JSON.parse(await N.lockCheck(pin));
      lockPin = '';
      if (r.ok) { if (mode === 'verify') { const go = lockThen; lockClose(); if (go) go(); } else unlocked(); return; }
      if (r.wait) lockWaiting(r.wait);
      else lockPaint('Wrong PIN. Try again', true);
    } catch (e) { lockPin = ''; lockPaint('Something went wrong. Try again', true); } finally { lockBusy = false; }
  }
  function lockLink() {
    if (lockUi !== 'unlock') { lockBack(); return; }
    const i = lockInfo();
    if (i.phoneLock) { phoneAsked = true; try { N.lockPhone(); } catch (e) { } return; }
    if (syncInfo().signedIn) { clearInterval(waitTimer); lockUi = 'password'; lockPin = ''; lockPaint(); $('#lk-pw').focus(); return; }
    lockPaint(WEB ? "Connect to the internet and reload, then try again" : "Set a screen lock on your phone first, then try again", true);
  }
  /** Forgot PIN without a phone screen lock: the Easy AI account password proves it's you. Nothing is deleted. */
  async function lockPassword() {
    const pw = $('#lk-pw').value;
    if (!pw || lockBusy) return;
    lockBusy = true;
    lockPaint('Checking…');
    try { await EasySync.signIn(syncInfo().email, pw); $('#lk-pw').value = ''; lockOpen('new', lockThen); }
    catch (e) { lockPaint(EasySync.message(e), true); } finally { lockBusy = false; }
  }
  function lockSection() {
    const i = lockInfo();
    const row = (n, d, right) => `<div class="sr"><div><div class="n">${n}</div>${d ? `<div class="d">${d}</div>` : ''}</div>${right}</div>`;
    const sw = (id, on, label) => `<button class="tog${on ? ' on' : ''}" role="switch" aria-checked="${!!on}" aria-label="${label}" data-lockset="${id}"></button>`;
    const opts = [[0, 'Straight away'], [1, '1 minute'], [5, '5 minutes'], [15, '15 minutes']].map(([v, l]) => `<option value="${v}"${Number(i.after) === v ? ' selected' : ''}>${l}</option>`).join('');
    return `<section class="sec"><h2>App lock</h2><div class="box">
      ${row('App lock', i.on ? '' : WEB ? 'Ask for Touch ID or a PIN to open Easy AI' : 'Ask for your fingerprint or PIN to open Easy AI', sw('on', i.on, 'App lock'))}
      ${i.on && WEB ? row('Touch ID', i.bioReady ? 'Use the fingerprint on this computer' : 'This computer has no fingerprint reader', sw('bio', i.bio && i.bioReady, 'Touch ID')) : ''}
      ${i.on && !WEB ? row('Fingerprint', i.bioReady ? '' : "Add a fingerprint in your phone's settings first", sw('bio', i.bio && i.bioReady, 'Fingerprint')) : ''}
      ${i.on ? `<div class="sr"><span class="n">Lock after leaving for</span><select class="pick" id="st-lockafter" aria-label="Lock after leaving for">${opts}</select></div>
      <button class="sr link" data-lockset="pin"><span class="n">Change PIN</span></button>` : ''}
      </div>${i.on ? '<p class="note">Reminders still ring and show their name while Easy AI is locked.</p>' : ''}</section>`;
  }
  function lockSetting(what) {
    const i = lockInfo();
    if (what === 'bio') {
      if (!i.bioReady) { toast(WEB ? 'This computer has no fingerprint reader' : "Add a fingerprint in your phone's settings first"); return; }
      N.lockOptions(!i.bio, i.after); renderSettings(); return;
    }
    if (what === 'pin') { lockOpen('verify', () => lockOpen('new', () => { renderSettings(); toast('PIN changed'); })); return; }
    if (i.on) { lockOpen('verify', () => { N.lockOff(); renderSettings(); }); return; }
    // there must be a way back in if the PIN is forgotten
    if (!i.phoneLock && !syncInfo().signedIn) { toast(WEB ? 'Sign in above first, so you can get back in if you forget the PIN' : "Set a screen lock on your phone first, so you can get back in if you forget the PIN"); return; }
    lockOpen('new', () => { const n = lockInfo(); if (n.bioReady) N.lockOptions(true, n.after); renderSettings(); toast('App lock is on'); });
  }
  function onHide() {
    if (!lockInfo().on) return;
    if (!hiddenAt) hiddenAt = Date.now();
    document.documentElement.classList.add('curtain');
  }
  function onShow() {
    document.documentElement.classList.remove('curtain');
    if (hiddenAt && Date.now() - hiddenAt >= Number(lockInfo().after) * 60000) lockNow();
    hiddenAt = 0;
    if (locked) { if (lockUi === 'unlock' && !lockThen) bioAsked = false; lockSeen(); }
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) onHide(); else onShow(); });
  document.addEventListener('keydown', (e) => {
    if (!lockUi || ringing()) return;
    e.stopPropagation();
    if (lockUi === 'password') { if (e.key === 'Escape') lockBack(); else if (e.key === 'Tab' && !e.target.closest('#lock')) { e.preventDefault(); $('#lk-pw').focus(); } return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    if (/^[0-9]$/.test(e.key)) lockKey(e.key);
    else if (e.key === 'Backspace') lockKey('del');
    else if (e.key === 'Escape') lockBack();
    else if ((e.key === 'Enter' || e.key === ' ') && e.target.closest && e.target.closest('#lock button')) e.target.click();
  }, true);

  window.EasyAI = {
    openRing,
    onHide, onShow,
    onLockAuth(kind, ok) {
      if (kind === 'device') phoneAsked = false;
      if (!locked || !ok) return;
      if (kind === 'bio') unlocked();
      else lockOpen('new', lockThen); // the phone's own lock was right: choose a new PIN
    },
    back,
    onResume() {
      load();
      checkUpdate();
      try { if (window.EasySync) EasySync.push(S); } catch (e) { }
      if (cur === 'today') renderToday();
      else if (cur === 'calendar') renderCalendar();
      else if (cur === 'settings') renderSettings();
      else if (cur === 'list') { if (listOpen && findTask(listOpen.id)) renderList(); else goBack(); }
      else if (cur === 'history') renderHistory();
      else if (cur === 'plan') renderPlan();
    },
    onPermissions() { if (cur === 'settings') renderSettings(); if (cur === 'today') renderSetupCard(); },
    onVoices() { if (cur === 'settings' && $('#voicebox')) $('#voicebox').innerHTML = voiceHtml(); },
    onElevenVoices(json) { gotElVoices(json); },
    onLinkPreview(json) { gotPreview(json); },
    onTheme() { applyTheme(); },
    onUpdate(kind, ok) { onUpdate(kind, ok); },
    onConfirm(ok) { onConfirm(ok); },
    getState() { return S; },
    applyRemote(tasks, settings, u) {
      if (tasks) S.tasks = tasks.filter((t) => t && t.id && validDate(t.date));
      if (settings) {
        ['name', 'morning', 'evening', 'morningOn', 'eveningOn', 'defaultRemind', 'voiceReplies', 'greetMorning', 'greetEvening', 'tone', 'brief', 'chime', 'ringtone', 'goals']
          .forEach((k) => { if (settings[k] !== undefined) S.settings[k] = k === 'brief' ? Object.assign({}, DEF.brief, settings[k]) : k === 'goals' ? Object.assign({}, settings[k]) : settings[k]; });
        S.settings._u = u || Date.now();
      }
      save();
      renderAll();
      if (cur === 'settings' && settings) renderSettings();
      if (cur === 'plan' && settings) renderPlan();
    },
    onTalkLaunch() { startLaunch('talk'); },
    onLaunch(mode) { startLaunch(mode); },
    answerRing() { if (cur === 'incoming' && ring) startCall(ring.brief || 'manual', ring); },
    onSpeak(type, id) { if (type === 'done') onSpoken(id); },
    onClaudeEvent(id, ev) {
      const st = streams[id];
      if (!st || !ev) return;
      if (ev.type === 'content_block_start') {
        const b = Object.assign({}, ev.content_block);
        if (b.type === 'text') b.text = b.text || '';
        if (b.type === 'thinking') { b.thinking = b.thinking || ''; b.signature = b.signature || ''; }
        if (b.type === 'tool_use') { b.input = null; st.json[ev.index] = ''; } // filled in when it has fully arrived
        st.msg.content[ev.index] = b;
      } else if (ev.type === 'content_block_delta') {
        const b = st.msg.content[ev.index];
        if (!b || !ev.delta) return;
        if (ev.delta.type === 'text_delta') { b.text += ev.delta.text || ''; if (st.onText && ev.delta.text) st.onText(ev.delta.text); }
        else if (ev.delta.type === 'input_json_delta') st.json[ev.index] += ev.delta.partial_json || '';
        else if (ev.delta.type === 'thinking_delta') b.thinking = (b.thinking || '') + (ev.delta.thinking || '');
        else if (ev.delta.type === 'signature_delta') b.signature = (b.signature || '') + (ev.delta.signature || '');
      } else if (ev.type === 'content_block_stop') {
        const b = st.msg.content[ev.index];
        if (b && b.type === 'tool_use') { try { b.input = st.json[ev.index] ? JSON.parse(st.json[ev.index]) : {}; } catch (e) { b.input = null; } }
      } else if (ev.type === 'message_delta') {
        if (ev.delta && ev.delta.stop_reason) st.msg.stop_reason = ev.delta.stop_reason;
      } else if (ev.type === 'error') st.err = ev.error || { type: 'error' };
    },
    onClaudeEnd(id, status, text) {
      const st = streams[id];
      if (!st) return;
      delete streams[id];
      if (status === 200 && !st.err) { st.msg.content = st.msg.content.filter(Boolean); st.resolve({ status: 200, json: st.msg }); return; }
      let json = null; try { json = JSON.parse(text); } catch (e) { }
      if (!json && st.err) json = { error: st.err };
      st.resolve({ status: status === 200 ? 529 : status, json });
    },
    onListen(ev) { if (listenHandler) listenHandler(ev); },
    onClaude(id, status, text) {
      const f = claudeWaiters[id];
      if (!f) return;
      delete claudeWaiters[id];
      let json = null; try { json = JSON.parse(text); } catch (e) { }
      f({ status, json });
    }
  };

  // ---------- start ----------
  load();
  setTimeout(checkUpdate, 2500);
  try { if (N.webOk) N.webOk(); } catch (e) { } // these screens started fine
  try { N.setVoice(JSON.stringify(S.settings.voice)); } catch (e) { }
  applyTheme();
  if (window.EasySync) EasySync.onChange(syncRefresh);
  if (WEB) {
    let lastW = null;
    window.addEventListener('resize', () => { const w = wide(); if (w !== lastW) { lastW = w; show(cur, false); } });
    document.addEventListener('keydown', (e) => {
      const t = e.target;
      if (e.key === 'Escape' && !$('#welcome.on')) { if (t && t.blur) t.blur(); back(); return; }
      if (e.ctrlKey || e.metaKey || e.altKey || (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable))) return;
      if (['ring', 'incoming', 'call'].includes(cur) || $('#welcome.on')) return;
      if ((e.key === 'n' || e.key === 'N') && cur !== 'talk') { e.preventDefault(); openQuick(base === 'calendar' ? selDay : today()); }
      if (e.key === ' ') { // hold Space to talk, let go to send; a quick tap does nothing
        e.preventDefault();
        if (e.repeat || spaceDown) return;
        spaceDown = performance.now(); spaceOn = false;
        clearTimeout(spaceTimer);
        spaceTimer = setTimeout(() => { // still held: now it listens
          if (!spaceDown) return;
          spaceOn = true;
          if (cur !== 'talk') { openTalk(); setTimeout(() => { if (spaceDown && cur === 'talk' && !listenHandler) talkListen(); }, 120); }
          else if (!listenHandler) talkListen();
        }, 300);
      }
      // Arrow left/right: change day (like swiping)
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (cur === 'plan') { e.preventDefault(); planShift(e.key === 'ArrowRight' ? 1 : -1); return; }
        if (cur !== 'today' && cur !== 'calendar') return;
        e.preventDefault();
        const go = e.key === 'ArrowRight' ? 1 : -1;
        const baseDay = cur === 'today' ? today() : selDay;
        selDay = addDays(baseDay, go);
        const p = parse(selDay);
        viewMonth = new Date(p.getFullYear(), p.getMonth(), 1);
        calYear = false;
        if (cur !== 'calendar') { stack.length = 0; show('calendar', false); } else renderCalendar();
        // slide animation on the plan list
        const list = $('#c-plan');
        list.style.transition = 'none';
        list.style.transform = `translateX(${go > 0 ? 60 : -60}px)`;
        list.style.opacity = '0';
        requestAnimationFrame(() => requestAnimationFrame(() => {
          list.style.transition = 'transform .18s ease, opacity .18s ease';
          list.style.transform = '';
          list.style.opacity = '';
        }));
      }
    });
  }
  if (WEB) {
    document.documentElement.classList.add('web');
    let skip = false; try { skip = localStorage.getItem('easyai-skipsync') === '1'; } catch (e) { }
    setTimeout(() => { if (syncInfo().available && !syncInfo().signedIn && !skip && $('#welcome')) $('#welcome').classList.add('on'); }, 1500);
    // Listen for service worker update and show a banner
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', (e) => {
        if (e.data && e.data.type === 'update') {
          const t = $('#toast');
          t.textContent = '';
          const sp = document.createElement('span');
          sp.textContent = 'New update available';
          const btn = document.createElement('button');
          btn.textContent = 'Update';
          btn.style.cssText = 'background:#fff;color:var(--ink);border:0;border-radius:8px;padding:6px 14px;font:700 14px Figtree,sans-serif;cursor:pointer';
          btn.onclick = () => location.reload();
          t.appendChild(sp);
          t.appendChild(btn);
          t.classList.add('on');
        }
      });
      // Also check for waiting SW on page load (in case update arrived while closed)
      navigator.serviceWorker.ready.then((reg) => {
        reg.addEventListener('updatefound', () => {
          const nw = reg.installing;
          if (nw) nw.addEventListener('statechange', () => {
            if (nw.state === 'activated') location.reload();
          });
        });
      });
    }
  }
  lockNow();
  let mode0 = ''; try { mode0 = N.launchMode ? N.launchMode() : ''; } catch (e) { }
  show('today', false);
  if (mode0) startLaunch(mode0);
  setInterval(() => { if (cur === 'today') renderToday(); }, 60000);
  let pend = ''; try { pend = N.takePendingRing(); } catch (e) { }
  if (pend) { try { openRing(JSON.parse(pend)); } catch (e) { } }
  if (WEB && /[?&]talk=1/.test(location.search)) { openTalk(); try { history.replaceState(null, '', location.pathname); } catch (e) { } }

  // ---------- browser preview stand-in for the phone ----------
  function makeMockNative() {
    const ls = (() => { try { return window.localStorage; } catch (e) { return null; } })();
    let mem = '', key = '';
    return {
      loadState: () => (ls ? ls.getItem('easyai') : mem) || '',
      saveState: (j) => { if (ls) ls.setItem('easyai', j); else mem = j; },
      takePendingRing: () => '',
      ringAction: () => {}, stopRinging: () => {}, ringClosed: () => {}, setStatusBar: () => {},
      canSpeak: () => true,
      speak: (t, id) => setTimeout(() => window.EasyAI.onSpeak('done', id), Math.min(6000, 300 + t.length * 30)),
      speakQueued: (() => { let q = [], timer = null; const next = () => { const it = q.shift(); if (!it) { timer = null; return; } timer = setTimeout(() => { window.EasyAI.onSpeak('done', it.id); next(); }, Math.min(3000, 200 + it.t.length * 25)); };
        const f = (t, id, first) => { if (first) { clearTimeout(timer); timer = null; q = []; } q.push({ t, id }); if (!timer) next(); };
        f.stop = () => { clearTimeout(timer); timer = null; q = []; }; window.__mockSpeech = f; return f; })(),
      stopSpeaking: () => { window.__mockSpeech && window.__mockSpeech.stop(); }, pauseSpeaking: () => { window.__mockSpeech && window.__mockSpeech.stop(); }, setSpeaker: () => {},
      listen: () => setTimeout(() => window.EasyAI.onListen({ type: 'error', code: 'unavailable' }), 300),
      stopListening: () => {},
      hasApiKey: () => !!key, apiKeyHint: () => key ? key.slice(0, 7) + '…' : '', setApiKey: (k) => { key = k; },
      askClaude: (b, id) => setTimeout(() => window.EasyAI.onClaude(id, -1, '{"error":{"type":"no_key"}}'), 200),
      permissions: () => JSON.stringify({ notifications: true, exactAlarm: true, fullScreen: true, battery: false, mic: true }),
      fixPermission: () => {}, testRing: () => {}, upcoming: () => '[]', setScreen: () => {},
      setVoice: () => {}, systemDark: () => window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches, previewSound: () => {}, launchMode: () => '', finishTalk: () => {}, isLocked: () => false, lockInfo: () => '{"on":false}',
      voiceList: () => JSON.stringify({ engine: 'com.google.android.tts', current: 'en-gb-x-gbd-local', engines: [{ name: 'com.google.android.tts', label: 'Speech Services by Google' }, { name: 'com.samsung.SMT', label: 'Samsung text-to-speech engine' }],
        voices: [{ name: 'en-gb-x-gbd-local', label: 'British English · Voice A · Natural' }, { name: 'en-us-x-iol-local', label: 'American English · Voice A · Natural' }, { name: 'en-in-x-ena-local', label: 'Indian English · Voice A' }] })
    };
  }
})();
