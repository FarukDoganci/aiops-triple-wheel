/* =====================================================================
 * AI Ops – Triple Wheel Examination
 * Plain HTML/CSS/JavaScript. No dependencies, no storage, no network.
 * The complete exam state lives in memory and is exported manually.
 *
 * Sections
 *   1. Config
 *   2. Logic      – pure functions (no DOM), unit-tested with node --test
 *   3. View       – SVG construction and rendering of the wheel machine
 *   4. Animator   – requestAnimationFrame rotation with easing
 *   5. Sound      – synthesised mechanical clicks (Web Audio)
 *   6. App        – UI controller, dialogs, session files
 * ===================================================================== */
'use strict';

/* ---------------------------------------------------------------------
 * 1. Config
 * ------------------------------------------------------------------- */
const CONFIG = Object.freeze({
  schemaVersion: 1,
  appId: 'aiops-triple-wheel',
  defaultTopics: Object.freeze([
    'DevOps Local',
    'DevOps Cloud',
    'Azure ML',
    'Guardrails & Redaction',
    'Supply Chain Vulnerability',
  ]),
  defaults: Object.freeze({
    mode: 'guided',
    questionWeightFactor: 2,
    presentationBonus: 1.5,
    sound: true,
    numberOfDays: 2,
  }),
  limits: Object.freeze({
    questionWeightFactor: [1, 4],
    presentationBonus: [1, 3],
    numberOfDays: [1, 5],
    students: [2, 300],
    topics: [1, 20],
    nameLength: 120,
  }),
  maxFileBytes: 2 * 1024 * 1024,
});

/* ---------------------------------------------------------------------
 * 2. Logic – pure exam logic
 * ------------------------------------------------------------------- */
