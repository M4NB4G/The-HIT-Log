// Saving, importing and migrating the log. Run: node --test tests/*.test.mjs
// No build step and no dependencies: each test runs the page's own functions,
// cut from index.html, against a fake localStorage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const SRC = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8').replaceAll('\r', '');
function section(start, end) {
  const i = SRC.indexOf(start), j = SRC.indexOf(end, i + start.length);
  assert.ok(i >= 0 && j > i, `section "${start}" not found; refresh the test`);
  return SRC.slice(i, j);
}
function storage({ full = false } = {}) {
  const data = new Map();
  return {
    data, full,
    setItem(k, v) { if (this.full) throw new Error('QuotaExceededError'); data.set(k, String(v)); },
    getItem(k) { return data.has(k) ? data.get(k) : null; },
    removeItem(k) { data.delete(k); },
  };
}
function page(ls, S) {
  const toasts = [];
  const ctx = {
    HAS_LS: true, KEY: 'hitlog.v3', localStorage: ls, mem: null, S, tab: 'today',
    render() {}, toast: m => toasts.push(m), confirm: () => true,
    slotsLogged: () => 1, slotSetsNeeded: () => 1, deriveBodyweight() {}, normalizeData() {},
    confirmImport: () => true, REST_DEFAULT: () => ({ on: false, secs: 120 }),
    DEFAULT_PROGRAM: { A: [] }, JSON, Object, Array, Date, Error,
  };
  vm.createContext(ctx);
  vm.runInContext([
    section('function save(){', 'let S = load();'),
    section('function finishSession(){', '/* Remove one saved session'),
    section('function importJSON(input){', 'function latestDate('),
    section('function migrateV2(d){', '/* Re-key one instance'),
  ].join('\n'), ctx);
  return { ctx, toasts };
}
const workout = () => ({
  sessions: [{ date: '2026-12-01', workout: 'A', cycle: 1, sets: [{ ex: 'fly' }], instance: 'i1' }],
  draft: { date: '2026-12-08', workout: 'B', cycle: 1, sets: [{ ex: 'row' }], order: ['row'], instance: 'i1' },
});

test('A finished workout the phone refuses to save stays open and is not called saved', () => {
  const ls = storage({ full: true });
  const p = page(ls, workout());
  vm.runInContext('finishSession()', p.ctx);
  assert.ok(!p.toasts.includes('Session saved'), 'said Session saved: ' + p.toasts.join(' | '));
  const S = vm.runInContext('S', p.ctx);
  assert.equal(S.sessions.length, 1, 'the unsaved workout was added to the history');
  assert.equal(S.draft && S.draft.workout, 'B', 'the open workout was closed');
  assert.equal(S.draft.sets.length, 1, 'the open workout lost its sets');
});

test('A refused save shows the Not saved notice until a later save is kept', () => {
  const ls = storage({ full: true });
  const p = page(ls, workout());
  assert.equal(vm.runInContext('save()', p.ctx), false, 'save() did not report the refusal');
  assert.match(vm.runInContext('saveNotice()', p.ctx), /Not saved/);
  ls.full = false;
  assert.equal(vm.runInContext('save()', p.ctx), true);
  assert.equal(vm.runInContext('saveNotice()', p.ctx), '');
});

test('A finished workout is saved, called saved, and moved to the history when storage works', () => {
  const ls = storage();
  const p = page(ls, workout());
  vm.runInContext('finishSession()', p.ctx);
  assert.ok(p.toasts.includes('Session saved'));
  const stored = JSON.parse(ls.getItem('hitlog.v3'));
  assert.equal(stored.sessions.length, 2);
  assert.equal(stored.draft, null);
});

function importFile(p, obj) {
  p.ctx.FileReader = class { readAsText() { this.result = JSON.stringify(obj); this.onload(); } };
  vm.runInContext('importJSON(__input)', Object.assign(p.ctx, { __input: { files: [{}], value: 'x' } }));
}
const backup = { schema: 3, instances: { i1: { rotation: ['A'], program: {} } }, active: 'i1',
  sessions: [{ date: '2026-01-01', workout: 'A', sets: [] }, { date: '2026-01-04', workout: 'A', sets: [] }] };

test('An import the phone refuses to save leaves the log as it was and does not say Imported', () => {
  const ls = storage({ full: true });
  const p = page(ls, workout());
  importFile(p, backup);
  assert.ok(!p.toasts.some(t => /^Imported/.test(t)), 'said Imported: ' + p.toasts.join(' | '));
  assert.equal(vm.runInContext('S.sessions.length', p.ctx), 1, 'the log on screen was replaced');
});

test('An import is saved and reported when storage works', () => {
  const ls = storage();
  const p = page(ls, workout());
  importFile(p, backup);
  assert.ok(p.toasts.includes('Imported 2 sessions'));
  assert.equal(JSON.parse(ls.getItem('hitlog.v3')).sessions.length, 2);
});

test('A version 2 log migrates with every session, set and the open workout kept', () => {
  const p = page(storage(), workout());
  const v2 = { program: { A: [] },
    sessions: [{ date: '2025-05-01', workout: 'A', sets: [{ ex: 'fly', failure: 'Yes' }, { ex: 'row', failure: 'No' }] }],
    draft: { date: '2025-05-03', workout: 'B', sets: [{ ex: 'dips' }] } };
  const d = vm.runInContext('migrateV2(' + JSON.stringify(v2) + ')', p.ctx);
  assert.equal(d.schema, 3);
  assert.equal(d.sessions.length, 1);
  assert.deepEqual(Array.from(d.sessions[0].sets, x => x.endedWith), ['clean', 'short']);
  assert.equal(d.sessions[0].instance, 'i1');
  assert.equal(d.draft.instance, 'i1');
  assert.equal(d.draft.sets[0].endedWith, 'clean');
  assert.equal(vm.runInContext('migrateV2', p.ctx)(d), d, 'migrating twice changed it');
});