const Logic = (() => {
  const WHEELS = ['presenter', 'topic', 'questioner'];
  const FIELD = { presenter: 'presenterId', topic: 'topicId', questioner: 'questionerId' };
  const MODES = ['guided', 'free'];

  const mod = (a, n) => ((a % n) + n) % n;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  /** Uniform float in [0, 1) with 53 bits from the Web Crypto API. */
  function rng() {
    const c = globalThis.crypto;
    if (c && typeof c.getRandomValues === 'function') {
      const a = new Uint32Array(2);
      c.getRandomValues(a);
      return (a[0] * 2097152 + (a[1] >>> 11)) / 9007199254740992;
    }
    return Math.random();
  }

  /* ---------- names & parsing ---------- */

  function cleanName(s) {
    return String(s ?? '')
      .replace(/[\u0000-\u001F\u007F  -​ 　﻿]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function nameKey(s) {
    return cleanName(s).normalize('NFC').toLocaleLowerCase('de-CH');
  }

  /** Parse pasted text: one name per line; blank lines ignored, whitespace cleaned. */
  function parseNames(text) {
    const names = String(text ?? '')
      .split(/\r\n|\r|\n/)
      .map(cleanName)
      .filter(Boolean);
    const counts = new Map();
    for (const n of names) counts.set(nameKey(n), (counts.get(nameKey(n)) || 0) + 1);
    const duplicates = [];
    const seen = new Set();
    for (const n of names) {
      const k = nameKey(n);
      if (counts.get(k) > 1 && !seen.has(k)) {
        seen.add(k);
        duplicates.push(n);
      }
    }
    return { names, duplicates };
  }

  function uniqueNames(names) {
    const seen = new Set();
    return names.filter((n) => {
      const k = nameKey(n);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }

  /** Short wheel labels: "Anna K." – falls back to the full name when ambiguous. */
  function shortLabels(students) {
    const shorts = new Map();
    const counts = new Map();
    for (const s of students) {
      const parts = s.name.split(' ');
      const short = parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1].charAt(0)}.` : s.name;
      shorts.set(s.id, short);
      const k = nameKey(short);
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    for (const s of students) {
      if (counts.get(nameKey(shorts.get(s.id))) > 1) shorts.set(s.id, s.name);
    }
    return shorts;
  }

  /** Greedy word wrap for wheel labels with ellipsis. */
  function wrapLabel(text, maxChars, maxLines) {
    const cut = (w) => (w.length > maxChars ? w.slice(0, Math.max(1, maxChars - 1)) + '…' : w);
    const words = String(text).split(' ').filter(Boolean);
    const lines = [];
    let line = '';
    for (const w of words) {
      const candidate = line ? `${line} ${w}` : w;
      if (candidate.length <= maxChars) line = candidate;
      else {
        if (line) lines.push(line);
        line = w;
      }
    }
    if (line) lines.push(line);
    if (lines.length <= maxLines) return lines.map(cut);
    const kept = lines.slice(0, maxLines);
    const last = kept[maxLines - 1];
    kept[maxLines - 1] = last.length >= maxChars ? last.slice(0, maxChars - 1) + '…' : last + '…';
    return kept.map(cut);
  }

  /* ---------- state construction ---------- */

  function normalizeSettings(s = {}) {
    const L = CONFIG.limits;
    const D = CONFIG.defaults;
    const num = (v, def, [lo, hi]) => {
      const n = Number(v);
      return Number.isFinite(n) ? clamp(n, lo, hi) : def;
    };
    return {
      mode: MODES.includes(s.mode) ? s.mode : D.mode,
      questionWeightFactor: num(s.questionWeightFactor, D.questionWeightFactor, L.questionWeightFactor),
      presentationBonus: num(s.presentationBonus, D.presentationBonus, L.presentationBonus),
      sound: s.sound !== false,
      numberOfDays: Math.round(num(s.numberOfDays, D.numberOfDays, L.numberOfDays)),
    };
  }

  function emptyRound() {
    return {
      presenterId: null,
      topicId: null,
      questionerId: null,
      locks: { presenter: false, topic: false, questioner: false },
      respins: { presenter: 0, topic: 0, questioner: 0 },
    };
  }

  function createExam({ names, presentFlags, topics, settings, now = new Date().toISOString() }) {
    const clean = names.map(cleanName).filter(Boolean);
    const [minS, maxS] = CONFIG.limits.students;
    if (clean.length < minS) throw new Error(`Es werden mindestens ${minS} Studierende benötigt.`);
    if (clean.length > maxS) throw new Error(`Es werden höchstens ${maxS} Studierende unterstützt.`);
    if (parseNames(clean.join('\n')).duplicates.length) throw new Error('Die Liste enthält doppelte Namen.');
    if (clean.some((n) => n.length > CONFIG.limits.nameLength)) throw new Error('Ein Name ist zu lang.');
    const topicNames = topics.map(cleanName).filter(Boolean);
    if (!topicNames.length) throw new Error('Mindestens ein Thema ist erforderlich.');
    if (uniqueNames(topicNames).length !== topicNames.length) throw new Error('Themennamen müssen eindeutig sein.');
    const width = Math.max(2, String(clean.length).length);
    const students = clean.map((name, i) => ({ id: 's' + String(i + 1).padStart(width, '0'), name }));
    return {
      schemaVersion: CONFIG.schemaVersion,
      createdAt: now,
      settings: normalizeSettings({ ...CONFIG.defaults, ...(settings || {}) }),
      students,
      topics: topicNames.map((name, i) => ({ id: 't' + (i + 1), name })),
      currentDay: 1,
      dayStatus: 'active',
      attendance: { 1: students.filter((_, i) => !presentFlags || presentFlags[i] !== false).map((s) => s.id) },
      history: [],
      currentRound: null,
    };
  }

  /* ---------- derived statistics (never stored) ---------- */

  function derive(state) {
    const presentedRound = new Map();
    const q = new Map(state.students.map((s) => [s.id, { total: 0, byDay: {} }]));
    const topicCounts = new Map(state.topics.map((t) => [t.id, 0]));
    for (const r of state.history) {
      presentedRound.set(r.presenterId, r);
      if (r.questionerId && q.has(r.questionerId)) {
        const e = q.get(r.questionerId);
        e.total += 1;
        e.byDay[r.day] = (e.byDay[r.day] || 0) + 1;
      }
      topicCounts.set(r.topicId, (topicCounts.get(r.topicId) || 0) + 1);
    }
    const last = state.history[state.history.length - 1];
    return {
      presentedRound,
      q,
      topicCounts,
      present: new Set(state.attendance[state.currentDay] || []),
      lastTopicId: last ? last.topicId : null,
      short: shortLabels(state.students),
      studentById: new Map(state.students.map((s) => [s.id, s])),
      topicById: new Map(state.topics.map((t) => [t.id, t])),
    };
  }

  /* ---------- selection pools ---------- */

  /** Presenter: uniform among present students who have not presented yet. */
  function presenterOptions(state, d = derive(state)) {
    const cr = state.currentRound;
    // Free mode: a locked questioner can never become the presenter.
    const blocked = state.settings.mode === 'free' && cr && cr.locks.questioner && cr.questionerId ? cr.questionerId : null;
    return state.students
      .filter((s) => d.present.has(s.id) && !d.presentedRound.has(s.id) && s.id !== blocked)
      .map((s) => ({ id: s.id, label: s.name, short: d.short.get(s.id), weight: 1 }));
  }

  /** Questioner weight: 1 / factor^questions × (bonus if already presented). */
  function questionerWeight(state, d, studentId, presenterId) {
    if (!d.present.has(studentId) || studentId === presenterId) return 0;
    const { questionWeightFactor: f, presentationBonus: b } = state.settings;
    const count = d.q.get(studentId)?.total || 0;
    return (1 / f ** count) * (d.presentedRound.has(studentId) ? b : 1);
  }

  function questionerOptions(state, d = derive(state), presenterId = state.currentRound?.presenterId ?? null) {
    return state.students
      .map((s) => ({ id: s.id, label: s.name, short: d.short.get(s.id), weight: questionerWeight(state, d, s.id, presenterId) }))
      .filter((o) => o.weight > 0);
  }

  /**
   * Topic: uniform among the least-frequently drawn topics ("deck" principle:
   * every topic once per cycle). At a cycle boundary the topic of the previous
   * round is skipped, so the same topic never appears twice in a row.
   */
  function topicCandidates(state, d = derive(state)) {
    const counts = state.topics.map((t) => d.topicCounts.get(t.id) || 0);
    const min = Math.min(...counts);
    let cands = state.topics.filter((_, i) => counts[i] === min);
    if (cands.length > 1 && d.lastTopicId) cands = cands.filter((t) => t.id !== d.lastTopicId);
    return cands;
  }

  function topicOptions(state, d = derive(state)) {
    return topicCandidates(state, d).map((t) => ({ id: t.id, label: t.name, short: t.name, weight: 1 }));
  }

  function optionsFor(state, key, d = derive(state)) {
    if (key === 'presenter') return presenterOptions(state, d);
    if (key === 'topic') return topicOptions(state, d);
    return questionerOptions(state, d);
  }

  function questionerProbabilities(state, d = derive(state), presenterId = state.currentRound?.presenterId ?? null) {
    const opts = questionerOptions(state, d, presenterId);
    const total = opts.reduce((a, o) => a + o.weight, 0);
    return new Map(opts.map((o) => [o.id, total > 0 ? o.weight / total : 0]));
  }

  /* ---------- wheel geometry & drawing ---------- */

  /** Segments whose angular size equals the selection probability exactly. */
  function buildSegments(options) {
    const opts = options.filter((o) => o.weight > 0);
    const total = opts.reduce((a, o) => a + o.weight, 0);
    if (!(total > 0)) return [];
    let acc = 0;
    return opts.map((o, i) => {
      const p = o.weight / total;
      const start = acc * 360;
      acc += p;
      const end = i === opts.length - 1 ? 360 : acc * 360;
      return { ...o, p, start, end };
    });
  }

  /** Map a uniform u ∈ [0,1) to the segment that covers angle u·360. */
  function pickIndex(segments, u) {
    const a = clamp(u, 0, 0.999999999999) * 360;
    for (let i = 0; i < segments.length; i++) if (a >= segments[i].start && a < segments[i].end) return i;
    return segments.length - 1;
  }

  /** Landing angle well inside the winning segment (never on a border). */
  function landingAngle(seg, v) {
    return seg.start + (seg.end - seg.start) * (0.15 + 0.7 * clamp(v, 0, 1));
  }

  /** Clockwise target rotation so that the landing angle ends under the pointer. */
  function targetRotation(current, pointerAngle, landing, turns) {
    return current + 360 * turns + mod(pointerAngle - landing - current, 360);
  }

  /** Which segment lies under the pointer for a given rotation. */
  function indexAtPointer(segments, rotation, pointerAngle) {
    const local = mod(pointerAngle - rotation, 360);
    for (let i = 0; i < segments.length; i++) if (local >= segments[i].start && local < segments[i].end) return i;
    return segments.length ? segments.length - 1 : -1;
  }

  /* ---------- state machine ---------- */

  /** Exam phase, derived from the open round (never stored). */
  function phase(state, d = derive(state)) {
    if (state.dayStatus === 'ended') return 'dayEnded';
    const cr = state.currentRound || emptyRound();
    if (!cr.presenterId || !cr.topicId) {
      if (!cr.presenterId && presenterOptions(state, d).length === 0) return 'allPresented';
      return 'ready';
    }
    if (!cr.questionerId) return 'presenting';
    return 'discussion';
  }

  function canComplete(state, d = derive(state)) {
    const cr = state.currentRound;
    if (!cr || !cr.presenterId || !cr.topicId || state.dayStatus === 'ended') return false;
    return Boolean(cr.questionerId) || questionerOptions(state, d, cr.presenterId).length === 0;
  }

  function ensureRound(state) {
    if (!state.currentRound) state.currentRound = emptyRound();
    return state.currentRound;
  }

  /** Count a re-spin when a wheel that already has a value is spun again. */
  function noteRespin(state, key) {
    const cr = state.currentRound;
    if (cr && cr[FIELD[key]]) cr.respins[key] += 1;
  }

  /** Store a drawn value and keep the round consistent. */
  function setDraw(state, key, id) {
    const cr = ensureRound(state);
    cr[FIELD[key]] = id;
    if (key === 'presenter' && (state.settings.mode === 'guided' || cr.questionerId === id)) {
      cr.questionerId = null;
      cr.locks.questioner = false;
    }
  }

  function setLock(state, key, locked) {
    const cr = ensureRound(state);
    cr.locks[key] = Boolean(locked) && Boolean(cr[FIELD[key]]);
  }

  /** Clear values that became invalid (attendance change, mode switch …). */
  function revalidateRound(state) {
    const cr = state.currentRound;
    if (!cr) return [];
    const d = derive(state);
    const cleared = [];
    const clear = (key) => {
      if (cr[FIELD[key]]) cleared.push(key);
      cr[FIELD[key]] = null;
      cr.locks[key] = false;
    };
    if (cr.presenterId && (!d.present.has(cr.presenterId) || d.presentedRound.has(cr.presenterId))) {
      clear('presenter');
    }
    if (cr.topicId && !d.topicById.has(cr.topicId)) clear('topic');
    if (cr.questionerId) {
      const invalid = !d.present.has(cr.questionerId) || cr.questionerId === cr.presenterId || !cr.presenterId;
      const guidedOrder = state.settings.mode === 'guided' && !cr.topicId;
      if (invalid || guidedOrder) clear('questioner');
    }
    if (state.settings.mode === 'guided') cr.locks = { presenter: false, topic: false, questioner: false };
    return cleared;
  }

  function completeRound(state, now = new Date().toISOString()) {
    const d = derive(state);
    if (!canComplete(state, d)) throw new Error('Die Runde ist noch nicht vollständig.');
    const cr = state.currentRound;
    if (!d.present.has(cr.presenterId) || d.presentedRound.has(cr.presenterId)) throw new Error('Ungültige präsentierende Person.');
    if (cr.questionerId && (cr.questionerId === cr.presenterId || !d.present.has(cr.questionerId))) {
      throw new Error('Ungültige fragende Person.');
    }
    const round = {
      round: state.history.length + 1,
      day: state.currentDay,
      mode: state.settings.mode,
      presenterId: cr.presenterId,
      topicId: cr.topicId,
      questionerId: cr.questionerId || null,
      respins: { ...cr.respins },
      completedAt: now,
    };
    state.history.push(round);
    state.currentRound = null;
    return round;
  }

  function undoLastRound(state) {
    if (!state.history.length) throw new Error('Es gibt keine abgeschlossene Runde zum Rückgängigmachen.');
    state.currentRound = null;
    const r = state.history.pop();
    // Undoing the last round of an ended day re-opens that day.
    if (state.dayStatus === 'ended' && r.day === state.currentDay) state.dayStatus = 'active';
    return r;
  }

  function discardRound(state) {
    state.currentRound = null;
  }

  function setAttendance(state, studentId, present, day = state.currentDay) {
    const set = new Set(state.attendance[day] || []);
    if (present) set.add(studentId);
    else set.delete(studentId);
    state.attendance[day] = state.students.filter((s) => set.has(s.id)).map((s) => s.id);
    return day === state.currentDay ? revalidateRound(state) : [];
  }

  function endDay(state) {
    if (state.dayStatus === 'ended') return;
    if (state.currentRound && state.currentRound.presenterId) throw new Error('Bitte zuerst die offene Runde abschliessen oder verwerfen.');
    state.currentRound = null;
    state.dayStatus = 'ended';
  }

  function resumeDay(state) {
    state.dayStatus = 'active';
  }

  function startNextDay(state, presentIds) {
    if (state.dayStatus !== 'ended') throw new Error('Bitte zuerst den aktuellen Tag beenden.');
    const set = new Set(presentIds);
    state.currentDay += 1;
    state.settings.numberOfDays = Math.max(state.settings.numberOfDays, state.currentDay);
    state.attendance[state.currentDay] = state.students.filter((s) => set.has(s.id)).map((s) => s.id);
    state.dayStatus = 'active';
    state.currentRound = null;
  }

  function daySummary(state, day = state.currentDay) {
    const d = derive(state);
    const name = (id) => d.studentById.get(id)?.name ?? id;
    const rounds = state.history.filter((r) => r.day === day);
    return {
      day,
      rounds: rounds.length,
      presentedToday: rounds.map((r) => name(r.presenterId)),
      presentedTotal: d.presentedRound.size,
      total: state.students.length,
      presentToday: (state.attendance[day] || []).length,
      notPresented: state.students.filter((s) => !d.presentedRound.has(s.id)).map((s) => s.name),
      questionsToday: rounds.filter((r) => r.questionerId).length,
      noQuestionYet: state.students.filter((s) => d.q.get(s.id).total === 0).map((s) => s.name),
    };
  }

  /* ---------- export / import ---------- */

  function buildExport(state, now = new Date().toISOString()) {
    const d = derive(state);
    return {
      app: CONFIG.appId,
      schemaVersion: CONFIG.schemaVersion,
      exportedAt: now,
      createdAt: state.createdAt,
      settings: { ...state.settings },
      students: state.students.map((s) => ({ ...s })),
      topics: state.topics.map((t) => ({ ...t })),
      currentDay: state.currentDay,
      dayStatus: state.dayStatus,
      attendance: JSON.parse(JSON.stringify(state.attendance)),
      history: state.history.map((r) => ({ ...r, respins: { ...r.respins } })),
      currentRound: state.currentRound ? JSON.parse(JSON.stringify(state.currentRound)) : null,
      // Human-readable snapshot. Ignored on import – statistics are recomputed from the history.
      derived: {
        students: state.students.map((s) => {
          const r = d.presentedRound.get(s.id);
          return {
            id: s.id,
            name: s.name,
            presented: Boolean(r),
            presentationDay: r ? r.day : null,
            presentationRound: r ? r.round : null,
            topic: r ? d.topicById.get(r.topicId)?.name ?? null : null,
            questionsByDay: { ...d.q.get(s.id).byDay },
            questionsTotal: d.q.get(s.id).total,
          };
        }),
        topicCounts: Object.fromEntries(state.topics.map((t) => [t.name, d.topicCounts.get(t.id) || 0])),
      },
    };
  }

  function validateSession(raw) {
    const errors = [];
    const fail = (m) => errors.push(m);
    const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
    const isStr = (v) => typeof v === 'string' && v.trim().length > 0;
    const isInt = (v) => Number.isInteger(v);

    if (!isObj(raw)) return { ok: false, errors: ['Die Datei enthält kein Session-Objekt.'] };
    if (raw.schemaVersion !== CONFIG.schemaVersion) {
      return { ok: false, errors: [`Nicht unterstützte Schema-Version: ${String(raw.schemaVersion)}.`] };
    }

    // settings
    const s = raw.settings;
    if (!isObj(s)) fail('Einstellungen fehlen.');
    else {
      const L = CONFIG.limits;
      if (!MODES.includes(s.mode)) fail('settings.mode ist ungültig.');
      for (const k of ['questionWeightFactor', 'presentationBonus']) {
        if (typeof s[k] !== 'number' || !(s[k] >= L[k][0] && s[k] <= L[k][1])) fail(`settings.${k} liegt ausserhalb des gültigen Bereichs.`);
      }
      if (typeof s.sound !== 'boolean') fail('settings.sound muss true oder false sein.');
      if (!isInt(s.numberOfDays) || s.numberOfDays < L.numberOfDays[0] || s.numberOfDays > L.numberOfDays[1]) {
        fail('settings.numberOfDays liegt ausserhalb des gültigen Bereichs.');
      }
    }

    // students & topics
    const sIds = new Set();
    const tIds = new Set();
    const checkList = (list, label, [lo, hi], ids) => {
      if (!Array.isArray(list) || list.length < lo || list.length > hi) {
        fail(`${label}: zwischen ${lo} und ${hi} Einträge erwartet.`);
        return;
      }
      const keys = new Set();
      list.forEach((x, i) => {
        if (!isObj(x) || !isStr(x.id) || !isStr(x.name) || x.name.length > CONFIG.limits.nameLength) {
          fail(`${label}[${i}] ist ungültig.`);
          return;
        }
        if (ids.has(x.id)) fail(`${label}: doppelte ID «${x.id}».`);
        ids.add(x.id);
        const k = nameKey(x.name);
        if (keys.has(k)) fail(`${label}: doppelter Name «${x.name}».`);
        keys.add(k);
      });
    };
    checkList(raw.students, 'students', CONFIG.limits.students, sIds);
    checkList(raw.topics, 'topics', CONFIG.limits.topics, tIds);
    if (errors.length) return { ok: false, errors };

    // days & attendance
    if (!isInt(raw.currentDay) || raw.currentDay < 1 || raw.currentDay > s.numberOfDays) fail('currentDay ist ungültig.');
    if (!['active', 'ended'].includes(raw.dayStatus)) fail('dayStatus ist ungültig.');
    if (!isObj(raw.attendance)) fail('attendance fehlt.');
    if (errors.length) return { ok: false, errors };
    const attendance = {};
    for (const key of Object.keys(raw.attendance)) {
      const day = Number(key);
      if (!isInt(day) || day < 1 || day > raw.currentDay) fail(`attendance: unerwarteter Tag «${key}».`);
    }
    for (let day = 1; day <= raw.currentDay; day++) {
      const list = raw.attendance[day];
      if (!Array.isArray(list)) {
        fail(`attendance für Tag ${day} fehlt.`);
        continue;
      }
      const seen = new Set();
      for (const id of list) {
        if (!sIds.has(id)) fail(`attendance Tag ${day}: unbekannte Person «${String(id)}».`);
        if (seen.has(id)) fail(`attendance Tag ${day}: doppelter Eintrag «${id}».`);
        seen.add(id);
      }
      attendance[day] = raw.students.filter((x) => seen.has(x.id)).map((x) => x.id);
    }

    // history
    const presenters = new Set();
    const history = [];
    if (!Array.isArray(raw.history)) fail('history fehlt.');
    else {
      let lastDay = 1;
      raw.history.forEach((r, i) => {
        const at = `history[${i}]`;
        if (!isObj(r)) return fail(`${at} ist ungültig.`);
        if (r.round !== i + 1) fail(`${at}: Rundennummer sollte ${i + 1} sein.`);
        if (!isInt(r.day) || r.day < lastDay || r.day > raw.currentDay) fail(`${at}: ungültiger Tag.`);
        else lastDay = r.day;
        if (!sIds.has(r.presenterId)) fail(`${at}: unbekannte präsentierende Person.`);
        else if (presenters.has(r.presenterId)) fail(`${at}: Person hat doppelt präsentiert.`);
        presenters.add(r.presenterId);
        if (!tIds.has(r.topicId)) fail(`${at}: unbekanntes Thema.`);
        if (r.questionerId !== null && (!sIds.has(r.questionerId) || r.questionerId === r.presenterId)) {
          fail(`${at}: ungültige fragende Person.`);
        }
        if (!MODES.includes(r.mode)) fail(`${at}: ungültiger Modus.`);
        if (typeof r.completedAt !== 'string') fail(`${at}: completedAt fehlt.`);
        const rs = isObj(r.respins) ? r.respins : {};
        const respins = {};
        for (const w of WHEELS) {
          const v = rs[w] ?? 0;
          if (!isInt(v) || v < 0) fail(`${at}: ungültige Anzahl erneuter Drehungen.`);
          respins[w] = v;
        }
        history.push({
          round: r.round,
          day: r.day,
          mode: r.mode,
          presenterId: r.presenterId,
          topicId: r.topicId,
          questionerId: r.questionerId,
          respins,
          completedAt: r.completedAt,
        });
      });
    }

    // open round
    let currentRound = null;
    if (raw.currentRound !== null && raw.currentRound !== undefined) {
      const c = raw.currentRound;
      if (!isObj(c)) fail('currentRound ist ungültig.');
      else {
        currentRound = emptyRound();
        const refOk = (v, ids) => v === null || v === undefined || ids.has(v);
        if (!refOk(c.presenterId, sIds) || presenters.has(c.presenterId)) fail('currentRound: ungültige präsentierende Person.');
        if (!refOk(c.topicId, tIds)) fail('currentRound: ungültiges Thema.');
        if (!refOk(c.questionerId, sIds)) fail('currentRound: ungültige fragende Person.');
        if (c.questionerId && (c.questionerId === c.presenterId || !c.presenterId)) {
          fail('currentRound: fragende Person benötigt eine andere präsentierende Person.');
        }
        if (raw.dayStatus === 'ended' && c.presenterId) fail('currentRound: offene Runde an einem beendeten Tag.');
        for (const w of WHEELS) {
          currentRound[FIELD[w]] = c[FIELD[w]] ?? null;
          currentRound.locks[w] = Boolean(c.locks?.[w]) && Boolean(currentRound[FIELD[w]]);
          const v = c.respins?.[w] ?? 0;
          if (!isInt(v) || v < 0) fail('currentRound: ungültige Anzahl erneuter Drehungen.');
          currentRound.respins[w] = v;
        }
      }
    }

    if (errors.length) return { ok: false, errors };
    const state = {
      schemaVersion: CONFIG.schemaVersion,
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
      settings: normalizeSettings(s),
      students: raw.students.map((x) => ({ id: x.id, name: cleanName(x.name) })),
      topics: raw.topics.map((x) => ({ id: x.id, name: cleanName(x.name) })),
      currentDay: raw.currentDay,
      dayStatus: raw.dayStatus,
      attendance,
      history,
      currentRound,
    };
    revalidateRound(state);
    return { ok: true, state };
  }

  function csvCell(v) {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // prevent formula injection in spreadsheet apps
    if (/[";\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  /** Excel-compatible CSV (UTF-8 BOM, semicolon separator for CH/DE locales, German headers). */
  function buildCsv(state) {
    const d = derive(state);
    const days = Array.from({ length: Math.max(state.settings.numberOfDays, state.currentDay) }, (_, i) => i + 1);
    const header = [
      'Name',
      ...days.map((n) => `Anwesend Tag ${n}`),
      'Präsentiert',
      'Präsentationstag',
      'Präsentationsrunde',
      'Thema',
      ...days.map((n) => `Fragen Tag ${n}`),
      'Fragen total',
    ];
    const rows = state.students.map((s) => {
      const r = d.presentedRound.get(s.id);
      const q = d.q.get(s.id);
      return [
        s.name,
        ...days.map((n) => (state.attendance[n] ? (state.attendance[n].includes(s.id) ? 'ja' : 'nein') : '')),
        r ? 'ja' : 'nein',
        r ? r.day : '',
        r ? r.round : '',
        r ? d.topicById.get(r.topicId)?.name ?? '' : '',
        ...days.map((n) => q.byDay[n] || 0),
        q.total,
      ];
    });
    return '﻿' + [header, ...rows].map((row) => row.map(csvCell).join(';')).join('\r\n') + '\r\n';
  }

  return {
    WHEELS,
    FIELD,
    rng,
    mod,
    clamp,
    cleanName,
    nameKey,
    parseNames,
    uniqueNames,
    shortLabels,
    wrapLabel,
    normalizeSettings,
    emptyRound,
    createExam,
    derive,
    presenterOptions,
    questionerWeight,
    questionerOptions,
    topicCandidates,
    topicOptions,
    optionsFor,
    questionerProbabilities,
    buildSegments,
    pickIndex,
    landingAngle,
    targetRotation,
    indexAtPointer,
    phase,
    canComplete,
    noteRespin,
    setDraw,
    setLock,
    revalidateRound,
    completeRound,
    undoLastRound,
    discardRound,
    setAttendance,
    endDay,
    resumeDay,
    startNextDay,
    daySummary,
    buildExport,
    validateSession,
    buildCsv,
  };
})();

/* ---------------------------------------------------------------------
 * 3. View – the SVG wheel machine
 * ------------------------------------------------------------------- */
const WHEEL_DEF = Object.freeze({
  presenter: {
    title: 'Präsentation',
    angle: -90, // top; pointer points outward from the machine centre
    colors: ['#2F4B63', '#46667F', '#6283A0'],
    text: ['#F4F2ED', '#F4F2ED', '#F4F2ED'],
    ink: '#2F4B63',
    readInward: false,
  },
  topic: {
    title: 'Thema',
    angle: 30, // bottom right
    colors: ['#A5711C', '#C08C33', '#D8AD5C'],
    text: ['#17150F', '#17150F', '#17150F'],
    ink: '#94640F',
    readInward: false,
  },
  questioner: {
    title: 'Frage',
    angle: 150, // bottom left
    colors: ['#31574D', '#467264', '#64917F'],
    text: ['#F4F2ED', '#F4F2ED', '#F4F2ED'],
    ink: '#31574D',
    readInward: true, // labels read towards the centre so they are upright at the pointer
  },
});

const View = (() => {
  const NS = 'http://www.w3.org/2000/svg';
  const G = {
    cx: 520,
    cy: 590,
    d: 300, // machine centre → wheel axle
    r: 235, // wheel radius (outer tyre edge)
    tyre: 22,
    hubR: 80,
    hubBtnR: 62,
    lblIn: 88,
    lblOut: 204,
    centerR: 96,
    armR: 70,
  };
  const wheels = {};
  let center = null;

  const f2 = (n) => Math.round(n * 100) / 100;
  const pt = (cx, cy, r, deg) => {
    const a = (deg * Math.PI) / 180;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  };
  const P = ([x, y]) => `${f2(x)} ${f2(y)}`;

  function el(tag, attrs = {}, parent = null) {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) n.setAttribute(k, String(v));
    if (parent) parent.appendChild(n);
    return n;
  }

  function init(svg, handlers) {
    svg.textContent = '';
    const layerWheels = el('g', { class: 'layer-wheels' }, svg);
    for (const key of Logic.WHEELS) buildWheel(layerWheels, key);
    buildFrame(svg);
    const layerHubs = el('g', { class: 'layer-hubs' }, svg);
    for (const key of Logic.WHEELS) buildHub(layerHubs, key, handlers.hub);
    buildCenter(svg, handlers.center);
  }

  function buildWheel(parent, key) {
    const def = WHEEL_DEF[key];
    const [cx, cy] = pt(G.cx, G.cy, G.d, def.angle);
    const g = el('g', { class: `wheel wheel-${key}` }, parent);
    const rotor = el('g', { class: 'rotor' }, g);
    const segG = el('g', { class: 'segs' }, rotor);
    const lblG = el('g', { class: 'labels' }, rotor);
    const empty = el('g', { class: 'empty-note', visibility: 'hidden' }, g);
    el('circle', { cx, cy, r: G.r - G.tyre + 1, class: 'empty-disc' }, empty);
    const emptyText = el('text', { x: cx, y: cy - 140, class: 'empty-text' }, empty);
    emptyText.textContent = 'KEINE OPTIONEN';
    // tyre with fine grooves
    el('circle', { cx, cy, r: G.r - G.tyre / 2, class: 'tyre', 'stroke-width': G.tyre }, g);
    for (const off of [5, 10.5, 16]) el('circle', { cx, cy, r: G.r - off, class: 'tyre-groove' }, g);
    // hub disc with ticks (the grey rim of the reference wheel)
    el('circle', { cx, cy, r: G.hubR, class: 'hub-disc' }, g);
    for (let i = 0; i < 12; i++) {
      const [x1, y1] = pt(cx, cy, G.hubR - 13, i * 30 + 15);
      const [x2, y2] = pt(cx, cy, G.hubR - 4, i * 30 + 15);
      el('line', { x1: f2(x1), y1: f2(y1), x2: f2(x2), y2: f2(y2), class: 'hub-tick' }, g);
    }
    // static pointer, outside the tyre, pointing at the wheel centre
    const tip = pt(cx, cy, G.r - 12, def.angle);
    const b1 = pt(cx, cy, G.r + 30, def.angle - 4.4);
    const b2 = pt(cx, cy, G.r + 30, def.angle + 4.4);
    el('polygon', { points: `${P(tip)} ${P(b1)} ${P(b2)}`, class: 'pointer' }, g);
    wheels[key] = { g, rotor, segG, lblG, empty, cx, cy, segs: [], sig: null, hub: null };
  }

  function buildFrame(svg) {
    const { cx, cy, d, armR } = G;
    const K = 72; // control radius of the concave flanks
    const angles = Logic.WHEELS.map((k) => WHEEL_DEF[k].angle).sort((a, b) => a - b); // -90, 30, 150
    let path = '';
    angles.forEach((a, i) => {
      const [hx, hy] = pt(cx, cy, d, a);
      const pm = pt(hx, hy, armR, a - 90);
      const po = pt(hx, hy, armR, a);
      const pp = pt(hx, hy, armR, a + 90);
      path += i === 0 ? `M${P(pm)} ` : `${P(pm)} `;
      path += `A${armR} ${armR} 0 0 1 ${P(po)} A${armR} ${armR} 0 0 1 ${P(pp)} `;
      path += `Q${P(pt(cx, cy, K, a + 60))} `;
    });
    const [hx0, hy0] = pt(cx, cy, d, angles[0]);
    path += `${P(pt(hx0, hy0, armR, angles[0] - 90))} Z`;
    const g = el('g', { class: 'frame-group' }, svg);
    el('path', { d: path, class: 'frame' }, g);
    // stamped ridge along each arm (cf. the bead in the reference bracket)
    for (const a of angles) {
      for (const [cls, off] of [
        ['frame-ridge-lo', 2.2],
        ['frame-ridge-hi', -2.2],
      ]) {
        const s = pt(cx, cy, G.centerR + 24, a);
        const e = pt(cx, cy, d - G.hubBtnR - 14, a);
        const [ox, oy] = pt(0, 0, off, a + 90);
        el('line', { x1: f2(s[0] + ox), y1: f2(s[1] + oy), x2: f2(e[0] + ox), y2: f2(e[1] + oy), class: cls }, g);
      }
    }
  }

  function buildHub(parent, key, onActivate) {
    const def = WHEEL_DEF[key];
    const w = wheels[key];
    const { cx, cy } = w;
    const g = el('g', { class: `hub hub-${key}`, role: 'button', tabindex: 0, 'aria-label': `Rad «${def.title}» drehen` }, parent);
    el('circle', { cx, cy, r: G.hubBtnR, class: 'hub-face' }, g);
    el('circle', { cx, cy, r: G.hubBtnR - 6, class: 'hub-ring', stroke: def.ink }, g);
    const hex = Array.from({ length: 6 }, (_, i) => P(pt(cx, cy, 45, i * 60 + 30))).join(' ');
    el('polygon', { points: hex, class: 'hub-hex' }, g);
    const name = el('text', { x: cx, y: cy - 17, class: 'hub-name', fill: def.ink }, g);
    name.textContent = def.title.toUpperCase();
    const l1 = el('text', { x: cx, y: cy + 4, class: 'hub-cta' }, g);
    const l2 = el('text', { x: cx, y: cy + 21, class: 'hub-cta' }, g);
    l1.textContent = 'DIESES RAD';
    l2.textContent = 'DREHEN';
    activate(g, () => onActivate(key));
    w.hub = { g, l1, l2 };
  }

  function buildCenter(svg, onActivate) {
    const { cx, cy, centerR } = G;
    const g = el('g', { class: 'center', role: 'button', tabindex: 0, 'aria-label': 'Zentrale Steuerung' }, svg);
    el('circle', { cx, cy, r: centerR + 15, class: 'bearing-outer' }, g);
    el('circle', { cx, cy, r: centerR + 7, class: 'bearing-inner' }, g);
    const face = el('circle', { cx, cy, r: centerR, class: 'center-face' }, g);
    el('circle', { cx, cy, r: centerR - 7, class: 'center-ring' }, g);
    const sub = el('text', { x: cx, y: cy - 44, class: 'center-sub' }, g);
    const lines = [0, 1, 2].map(() => el('text', { x: cx, y: cy, class: 'center-text' }, g));
    activate(g, onActivate);
    center = { g, face, sub, lines };
  }

  function activate(g, fn) {
    g.addEventListener('click', () => {
      if (g.getAttribute('aria-disabled') !== 'true') fn();
    });
    g.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        if (g.getAttribute('aria-disabled') !== 'true') fn();
      }
    });
  }

  function labelFont(key, n) {
    if (key === 'topic') return 15;
    if (n <= 12) return 16;
    if (n <= 20) return 15;
    if (n <= 30) return 14;
    return 13;
  }

  function tones(n) {
    const t = Array.from({ length: n }, (_, i) => i % 3);
    if (n > 1 && n % 3 === 1) t[n - 1] = 1; // first and last segment must differ
    return t;
  }

  /** Rebuild segments if the options changed. Returns the rendered segments. */
  function setWheel(key, options) {
    const w = wheels[key];
    const sig = options.map((o) => `${o.id}:${o.weight.toPrecision(12)}`).join('|');
    if (sig === w.sig) return w.segs;
    w.sig = sig;
    w.segs = Logic.buildSegments(options);
    drawSegments(key);
    return w.segs;
  }

  function drawSegments(key) {
    const w = wheels[key];
    const def = WHEEL_DEF[key];
    const { cx, cy, segs } = w;
    const n = segs.length;
    const R = G.r - G.tyre + 1;
    w.segG.textContent = '';
    w.lblG.textContent = '';
    w.empty.setAttribute('visibility', n ? 'hidden' : 'visible');
    if (!n) return;
    const tone = tones(n);
    const fs = labelFont(key, n);
    const maxChars = Math.max(4, Math.floor((G.lblOut - G.lblIn) / (fs * 0.56)));
    const maxLines = key === 'topic' ? 3 : n <= 12 ? 2 : 1;
    const useShort = key !== 'topic' && n > 14;
    const lh = fs * 1.12;
    segs.forEach((s, i) => {
      let node;
      if (n === 1) node = el('circle', { cx, cy, r: R });
      else {
        const a = pt(cx, cy, R, s.start);
        const b = pt(cx, cy, R, s.end);
        const large = s.end - s.start > 180 ? 1 : 0;
        node = el('path', { d: `M${cx} ${cy} L${P(a)} A${R} ${R} 0 ${large} 1 ${P(b)} Z` });
      }
      node.setAttribute('class', 'seg');
      node.setAttribute('fill', def.colors[tone[i]]);
      node.setAttribute('data-id', s.id);
      w.segG.appendChild(node);

      // label – only if the segment is wide enough to be legible
      const arc = (2 * Math.PI * 125 * (s.end - s.start)) / 360;
      const lines = Math.min(maxLines, Math.floor(arc / (fs * 1.18)));
      if (lines < 1) return;
      const wrapped = Logic.wrapLabel(useShort ? s.short || s.label : s.label, maxChars, lines);
      const m = (s.start + s.end) / 2;
      const x = cx + G.lblOut;
      const transform = def.readInward
        ? `rotate(${f2(m)} ${cx} ${cy}) rotate(180 ${f2(x)} ${cy})`
        : `rotate(${f2(m)} ${cx} ${cy})`;
      const t = el(
        'text',
        {
          class: 'seg-label',
          'font-size': fs,
          fill: def.text[tone[i]],
          transform,
          x: f2(x),
          y: cy,
          'text-anchor': def.readInward ? 'start' : 'end',
          'data-id': s.id,
        },
        w.lblG,
      );
      wrapped.forEach((line, li) => {
        const ts = el('tspan', { x: f2(x), dy: f2(li === 0 ? (-(wrapped.length - 1) / 2) * lh : lh) }, t);
        ts.textContent = line;
      });
    });
  }

  function setRotation(key, deg) {
    const w = wheels[key];
    w.rotor.setAttribute('transform', `rotate(${deg.toFixed(4)} ${w.cx} ${w.cy})`);
  }

  function setHighlight(key, id) {
    const w = wheels[key];
    for (const node of w.g.querySelectorAll('[data-id]')) {
      node.classList.toggle('is-dim', Boolean(id) && node.getAttribute('data-id') !== id);
    }
  }

  function setInactive(key, inactive) {
    wheels[key].g.classList.toggle('is-inactive', Boolean(inactive));
  }

  const HUB_LABELS = { spin: ['DIESES RAD', 'DREHEN'], respin: ['NOCHMALS', 'DREHEN'], locked: ['GESPERRT', ''] };

  /** mode: 'spin' (no value yet) · 'respin' (value can be drawn again) · 'locked' */
  function setHub(key, { enabled, mode = 'spin' }) {
    const h = wheels[key].hub;
    h.g.setAttribute('aria-disabled', enabled ? 'false' : 'true');
    h.g.setAttribute('tabindex', enabled ? '0' : '-1');
    h.g.classList.toggle('is-locked', mode === 'locked');
    [h.l1.textContent, h.l2.textContent] = HUB_LABELS[mode] || HUB_LABELS.spin;
  }

  function setCenter({ lines, sub, enabled, accent }) {
    const { cy } = G;
    const lh = 21;
    const y0 = cy - ((lines.length - 1) * lh) / 2 + 7;
    center.lines.forEach((t, i) => {
      t.textContent = lines[i] || '';
      t.setAttribute('y', f2(y0 + i * lh));
    });
    center.sub.textContent = sub || '';
    center.g.setAttribute('aria-disabled', enabled ? 'false' : 'true');
    center.g.setAttribute('aria-label', lines.join(' ').trim() || 'Zentrale Steuerung');
    center.g.classList.toggle('is-accent', Boolean(accent));
  }

  const segments = (key) => wheels[key].segs;

  return { init, setWheel, setRotation, setHighlight, setInactive, setHub, setCenter, segments, G };
})();

/* ---------------------------------------------------------------------
 * 4. Animator
 * ------------------------------------------------------------------- */
const Animator = (() => {
  function cubicBezier(x1, y1, x2, y2) {
    const cx = 3 * x1;
    const bx = 3 * (x2 - x1) - cx;
    const ax = 1 - cx - bx;
    const cy = 3 * y1;
    const by = 3 * (y2 - y1) - cy;
    const ay = 1 - cy - by;
    const sx = (t) => ((ax * t + bx) * t + cx) * t;
    const sy = (t) => ((ay * t + by) * t + cy) * t;
    const dsx = (t) => (3 * ax * t + 2 * bx) * t + cx;
    return (x) => {
      if (x <= 0) return 0;
      if (x >= 1) return 1;
      let t = x;
      for (let i = 0; i < 8; i++) {
        const e = sx(t) - x;
        const dx = dsx(t);
        if (Math.abs(e) < 1e-7 || Math.abs(dx) < 1e-7) break;
        t -= e / dx;
      }
      if (!(t >= 0 && t <= 1) || Math.abs(sx(t) - x) > 1e-5) {
        let lo = 0;
        let hi = 1;
        t = x;
        for (let i = 0; i < 50; i++) {
          const v = sx(t);
          if (Math.abs(v - x) < 1e-7) break;
          if (v < x) lo = t;
          else hi = t;
          t = (lo + hi) / 2;
        }
      }
      return sy(t);
    };
  }

  // short, gentle acceleration – long, natural deceleration
  const ease = cubicBezier(0.3, 0.0, 0.08, 1);

  function run({ from, to, duration, onFrame }) {
    return new Promise((resolve) => {
      const t0 = performance.now();
      const step = (now) => {
        const x = Math.min(1, (now - t0) / duration);
        onFrame(from + (to - from) * ease(x));
        if (x < 1) requestAnimationFrame(step);
        else resolve();
      };
      requestAnimationFrame(step);
    });
  }

  return { run, cubicBezier };
})();

/* ---------------------------------------------------------------------
 * 5. Sound – synthesised clicks, no audio files
 * ------------------------------------------------------------------- */
const Sound = (() => {
  let ctx = null;
  let noise = null;
  let enabled = true;
  let last = 0;

  function ensure() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      const len = Math.floor(ctx.sampleRate * 0.006);
      noise = ctx.createBuffer(1, len, ctx.sampleRate);
      const ch = noise.getChannelData(0);
      for (let i = 0; i < len; i++) ch[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3;
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  function tick() {
    if (!enabled) return;
    const now = performance.now();
    if (now - last < 38) return;
    last = now;
    const c = ensure();
    if (!c) return;
    const src = c.createBufferSource();
    src.buffer = noise;
    const filter = c.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 2300 + Math.random() * 400;
    filter.Q.value = 1.4;
    const gain = c.createGain();
    gain.gain.value = 0.32;
    src.connect(filter).connect(gain).connect(c.destination);
    src.start();
  }

  function thunk() {
    if (!enabled) return;
    const c = ensure();
    if (!c) return;
    const t = c.currentTime;
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(190, t);
    osc.frequency.exponentialRampToValueAtTime(90, t + 0.12);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.22, t + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
    osc.connect(gain).connect(c.destination);
    osc.start(t);
    osc.stop(t + 0.18);
  }

  return {
    tick,
    thunk,
    unlock: () => enabled && ensure(),
    setEnabled: (v) => {
      enabled = Boolean(v);
    },
  };
})();

/* ---------------------------------------------------------------------
 * 6. App – UI controller
 * ------------------------------------------------------------------- */
const App = (() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const SPIN = {
    presenter: { duration: 5600, turns: 6 },
    topic: { duration: 4600, turns: 5 },
    questioner: { duration: 5200, turns: 6 },
  };
  const DEMO_NAMES = [
    'Anna Keller', 'Luca Meier', 'Sofia Brunner', 'Noah Huber', 'Mia Schmid', 'Elias Frei', 'Lea Baumann',
    'Leon Gerber', 'Emma Steiner', 'Nico Zimmermann', 'Lara Fischer', 'Jan Widmer', 'Nina Moser', 'David Weber',
    'Sara Graf', 'Tim Roth', 'Julia Wyss', 'Marco Bühler', 'Laura Kunz', 'Simon Suter', 'Alina Hofer',
    'Fabian Kaufmann', 'Chiara Lehmann', 'Matteo Bachmann', 'Elena Marti', 'Samuel Arnold', 'Selina Egli',
    'Robin Vogel', 'Jana Schneider', 'Yannick Käser', 'Melanie Ammann', 'Patrick Iseli',
  ];

  let state = null;
  const ui = {
    spinning: new Set(),
    sequence: false,
    dirty: false,
    unsavedRounds: 0,
    rot: { presenter: 0, topic: 0, questioner: 0 },
    highlight: {},
    shown: {},
    overviewOpen: false,
    overviewTab: 'students',
    onlyNoQuestion: false,
    setupAbsent: new Set(),
    toastTimer: null,
  };

  const busy = () => ui.spinning.size > 0 || ui.sequence;
  const reducedMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- tiny DOM helper ---------- */
  function h(tag, attrs = {}, ...children) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
      else if (v === true) n.setAttribute(k, '');
      else n.setAttribute(k, String(v));
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      n.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return n;
  }

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('is-visible');
    clearTimeout(ui.toastTimer);
    ui.toastTimer = setTimeout(() => t.classList.remove('is-visible'), 3400);
  }

  function markDirty() {
    ui.dirty = true;
  }

  /* ---------- generic dialog ---------- */
  function openDialog({ title, body, actions, wide = false }) {
    return new Promise((resolve) => {
      const dlg = $('#dlg');
      if (dlg.open) dlg.close();
      $('#dlg-title').textContent = title;
      $('#dlg-body').replaceChildren(...[].concat(body).filter(Boolean));
      const bar = $('#dlg-actions');
      bar.replaceChildren();
      dlg.classList.toggle('is-wide', wide);
      let result = 'cancel';
      let primaryBtn = null;
      for (const a of actions) {
        const b = h('button', { type: 'button', class: `btn${a.primary ? ' primary' : ''}${a.danger ? ' danger' : ''}` }, a.label);
        if (a.disabled) b.disabled = true;
        b.addEventListener('click', async () => {
          if (a.onClick) {
            const r = await a.onClick(b);
            if (r === false) return;
          }
          if (a.keepOpen) return;
          result = a.value;
          dlg.close();
        });
        if (a.primary) primaryBtn = b;
        bar.append(b);
      }
      dlg.addEventListener('close', () => resolve(result), { once: true });
      dlg.showModal();
      (primaryBtn || bar.lastElementChild)?.focus();
    });
  }

  async function confirmBox(title, message, okLabel = 'OK', { danger = false, extra = null } = {}) {
    const actions = [{ label: 'Abbrechen', value: 'cancel' }];
    if (extra) actions.push({ ...extra, keepOpen: true });
    actions.push({ label: okLabel, value: 'ok', primary: !danger, danger });
    const body = [].concat(message).map((m) => (m instanceof Node ? m : h('p', {}, m)));
    return (await openDialog({ title, body, actions })) === 'ok';
  }

  function alertBox(title, message) {
    const body = [].concat(message).map((m) => (m instanceof Node ? m : h('p', {}, m)));
    return openDialog({ title, body, actions: [{ label: 'OK', value: 'ok', primary: true }] });
  }

  /* ---------- checklist (setup + attendance dialog) ---------- */
  function checklist(items, onChange) {
    return h(
      'ul',
      { class: 'checklist' },
      items.map((it) =>
        h(
          'li',
          { class: it.flag ? 'is-flagged' : '' },
          h(
            'label',
            {},
            h('input', {
              type: 'checkbox',
              checked: it.checked,
              'data-key': it.key,
              onchange: (e) => onChange(it.key, e.target.checked),
            }),
            h('span', { class: 'name' }, it.label),
            it.tag ? h('span', { class: 'tag' }, it.tag) : null,
          ),
        ),
      ),
    );
  }

  /* =================================================================
   * Setup screen
   * =============================================================== */
  function setupInit() {
    const days = $('#days-input');
    for (let i = CONFIG.limits.numberOfDays[0]; i <= CONFIG.limits.numberOfDays[1]; i++) {
      days.append(h('option', { value: i, selected: i === CONFIG.defaults.numberOfDays }, String(i)));
    }
    $('#topics-input').value = CONFIG.defaultTopics.join('\n');
    $('#names-input').addEventListener('input', setupRefresh);
    $('#topics-input').addEventListener('input', setupRefresh);
    $('#btn-demo').addEventListener('click', () => {
      $('#names-input').value = DEMO_NAMES.join('\n');
      setupRefresh();
    });
    $('#btn-dedupe').addEventListener('click', () => {
      $('#names-input').value = Logic.uniqueNames(Logic.parseNames($('#names-input').value).names).join('\n');
      setupRefresh();
    });
    $('#att-all').addEventListener('click', () => {
      ui.setupAbsent.clear();
      setupRefresh();
    });
    $('#att-none').addEventListener('click', () => {
      for (const n of Logic.parseNames($('#names-input').value).names) ui.setupAbsent.add(Logic.nameKey(n));
      setupRefresh();
    });
    $('#btn-start').addEventListener('click', startExam);
    $('#btn-load-setup').addEventListener('click', () => $('#file-input').click());
    setupRefresh();
  }

  function setupTopics() {
    return $('#topics-input').value.split(/\r\n|\r|\n/).map(Logic.cleanName).filter(Boolean);
  }

  function setupRefresh() {
    const { names, duplicates } = Logic.parseNames($('#names-input').value);
    const n = names.length;
    $('#names-count').textContent = `${n} ${n === 1 ? 'Person' : 'Personen'} erkannt`;
    const dupBox = $('#dup-box');
    dupBox.hidden = duplicates.length === 0;
    $('#dup-text').textContent = duplicates.length
      ? `Doppelte Namen: ${duplicates.join(', ')}. Bitte entfernen – oder eine Initiale ergänzen, falls zwei verschiedene Personen gleich heissen.`
      : '';

    const dupKeys = new Set(duplicates.map(Logic.nameKey));
    const seen = new Set();
    const items = [];
    for (const name of names) {
      const key = Logic.nameKey(name);
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ key, label: name, checked: !ui.setupAbsent.has(key), flag: dupKeys.has(key), tag: dupKeys.has(key) ? 'doppelt' : null });
    }
    const list = checklist(items, (key, checked) => {
      if (checked) ui.setupAbsent.delete(key);
      else ui.setupAbsent.add(key);
      setupCounts(items);
    });
    list.id = 'att-list';
    $('#att-list').replaceWith(list);
    setupCounts(items);

    const topics = setupTopics();
    const topicDup = Logic.uniqueNames(topics).length !== topics.length;
    $('#topics-msg').textContent = topicDup
      ? 'Themennamen müssen eindeutig sein.'
      : `${topics.length} ${topics.length === 1 ? 'Thema' : 'Themen'} – ausgeglichen in Zyklen gezogen.`;
    $('#topics-msg').classList.toggle('is-error', topicDup || topics.length === 0);

    const present = items.filter((it) => !ui.setupAbsent.has(it.key)).length;
    const ok = n >= 2 && !duplicates.length && topics.length >= 1 && !topicDup && present >= 2;
    $('#btn-start').disabled = !ok;
    $('#setup-error').textContent = '';
  }

  function setupCounts(items) {
    const present = items.filter((it) => !ui.setupAbsent.has(it.key)).length;
    $('#att-count').textContent = items.length ? `${present} von ${items.length} anwesend` : 'Zuerst Namen einfügen';
    const { names, duplicates } = Logic.parseNames($('#names-input').value);
    const topics = setupTopics();
    $('#btn-start').disabled = !(names.length >= 2 && !duplicates.length && topics.length && present >= 2 && Logic.uniqueNames(topics).length === topics.length);
  }

  function startExam() {
    try {
      const { names } = Logic.parseNames($('#names-input').value);
      state = Logic.createExam({
        names,
        presentFlags: names.map((n) => !ui.setupAbsent.has(Logic.nameKey(n))),
        topics: setupTopics(),
        settings: { numberOfDays: Number($('#days-input').value), mode: $('#mode-input').value },
      });
    } catch (e) {
      $('#setup-error').textContent = e.message;
      return;
    }
    resetUi();
    ui.dirty = true;
    showExam();
  }

  function prefillSetup(prev) {
    $('#names-input').value = prev.students.map((s) => s.name).join('\n');
    $('#topics-input').value = prev.topics.map((t) => t.name).join('\n');
    $('#days-input').value = String(prev.settings.numberOfDays);
    $('#mode-input').value = prev.settings.mode;
    ui.setupAbsent.clear();
    setupRefresh();
  }

  /* =================================================================
   * Exam screen
   * =============================================================== */
  function resetUi() {
    ui.spinning.clear();
    ui.sequence = false;
    ui.unsavedRounds = 0;
    ui.highlight = {};
    ui.shown = {};
    for (const k of Logic.WHEELS) {
      ui.rot[k] = 0;
      View.setRotation(k, 0);
    }
  }

  function showExam() {
    $('#setup').hidden = true;
    $('#exam').hidden = false;
    Sound.setEnabled(state.settings.sound);
    render();
  }

  function showSetup() {
    $('#exam').hidden = true;
    $('#setup').hidden = false;
    setOverview(false);
  }

  function render() {
    if (!state) return;
    const d = Logic.derive(state);
    const ph = Logic.phase(state, d);
    renderMachine(d, ph);
    renderTopbar(d, ph);
    renderResults(d, ph);
    if (ui.overviewOpen) renderOverview(d, ph);
  }

  function hubEnabled(key, d, ph) {
    if (busy() || ph === 'dayEnded' || !state) return false;
    const cr = state.currentRound || Logic.emptyRound();
    if (state.settings.mode === 'free') {
      if (cr.locks[key] && cr[Logic.FIELD[key]]) return false;
      if (key === 'questioner' && !cr.presenterId) return false;
      return Logic.optionsFor(state, key, d).length > 0;
    }
    // Guided: the presenter stays locked once drawn; topic and questioner can be spun again
    // (recorded as re-spin). COMPLETE ROUND in the centre stays available.
    if (key === 'presenter') return ph === 'ready' && !cr.presenterId;
    if (key === 'topic') {
      const n = Logic.topicOptions(state, d).length;
      if (cr.topicId) return ['ready', 'presenting', 'discussion'].includes(ph) && n > 1;
      return ph === 'ready' && n > 0;
    }
    const n = Logic.questionerOptions(state, d).length;
    if (cr.questionerId) return ph === 'discussion' && n > 1;
    return ph === 'presenting' && n > 0;
  }

  function renderMachine(d, ph) {
    const cr = state.currentRound || Logic.emptyRound();
    const free = state.settings.mode === 'free';
    for (const key of Logic.WHEELS) {
      if (!ui.spinning.has(key)) View.setWheel(key, Logic.optionsFor(state, key, d));
      View.setHighlight(key, ui.spinning.has(key) ? null : ui.highlight[key] || null);
      let inactive = ph === 'dayEnded';
      if (key === 'questioner') inactive = inactive || !cr.presenterId || (!free && ph === 'ready');
      View.setInactive(key, inactive);
      const has = Boolean(cr[Logic.FIELD[key]]);
      const locked = has && (free ? Boolean(cr.locks[key]) : key === 'presenter');
      View.setHub(key, { enabled: hubEnabled(key, d, ph), mode: locked ? 'locked' : has ? 'respin' : 'spin' });
    }
    View.setCenter(centerModel(d, ph));
  }

  function centerModel(d, ph) {
    const cr = state.currentRound || Logic.emptyRound();
    const enabled = !busy();
    const spinning = busy() ? 'DREHT …' : null;
    if (ph === 'dayEnded') {
      const more = state.currentDay < state.settings.numberOfDays;
      return {
        lines: more ? [`TAG ${state.currentDay + 1}`, 'STARTEN'] : ['PRÜFUNG', 'BEENDET'],
        sub: `TAG ${state.currentDay} BEENDET`,
        enabled,
      };
    }
    if (ph === 'allPresented' && !(state.settings.mode === 'free' && Logic.canComplete(state, d))) {
      return { lines: [`TAG ${state.currentDay}`, 'BEENDEN'], sub: 'ALLE PRÄSENTIERT', enabled };
    }
    if (state.settings.mode === 'free') {
      return { lines: ['ALLE', 'DREHEN'], sub: spinning || 'FREIER MODUS', enabled: enabled && anyFreeSpinnable(d) };
    }
    if (ph === 'ready') {
      const lines = cr.presenterId ? ['THEMA', 'DREHEN'] : cr.topicId ? ['PRÄSENTATION', 'DREHEN'] : ['PRÄSENTATION', '& THEMA', 'DREHEN'];
      return { lines, sub: spinning || 'SCHRITT 1 / 3', enabled };
    }
    if (ph === 'presenting') {
      if (!Logic.questionerOptions(state, d).length) {
        return { lines: ['RUNDE', 'ABSCHLIESSEN'], sub: 'KEINE FRAGE MÖGLICH', enabled, accent: true };
      }
      return { lines: ['FRAGE', 'DREHEN'], sub: spinning || 'SCHRITT 2 / 3', enabled };
    }
    return { lines: ['RUNDE', 'ABSCHLIESSEN'], sub: spinning || 'SCHRITT 3 / 3', enabled, accent: true };
  }

  function anyFreeSpinnable(d) {
    const cr = state.currentRound || Logic.emptyRound();
    const open = (k) => !(cr.locks[k] && cr[Logic.FIELD[k]]);
    return (open('presenter') && Logic.presenterOptions(state, d).length > 0) || (open('topic') && Logic.topicOptions(state, d).length > 0) || (open('questioner') && cr.presenterId);
  }

  function renderTopbar(d, ph) {
    const presented = d.presentedRound.size;
    const parts = [`Tag ${state.currentDay} von ${Math.max(state.settings.numberOfDays, state.currentDay)}`];
    parts.push(ph === 'dayEnded' ? 'Tag beendet' : `Runde ${state.history.length + 1}`);
    parts.push(`${presented} / ${state.students.length} präsentiert`);
    parts.push(`${d.present.size} anwesend`);
    $('#status-line').replaceChildren(
      ...parts.flatMap((p, i) => (i ? [h('span', { class: 'sep' }, '·'), h('span', {}, p)] : [h('span', {}, p)])),
      ...(state.settings.mode === 'free' ? [h('span', { class: 'mode-tag' }, 'Freier Modus')] : []),
    );
    const badge = $('#unsaved');
    badge.hidden = !ui.dirty;
    badge.textContent = ui.unsavedRounds ? `Nicht gespeichert · ${ui.unsavedRounds} ${ui.unsavedRounds === 1 ? 'Runde' : 'Runden'}` : 'Nicht gespeichert';
    const snd = $('#btn-sound');
    snd.setAttribute('aria-pressed', String(state.settings.sound));
    snd.textContent = state.settings.sound ? 'Ton an' : 'Ton aus';
    $('#btn-save').disabled = busy();
    $('#btn-settings').disabled = busy();
  }

  function renderResults(d, ph) {
    const cr = state.currentRound || Logic.emptyRound();
    const free = state.settings.mode === 'free';
    const name = (id) => d.studentById.get(id)?.name;
    const values = { presenter: name(cr.presenterId), topic: d.topicById.get(cr.topicId)?.name, questioner: name(cr.questionerId) };

    for (const key of Logic.WHEELS) {
      const box = $(`.result[data-wheel="${key}"]`);
      const valueEl = $('.result-value', box);
      const spinning = ui.spinning.has(key);
      let text = values[key];
      let placeholder = false;
      if (spinning) text = '…';
      else if (!text) {
        placeholder = true;
        if (key === 'questioner' && !free && (ph === 'ready' || ph === 'allPresented')) text = 'Nach der Präsentation';
        else if (key === 'questioner' && ph === 'presenting' && !Logic.questionerOptions(state, d).length) text = 'Niemand kann fragen';
        else if (key === 'questioner' && free && !cr.presenterId) text = 'Zuerst Präsentation drehen';
        else text = '—';
      }
      valueEl.textContent = text;
      valueEl.classList.toggle('is-placeholder', placeholder);
      valueEl.classList.toggle('is-spinning', spinning);
      const shownKey = spinning ? '' : values[key] || '';
      if (shownKey && ui.shown[key] !== shownKey) {
        valueEl.classList.remove('reveal');
        void valueEl.offsetWidth; // restart CSS animation
        valueEl.classList.add('reveal');
      }
      ui.shown[key] = shownKey;
      $('.result-meta', box).textContent = resultMeta(key, d, cr);

      const lock = $('.lock', box);
      lock.hidden = !free;
      const locked = Boolean(cr.locks[key] && cr[Logic.FIELD[key]]);
      lock.setAttribute('aria-pressed', String(locked));
      lock.textContent = locked ? 'Gesperrt' : 'Sperren';
      lock.disabled = busy() || !cr[Logic.FIELD[key]];
    }

    // phase steps & hint
    const steps = $$('#steps li');
    const stepIndex = { ready: 0, presenting: 1, discussion: 2 }[ph] ?? -1;
    $('#steps').hidden = free;
    steps.forEach((li, i) => {
      li.classList.toggle('is-current', i === stepIndex);
      li.classList.toggle('is-done', stepIndex > i);
    });
    $('#hint').textContent = hintText(d, ph, values);
    $('#free-controls').hidden = !free || ph === 'dayEnded';
    $('#btn-complete').disabled = busy() || !Logic.canComplete(state, d);
    $('#btn-discard').disabled = busy() || !(cr.presenterId || cr.topicId || cr.questionerId);
  }

  function resultMeta(key, d, cr) {
    if (key === 'presenter') {
      const notYet = state.students.filter((s) => !d.presentedRound.has(s.id)).length;
      const eligible = Logic.presenterOptions(state, d).length;
      return `${notYet} noch nicht präsentiert · ${eligible} heute verfügbar`;
    }
    if (key === 'topic') {
      const cands = Logic.topicCandidates(state, d);
      if (state.topics.length === 1) return 'Einziges Thema';
      if (cands.length === 1) return 'Letztes offenes Thema dieses Zyklus';
      return `${cands.length} von ${state.topics.length} Themen in diesem Zyklus offen`;
    }
    const n = Logic.questionerOptions(state, d).length;
    return `${n} verfügbar${cr.presenterId ? ' · präsentierende Person ausgeschlossen' : ''}`;
  }

  function hintText(d, ph, v) {
    const allDone = 'Alle anwesenden Studierenden haben präsentiert. Den Tag beenden, wenn alles bereit ist.';
    if (ph === 'dayEnded') return `Tag ${state.currentDay} ist beendet. Session speichern, dann den nächsten Tag starten.`;
    if (state.settings.mode === 'free') {
      if (ph === 'allPresented' && !Logic.canComplete(state, d)) return allDone;
      return 'Freier Modus: Räder unabhängig drehen, Ergebnisse sperren und anschliessend die Runde abschliessen.';
    }
    if (ph === 'allPresented') return allDone;
    if (ph === 'ready') return 'Drehen, um die präsentierende Person und das Thema zu bestimmen.';
    if (ph === 'presenting') {
      return `${v.presenter} präsentiert die eigene Umsetzung zu «${v.topic}». Alle anderen: gut zuhören und eine Frage vorbereiten.`;
    }
    return `${v.questioner || 'Die fragende Person'} stellt eine Frage zur Präsentation. Nach dem Fachgespräch die Runde abschliessen.`;
  }

  /* ---------- spinning ---------- */
  async function spinWheel(key) {
    if (!state || ui.spinning.has(key) || state.dayStatus === 'ended') return null;
    const d = Logic.derive(state);
    const segs = View.setWheel(key, Logic.optionsFor(state, key, d));
    if (!segs.length) {
      toast(`Keine Optionen auf dem Rad «${WHEEL_DEF[key].title}».`);
      return null;
    }
    const idx = Logic.pickIndex(segs, Logic.rng());
    const seg = segs[idx];
    const pointer = WHEEL_DEF[key].angle;
    const landing = Logic.landingAngle(seg, Logic.rng());
    const from = ui.rot[key];
    const to = Logic.targetRotation(from, pointer, landing, SPIN[key].turns);
    const duration = reducedMotion() ? 1200 : SPIN[key].duration;

    Logic.noteRespin(state, key);
    ui.spinning.add(key);
    ui.highlight[key] = null;
    Sound.unlock();
    render();

    let lastIdx = Logic.indexAtPointer(segs, from, pointer);
    await Animator.run({
      from,
      to,
      duration,
      onFrame: (a) => {
        View.setRotation(key, a);
        const i = Logic.indexAtPointer(segs, a, pointer);
        if (i !== lastIdx) {
          lastIdx = i;
          Sound.tick();
        }
      },
    });
    ui.rot[key] = Logic.mod(to, 360);
    View.setRotation(key, ui.rot[key]);
    ui.spinning.delete(key);

    // Safety net: the visual result must equal the drawn result.
    if (Logic.indexAtPointer(segs, ui.rot[key], pointer) !== idx) {
      render();
      alertBox('Ziehung verworfen', 'Die Radposition stimmte nicht mit dem gezogenen Ergebnis überein. Es wurde nichts gespeichert – bitte nochmals drehen.');
      return null;
    }
    Logic.setDraw(state, key, seg.id);
    ui.highlight[key] = seg.id;
    if (key === 'presenter' && !state.currentRound.questionerId) ui.highlight.questioner = null;
    markDirty();
    Sound.thunk();
    render();
    return seg.id;
  }

  async function centralAction() {
    if (!state || busy()) return;
    const d = Logic.derive(state);
    const ph = Logic.phase(state, d);
    if (ph === 'dayEnded') return openDayEnded();
    if (state.settings.mode === 'free') {
      if (ph === 'allPresented' && !Logic.canComplete(state, d) && !anyFreeSpinnable(d)) return openEndDay();
      if (ph === 'allPresented' && !anyFreeSpinnable(d)) return;
      return spinAll();
    }
    if (ph === 'allPresented') return openEndDay();
    const cr = state.currentRound || Logic.emptyRound();
    if (ph === 'ready') {
      ui.sequence = true;
      try {
        const jobs = [];
        if (!cr.presenterId) jobs.push(spinWheel('presenter'));
        if (!cr.topicId) jobs.push(spinWheel('topic'));
        await Promise.all(jobs);
      } finally {
        ui.sequence = false;
        render();
      }
    } else if (ph === 'presenting') {
      if (Logic.questionerOptions(state, d).length) await spinWheel('questioner');
      else completeRound();
    } else if (ph === 'discussion') {
      completeRound();
    }
  }

  /** Free mode: presenter and topic first; the questioner wheel follows once the presenter is known. */
  async function spinAll() {
    const cr = state.currentRound || Logic.emptyRound();
    const open = (k) => !(cr.locks[k] && cr[Logic.FIELD[k]]);
    ui.sequence = true;
    try {
      const d = Logic.derive(state);
      const pJob = open('presenter') && Logic.presenterOptions(state, d).length ? spinWheel('presenter') : Promise.resolve(null);
      const tJob = open('topic') ? spinWheel('topic') : Promise.resolve(null);
      await pJob;
      const cr2 = state.currentRound || Logic.emptyRound();
      const qJob = open('questioner') && cr2.presenterId ? spinWheel('questioner') : Promise.resolve(null);
      await Promise.all([tJob, qJob]);
    } finally {
      ui.sequence = false;
      render();
    }
  }

  function hubAction(key) {
    if (!state || busy()) return;
    const d = Logic.derive(state);
    if (!hubEnabled(key, d, Logic.phase(state, d))) return;
    spinWheel(key);
  }

  function completeRound() {
    if (busy()) return;
    let round;
    try {
      round = Logic.completeRound(state);
    } catch (e) {
      toast(e.message);
      return;
    }
    ui.unsavedRounds += 1;
    ui.highlight = {};
    markDirty();
    render();
    const d = Logic.derive(state);
    toast(`Runde ${round.round} abgeschlossen${Logic.phase(state, d) === 'allPresented' ? ' – alle Anwesenden haben präsentiert.' : '.'}`);
  }

  async function discardRound() {
    if (busy() || !state.currentRound) return;
    if (!(await confirmBox('Offene Runde verwerfen?', 'Die aktuelle Auswahl wird verworfen. Es wird nichts gespeichert.', 'Verwerfen', { danger: true }))) return;
    Logic.discardRound(state);
    ui.highlight = {};
    markDirty();
    render();
  }

  function toggleLock(key) {
    if (busy() || !state.currentRound) return;
    const cr = state.currentRound;
    Logic.setLock(state, key, !cr.locks[key]);
    markDirty();
    render();
  }

  async function respin(key) {
    if (busy() || !state.currentRound?.[Logic.FIELD[key]]) return;
    const d = Logic.derive(state);
    const cr = state.currentRound;
    const current = key === 'topic' ? d.topicById.get(cr.topicId)?.name : d.studentById.get(cr[Logic.FIELD[key]])?.name;
    const msgs = [`«${WHEEL_DEF[key].title}» (aktuell: ${current}) wird neu gezogen. Die erneute Drehung wird in der Historie festgehalten.`];
    if (key === 'presenter' && cr.questionerId && state.settings.mode === 'guided') msgs.push('Die Auswahl der fragenden Person wird ebenfalls zurückgesetzt.');
    if (!(await confirmBox(`«${WHEEL_DEF[key].title}» nochmals drehen?`, msgs, 'Nochmals drehen'))) return;
    if (state.settings.mode === 'free') Logic.setLock(state, key, false);
    await spinWheel(key);
  }

  async function markAbsentRespin(key) {
    const cr = state.currentRound;
    const id = cr?.[Logic.FIELD[key]];
    if (busy() || !id || key === 'topic') return;
    const name = Logic.derive(state).studentById.get(id)?.name;
    if (!(await confirmBox(`${name} als abwesend markieren?`, `${name} wird für heute als abwesend markiert und von beiden Personen-Rädern ausgeschlossen. Anschliessend wird «${WHEEL_DEF[key].title}» neu gezogen.`, 'Abwesend & neu drehen'))) return;
    Logic.setAttendance(state, id, false);
    ui.highlight[key] = null;
    if (key === 'presenter') ui.highlight.questioner = null;
    markDirty();
    render();
    if (Logic.optionsFor(state, key).length) await spinWheel(key);
  }

  async function undoLast() {
    if (busy() || !state.history.length) return;
    const d = Logic.derive(state);
    const r = state.history[state.history.length - 1];
    const msgs = [
      `Runde ${r.round} (Tag ${r.day}): ${d.studentById.get(r.presenterId)?.name} – ${d.topicById.get(r.topicId)?.name}${r.questionerId ? ` – Frage von ${d.studentById.get(r.questionerId)?.name}` : ''}.`,
      'Die Runde wird entfernt und alle Statistiken werden neu berechnet.',
    ];
    const cr = state.currentRound;
    if (cr && (cr.presenterId || cr.topicId || cr.questionerId)) msgs.push('Die aktuell offene Runde wird ebenfalls verworfen.');
    if (!(await confirmBox('Letzte Runde rückgängig machen?', msgs, 'Rückgängig machen', { danger: true }))) return;
    Logic.undoLastRound(state);
    ui.highlight = {};
    ui.unsavedRounds = Math.max(0, ui.unsavedRounds - 1);
    markDirty();
    render();
    toast(`Runde ${r.round} rückgängig gemacht.`);
  }

  /* ---------- days ---------- */
  function summaryNode(sum) {
    const row = (label, value, detail) =>
      h('div', { class: 'sum-row' }, h('dt', {}, label), h('dd', {}, String(value)), detail ? h('dd', { class: 'sum-detail' }, detail) : null);
    return h(
      'dl',
      { class: 'summary' },
      row('Runden heute', sum.rounds),
      row('Heute präsentiert', sum.presentedToday.length, sum.presentedToday.join(', ')),
      row('Insgesamt präsentiert', `${sum.presentedTotal} / ${sum.total}`),
      row('Noch nicht präsentiert', sum.notPresented.length, sum.notPresented.join(', ')),
      row('Heute anwesend', `${sum.presentToday} / ${sum.total}`),
      row('Heute gestellte Fragen', sum.questionsToday),
      row('Noch keine Frage (insgesamt)', sum.noQuestionYet.length, sum.noQuestionYet.join(', ')),
    );
  }

  async function openEndDay() {
    if (busy()) return;
    if (state.currentRound?.presenterId) {
      toast('Bitte zuerst die offene Runde abschliessen oder verwerfen.');
      return;
    }
    const res = await openDialog({
      title: `Tag ${state.currentDay} beenden?`,
      body: [summaryNode(Logic.daySummary(state)), h('p', { class: 'muted' }, 'Nach dem Beenden die Session speichern, um am nächsten Tag weiterzumachen.')],
      actions: [
        { label: 'Abbrechen', value: 'cancel' },
        { label: `Tag ${state.currentDay} beenden`, value: 'end', primary: true },
      ],
      wide: true,
    });
    if (res !== 'end') return;
    Logic.endDay(state);
    ui.highlight = {};
    markDirty();
    render();
    openDayEnded();
  }

  async function openDayEnded() {
    const more = state.currentDay < state.settings.numberOfDays;
    const saveBtn = {
      label: 'Session speichern',
      value: 'save',
      keepOpen: true,
      onClick: (btn) => {
        saveSession();
        btn.textContent = 'Gespeichert ✓';
        warn.hidden = true;
      },
    };
    const warn = h('p', { class: 'notice warn' }, 'Diese Session hat ungespeicherte Änderungen. Jetzt speichern – es wird nichts automatisch gesichert.');
    warn.hidden = !ui.dirty;
    const res = await openDialog({
      title: `Tag ${state.currentDay} beendet`,
      body: [
        summaryNode(Logic.daySummary(state)),
        warn,
        more ? null : h('p', { class: 'muted' }, 'Alle geplanten Präsentationstage sind abgeschlossen. Bei Bedarf kann ein weiterer Tag hinzugefügt werden.'),
      ],
      actions: [
        saveBtn,
        { label: 'CSV exportieren', value: 'csv', keepOpen: true, onClick: () => exportCsv() },
        { label: `Tag ${state.currentDay} fortsetzen`, value: 'resume' },
        { label: more ? `Tag ${state.currentDay + 1} starten` : `Tag ${state.currentDay + 1} hinzufügen`, value: 'next', primary: true },
      ],
      wide: true,
    });
    if (res === 'resume') {
      Logic.resumeDay(state);
      markDirty();
      render();
    } else if (res === 'next') {
      openAttendanceForNextDay();
    }
  }

  async function openAttendanceForNextDay() {
    const d = Logic.derive(state);
    const day = state.currentDay + 1;
    const present = new Set(state.students.map((s) => s.id));
    const count = h('p', { class: 'stat' });
    const updateCount = () => {
      count.textContent = `${present.size} von ${state.students.length} anwesend`;
    };
    const items = state.students.map((s) => ({
      key: s.id,
      label: s.name,
      checked: true,
      tag: d.presentedRound.has(s.id) ? null : 'noch nicht präsentiert',
      flag: !d.presentedRound.has(s.id),
    }));
    let list = checklist(items, (id, on) => {
      if (on) present.add(id);
      else present.delete(id);
      updateCount();
    });
    const setAll = (on) => {
      present.clear();
      if (on) for (const s of state.students) present.add(s.id);
      for (const cb of $$('input[type=checkbox]', list)) cb.checked = on;
      updateCount();
    };
    updateCount();
    const res = await openDialog({
      title: `Anwesenheit · Tag ${day}`,
      body: [
        h('p', {}, 'Bitte bestätigen, wer heute anwesend ist. Abwesende werden von den Rädern «Präsentation» und «Frage» ausgeschlossen. Präsentationsstatus und Fragenanzahl werden übernommen.'),
        h(
          'div',
          { class: 'row between' },
          count,
          h(
            'span',
            { class: 'row gap' },
            h('button', { type: 'button', class: 'link', onclick: () => setAll(true) }, 'Alle auswählen'),
            h('button', { type: 'button', class: 'link', onclick: () => setAll(false) }, 'Alle abwählen'),
          ),
        ),
        list,
      ],
      actions: [
        { label: 'Abbrechen', value: 'cancel' },
        {
          label: `Tag ${day} starten`,
          value: 'ok',
          primary: true,
          onClick: () => {
            if (present.size < 2) {
              toast('Mindestens zwei Studierende müssen anwesend sein.');
              return false;
            }
            return true;
          },
        },
      ],
      wide: true,
    });
    if (res !== 'ok') return;
    Logic.startNextDay(state, [...present]);
    ui.highlight = {};
    markDirty();
    render();
    toast(`Tag ${day} gestartet.`);
  }

  /* ---------- settings ---------- */
  async function openSettings() {
    if (busy() || !state) return;
    const s = state.settings;
    const field = (label, input, help) => h('label', { class: 'field' }, h('span', {}, label), input, help ? h('small', { class: 'muted' }, help) : null);
    const modeGuided = h('input', { type: 'radio', name: 'set-mode', value: 'guided', checked: s.mode === 'guided' });
    const modeFree = h('input', { type: 'radio', name: 'set-mode', value: 'free', checked: s.mode === 'free' });
    const qwf = h('input', { type: 'number', min: 1, max: 4, step: 0.1, value: s.questionWeightFactor });
    const bonus = h('input', { type: 'number', min: 1, max: 3, step: 0.1, value: s.presentationBonus });
    const days = h('input', { type: 'number', min: state.currentDay, max: CONFIG.limits.numberOfDays[1], step: 1, value: s.numberOfDays });
    const sound = h('input', { type: 'checkbox', checked: s.sound });
    const err = h('p', { class: 'error' });
    const body = h(
      'div',
      { class: 'settings' },
      h(
        'fieldset',
        { class: 'field' },
        h('legend', {}, 'Modus'),
        h('label', { class: 'radio' }, modeGuided, ' Geführt – der zentrale Button führt durch die drei Phasen'),
        h('label', { class: 'radio' }, modeFree, ' Frei – Räder unabhängig drehen, Ergebnisse sperren und neu ziehen'),
      ),
      h(
        'div',
        { class: 'field-row' },
        field('Gewichtungsfaktor Fragen', qwf, '1.0 – 4.0 · Standard 2.0'),
        field('Präsentationsbonus', bonus, '1.0 – 3.0 · Standard 1.5'),
      ),
      h('p', { class: 'formula' }, 'Gewicht Frage = 1 ÷ Faktor', h('sup', {}, 'gestellte Fragen'), ' × Bonus (falls bereits präsentiert)'),
      h('div', { class: 'field-row' }, field('Präsentationstage', days), h('label', { class: 'field check' }, sound, h('span', {}, 'Mechanische Klickgeräusche'))),
      h('div', { class: 'field' }, h('span', {}, 'Themen (nach dem Start fix)'), h('p', { class: 'muted' }, state.topics.map((t) => t.name).join(' · '))),
      h('p', { class: 'muted' }, 'Änderungen gelten ab der nächsten Ziehung. Gewichte nach Möglichkeit vor Prüfungsbeginn festlegen.'),
      err,
    );
    const res = await openDialog({
      title: 'Einstellungen',
      body,
      actions: [
        { label: 'Abbrechen', value: 'cancel' },
        {
          label: 'Übernehmen',
          value: 'ok',
          primary: true,
          onClick: () => {
            const q = Number(qwf.value);
            const b = Number(bonus.value);
            const n = Number(days.value);
            if (!(q >= 1 && q <= 4)) return (err.textContent = 'Der Gewichtungsfaktor muss zwischen 1.0 und 4.0 liegen.'), false;
            if (!(b >= 1 && b <= 3)) return (err.textContent = 'Der Präsentationsbonus muss zwischen 1.0 und 3.0 liegen.'), false;
            if (!(Number.isInteger(n) && n >= state.currentDay && n <= CONFIG.limits.numberOfDays[1])) {
              return (err.textContent = `Die Anzahl Präsentationstage muss zwischen ${state.currentDay} und ${CONFIG.limits.numberOfDays[1]} liegen.`), false;
            }
            return true;
          },
        },
      ],
    });
    if (res !== 'ok') return;
    state.settings = Logic.normalizeSettings({
      mode: modeFree.checked ? 'free' : 'guided',
      questionWeightFactor: Number(qwf.value),
      presentationBonus: Number(bonus.value),
      numberOfDays: Number(days.value),
      sound: sound.checked,
    });
    const cleared = Logic.revalidateRound(state);
    for (const k of cleared) ui.highlight[k] = null;
    Sound.setEnabled(state.settings.sound);
    markDirty();
    render();
  }

  function toggleSound() {
    if (!state) return;
    state.settings.sound = !state.settings.sound;
    Sound.setEnabled(state.settings.sound);
    if (state.settings.sound) Sound.unlock();
    markDirty();
    render();
  }

  function toggleFullscreen() {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => toast('Vollbild ist nicht verfügbar.'));
    else document.exitFullscreen?.();
  }

  /* ---------- files ---------- */
  function stamp() {
    const n = new Date();
    const p = (x) => String(x).padStart(2, '0');
    return `${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())}_${p(n.getHours())}${p(n.getMinutes())}`;
  }

  function download(filename, content, mime) {
    const url = URL.createObjectURL(new Blob([content], { type: mime }));
    const a = h('a', { href: url, download: filename });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  function saveSession() {
    if (!state) return;
    if (busy()) return toast('Bitte warten, bis die Räder stillstehen.');
    const json = JSON.stringify(Logic.buildExport(state), null, 2);
    download(`aiops-pruefung_${stamp()}_tag${state.currentDay}_r${state.history.length}.json`, json, 'application/json');
    ui.dirty = false;
    ui.unsavedRounds = 0;
    render();
    toast('Session als JSON-Datei gespeichert.');
  }

  function exportCsv() {
    if (!state) return;
    download(`aiops-pruefung-statistik_${stamp()}.csv`, Logic.buildCsv(state), 'text/csv;charset=utf-8');
    toast('Statistik als CSV exportiert.');
  }

  async function requestLoad() {
    if (busy()) return;
    if (state && ui.dirty && !(await confirmBox('Andere Session laden?', 'Die aktuelle Prüfung hat ungespeicherte Änderungen. Sie gehen verloren, wenn eine andere Session geladen wird.', 'Fortfahren', { danger: true }))) return;
    $('#file-input').click();
  }

  async function loadFile(file) {
    if (!file) return;
    if (file.size > CONFIG.maxFileBytes) return alertBox('Session kann nicht geladen werden', 'Die Datei ist zu gross für eine Session-Datei.');
    let raw;
    try {
      raw = JSON.parse(await file.text());
    } catch {
      return alertBox('Session kann nicht geladen werden', 'Die Datei ist kein gültiges JSON.');
    }
    const res = Logic.validateSession(raw);
    if (!res.ok) {
      return alertBox('Session kann nicht geladen werden', [
        'Die Datei wurde abgelehnt. Der aktuelle Stand bleibt unverändert.',
        h('ul', { class: 'errors' }, res.errors.slice(0, 8).map((e) => h('li', {}, e))),
      ]);
    }
    state = res.state;
    resetUi();
    ui.dirty = false;
    showExam();
    toast(`Session geladen – Tag ${state.currentDay}, ${state.history.length} abgeschlossene ${state.history.length === 1 ? 'Runde' : 'Runden'}.`);
    if (state.dayStatus === 'ended') openDayEnded();
  }

  async function resetExam() {
    if (busy()) return;
    const ok = await confirmBox(
      'Prüfung zurücksetzen?',
      ['Alle Runden, Anwesenheiten und Statistiken werden gelöscht. Dies kann nicht rückgängig gemacht werden.', ui.dirty ? 'Es gibt ungespeicherte Änderungen – Session zuerst speichern, falls sie noch benötigt wird.' : null].filter(Boolean),
      'Prüfung zurücksetzen',
      { danger: true, extra: { label: 'Zuerst Session speichern', onClick: () => saveSession() } },
    );
    if (!ok) return;
    const prev = state;
    state = null;
    ui.dirty = false;
    resetUi();
    prefillSetup(prev);
    showSetup();
  }

  /* ---------- overview drawer ---------- */
  function setOverview(open) {
    ui.overviewOpen = open;
    const drawer = $('#overview');
    drawer.classList.toggle('is-open', open);
    drawer.inert = !open;
    $('#btn-overview').setAttribute('aria-expanded', String(open));
    if (open) render();
  }

  function renderOverview(d, ph) {
    for (const b of $$('#overview .tab')) b.setAttribute('aria-selected', String(b.dataset.tab === ui.overviewTab));
    const body = $('#overview-body');
    const tab = ui.overviewTab;
    const node =
      tab === 'students' ? overviewStudents(d) : tab === 'topics' ? overviewTopics(d) : tab === 'history' ? overviewHistory(d) : overviewControls(d, ph);
    const scroll = body.scrollTop;
    body.replaceChildren(node);
    body.scrollTop = scroll;
  }

  function overviewStudents(d) {
    const cr = state.currentRound || Logic.emptyRound();
    const days = Array.from({ length: Math.max(state.settings.numberOfDays, state.currentDay) }, (_, i) => i + 1);
    const probs = Logic.questionerProbabilities(state, d);
    const noQ = state.students.filter((s) => d.q.get(s.id).total === 0);
    const presented = d.presentedRound.size;
    const remainingPresent = Logic.presenterOptions(state, d).length;
    const editable = !busy() && state.dayStatus !== 'ended';

    const stats = h(
      'div',
      { class: 'kpis' },
      kpi('Präsentiert', `${presented} / ${state.students.length}`),
      kpi('Verbleibend', `${state.students.length - presented}`, `${remainingPresent} heute anwesend`),
      kpi('Heute anwesend', `${d.present.size} / ${state.students.length}`),
      kpi('Noch keine Frage', `${noQ.length}`),
    );
    const filter = h(
      'label',
      { class: 'check small' },
      h('input', {
        type: 'checkbox',
        checked: ui.onlyNoQuestion,
        onchange: (e) => {
          ui.onlyNoQuestion = e.target.checked;
          render();
        },
      }),
      ' Nur Studierende ohne Frage',
    );
    const rows = state.students
      .filter((s) => !ui.onlyNoQuestion || d.q.get(s.id).total === 0)
      .map((s) => {
        const r = d.presentedRound.get(s.id);
        const q = d.q.get(s.id);
        let pres = '—';
        if (r) pres = `Tag ${r.day} · ${d.topicById.get(r.topicId)?.name}`;
        else if (cr.presenterId === s.id) pres = 'präsentiert gerade';
        const p = probs.get(s.id);
        return h(
          'tr',
          { class: d.present.has(s.id) ? '' : 'is-absent' },
          h('td', { class: 'name' }, s.name),
          h(
            'td',
            { class: 'c' },
            h('input', {
              type: 'checkbox',
              checked: d.present.has(s.id),
              disabled: !editable,
              'aria-label': `${s.name} heute anwesend`,
              onchange: (e) => changeAttendance(s.id, e.target.checked),
            }),
          ),
          h('td', { class: r ? '' : 'muted' }, pres),
          days.map((n) => h('td', { class: 'n' }, n <= state.currentDay ? String(q.byDay[n] || 0) : '')),
          h('td', { class: 'n strong' }, String(q.total)),
          h('td', { class: 'n' }, p ? `${(p * 100).toFixed(1)} %` : '–'),
        );
      });
    const table = h(
      'table',
      { class: 'table' },
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          h('th', {}, 'Name'),
          h('th', { class: 'c' }, 'Anwesend'),
          h('th', {}, 'Präsentation'),
          days.map((n) => h('th', { class: 'n' }, `F T${n}`)),
          h('th', { class: 'n' }, 'F Σ'),
          h('th', { class: 'n', title: 'Wahrscheinlichkeit beim nächsten Drehen des Rads «Frage»' }, 'P(F)'),
        ),
      ),
      h('tbody', {}, rows),
    );
    const note = h(
      'p',
      { class: 'muted small' },
      cr.presenterId
        ? `P(F): Wahrscheinlichkeit beim nächsten Drehen des Rads «Frage» (${d.studentById.get(cr.presenterId)?.name} präsentiert und ist ausgeschlossen).`
        : 'P(F): Wahrscheinlichkeit, wenn jetzt gezogen würde (noch niemand ausgeschlossen).',
    );
    return h('div', {}, stats, h('div', { class: 'row between' }, h('h3', {}, 'Studierende'), filter), table, note);
  }

  function kpi(label, value, sub) {
    return h('div', { class: 'kpi' }, h('span', { class: 'kpi-label' }, label), h('span', { class: 'kpi-value' }, value), sub ? h('span', { class: 'kpi-sub' }, sub) : null);
  }

  function changeAttendance(id, present) {
    if (busy()) return;
    const cleared = Logic.setAttendance(state, id, present);
    for (const k of cleared) ui.highlight[k] = null;
    if (cleared.includes('presenter')) ui.highlight.questioner = null;
    markDirty();
    render();
    if (cleared.length) toast(`Offene Runde aktualisiert: ${cleared.map((k) => `«${WHEEL_DEF[k].title}»`).join(' und ')} zurückgesetzt – bitte nochmals drehen.`);
  }

  function overviewTopics(d) {
    const max = Math.max(1, ...state.topics.map((t) => d.topicCounts.get(t.id) || 0));
    const cands = new Set(Logic.topicCandidates(state, d).map((t) => t.id));
    return h(
      'div',
      {},
      h('h3', {}, 'Themenverteilung'),
      h(
        'ul',
        { class: 'bars' },
        state.topics.map((t) => {
          const n = d.topicCounts.get(t.id) || 0;
          const fill = h('span', { class: 'bar-fill' });
          fill.style.width = `${(n / max) * 100}%`; // CSSOM – allowed by the strict CSP
          return h(
            'li',
            {},
            h('span', { class: 'bar-label' }, t.name, cands.has(t.id) ? h('span', { class: 'tag' }, 'offen') : null),
            h('span', { class: 'bar-track' }, fill),
            h('span', { class: 'bar-n' }, String(n)),
          );
        }),
      ),
      h(
        'p',
        { class: 'muted small' },
        'Themen werden in Zyklen gezogen: Jedes Thema kommt einmal dran, bevor sich eines wiederholt. Zu Beginn eines neuen Zyklus wird das zuletzt gezogene Thema übersprungen – so folgt nie dasselbe Thema zweimal hintereinander.',
      ),
    );
  }

  function overviewHistory(d) {
    const name = (id) => d.studentById.get(id)?.name ?? '—';
    const items = [...state.history].reverse().map((r) => {
      const respins = Object.entries(r.respins).filter(([, v]) => v > 0).map(([k, v]) => `${WHEEL_DEF[k].title} ×${v}`);
      return h(
        'li',
        {},
        h('span', { class: 'hist-no' }, String(r.round).padStart(2, '0')),
        h(
          'div',
          {},
          h('div', { class: 'hist-main' }, h('strong', {}, name(r.presenterId)), ' · ', d.topicById.get(r.topicId)?.name ?? '—'),
          h(
            'div',
            { class: 'hist-sub' },
            `Tag ${r.day} · Frage: ${r.questionerId ? name(r.questionerId) : '—'}`,
            r.mode === 'free' ? ' · freier Modus' : '',
            respins.length ? ` · nochmals gedreht: ${respins.join(', ')}` : '',
          ),
        ),
      );
    });
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'row between' },
        h('h3', {}, `Abgeschlossene Runden (${state.history.length})`),
        h('button', { type: 'button', class: 'btn small', disabled: busy() || !state.history.length, onclick: undoLast }, 'Letzte Runde rückgängig'),
      ),
      items.length ? h('ol', { class: 'history' }, items) : h('p', { class: 'muted' }, 'Noch keine abgeschlossenen Runden.'),
    );
  }

  function overviewControls(d, ph) {
    const cr = state.currentRound || Logic.emptyRound();
    const b = busy();
    const ended = ph === 'dayEnded';
    const btn = (label, onclick, disabled, extra = '') => h('button', { type: 'button', class: `btn ${extra}`, disabled: disabled || b, onclick }, label);
    return h(
      'div',
      { class: 'controls' },
      h('h3', {}, 'Aktuelle Runde'),
      h(
        'div',
        { class: 'btn-grid' },
        btn('Präsentation neu drehen', () => respin('presenter'), ended || !cr.presenterId),
        btn('Thema neu drehen', () => respin('topic'), ended || !cr.topicId),
        btn('Frage neu drehen', () => respin('questioner'), ended || !cr.questionerId),
        btn('Präsentierende Person abwesend → neu drehen', () => markAbsentRespin('presenter'), ended || !cr.presenterId),
        btn('Fragende Person abwesend → neu drehen', () => markAbsentRespin('questioner'), ended || !cr.questionerId),
        btn('Offene Runde verwerfen', discardRound, ended || !(cr.presenterId || cr.topicId || cr.questionerId)),
      ),
      h('h3', {}, 'Tag'),
      h(
        'div',
        { class: 'btn-grid' },
        ended ? btn('Tageszusammenfassung / nächster Tag', openDayEnded, false) : btn(`Tag ${state.currentDay} beenden`, openEndDay, Boolean(cr.presenterId)),
        btn('Letzte Runde rückgängig', undoLast, !state.history.length),
      ),
      h('h3', {}, 'Dateien'),
      h(
        'div',
        { class: 'btn-grid' },
        btn('Session speichern (JSON)', saveSession, false, 'primary'),
        btn('Session laden (JSON)', requestLoad, false),
        btn('Statistik exportieren (CSV)', exportCsv, false),
      ),
      h('h3', {}, 'Prüfung'),
      h('div', { class: 'btn-grid' }, btn('Prüfung zurücksetzen …', resetExam, false, 'danger')),
      h('p', { class: 'muted small' }, 'Tastenkürzel: Leertaste – zentraler Button · O – Übersicht · F – Vollbild · M – Ton · Ctrl/Cmd + S – Session speichern'),
    );
  }

  /* ---------- wiring ---------- */
  function init() {
    View.init($('#machine'), { hub: hubAction, center: centralAction });
    setupInit();

    $('#btn-save').addEventListener('click', saveSession);
    $('#btn-overview').addEventListener('click', () => setOverview(!ui.overviewOpen));
    $('#btn-close-overview').addEventListener('click', () => setOverview(false));
    $('#btn-settings').addEventListener('click', openSettings);
    $('#btn-sound').addEventListener('click', toggleSound);
    $('#btn-fullscreen').addEventListener('click', toggleFullscreen);
    $('#btn-complete').addEventListener('click', completeRound);
    $('#btn-discard').addEventListener('click', discardRound);
    for (const box of $$('.result')) $('.lock', box).addEventListener('click', () => toggleLock(box.dataset.wheel));
    for (const tab of $$('#overview .tab')) {
      tab.addEventListener('click', () => {
        ui.overviewTab = tab.dataset.tab;
        render();
      });
    }
    $('#overview').inert = true;

    $('#file-input').addEventListener('change', (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      loadFile(file);
    });

    document.addEventListener('fullscreenchange', () => {
      $('#btn-fullscreen').textContent = document.fullscreenElement ? 'Vollbild beenden' : 'Vollbild';
    });

    document.addEventListener('pointerdown', () => state && state.settings.sound && Sound.unlock(), { once: true });

    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        if (state && !$('#exam').hidden) {
          e.preventDefault();
          saveSession();
        }
        return;
      }
      if (!state || $('#exam').hidden || $('#dlg').open || e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = (e.target.tagName || '').toLowerCase();
      if (['input', 'textarea', 'select', 'button'].includes(tag)) return;
      if (e.target.closest && e.target.closest('[role="button"]')) return;
      const k = e.key.toLowerCase();
      if (e.key === ' ') {
        e.preventDefault();
        if (!e.repeat) centralAction();
      } else if (k === 'o') setOverview(!ui.overviewOpen);
      else if (k === 'f') toggleFullscreen();
      else if (k === 'm') toggleSound();
      else if (e.key === 'Escape' && ui.overviewOpen) setOverview(false);
    });

    window.addEventListener('beforeunload', (e) => {
      if (state && ui.dirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
  }

  return { init };
})();

/* ---------------------------------------------------------------------
 * Boot (browser only) / export (Node tests)
 * ------------------------------------------------------------------- */
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', App.init);
  else App.init();
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { CONFIG, Logic, Animator };
}
