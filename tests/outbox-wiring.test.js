// v48 — the board's buttons hand their presses to the outbox, and the board
// shows what is still on its way. Run: node tests/outbox-wiring.test.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const cut = (a, b) => { const i = SRC.indexOf(a), j = SRC.indexOf(b, i + a.length); if (i < 0 || j < 0) throw new Error('snippet not found: ' + a); return SRC.slice(i, j); };
let fails = 0;
const eq = (label, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', label, JSON.stringify(got)); };

const added = [];
let queued = [];
const calls = [];
const els = {};
const el = id => els[id] || (els[id] = { id, value: '', files: [], textContent: '', innerHTML: '', hidden: true, style: {} });
const inputs = [];
const ctx = {
  Date, Object, Array, String, Math, JSON, Promise, console, navigator: {},
  allRows: [], localFloor: undefined, boardGeneration: 0, lastPayload: '', openForms: {}, formDrafts: {}, photoFirst: {}, STAGE_DONE: 2,
  outbox: { add: e => { const kept = Object.assign({ opId: 'op' + (added.length + 1) }, e); added.push(kept); return kept; }, all: () => queued, pending: id => queued.filter(e => e.orderId === id), flush() {} },
  outboxStore: { kept: () => true }, outboxPhotos: { kept: () => true },
  document: { getElementById: el, addEventListener() {}, createElement: () => { const i = { style: {}, setAttribute() {}, click() {} }; inputs.push(i); return i; }, body: { appendChild() {}, removeChild() {} } },
  window: { addEventListener() {} },
  esc: s => String(s), toast: m => calls.push(['toast', m]), render: () => calls.push(['render']), hasOpenForm: () => false,
  forceRefresh: () => calls.push(['refresh']), publishBoardAfterWrite: () => calls.push(['publish']), clientLog: m => calls.push(['log', m]),
  preparePictures: () => Promise.resolve(['data:x']), photoFirstPaint() {}, photoFirstUpload: (id, kind) => calls.push(['upload', kind]),
  createOutbox: () => ctx.outbox, localOutboxStore: () => ctx.outboxStore, idbPhotoStore: () => ctx.outboxPhotos, callApi: () => Promise.resolve({ ok: true }),
};
vm.createContext(ctx);
vm.runInContext(cut('  var localFloor = {};', '  /** After a write the server answered without publishing'), ctx);
vm.runInContext(cut('  /** Phase 20 — the kitchen says the POS ticket arrived.', '  /**\n   * v39 — one plate left the kitchen.'), ctx);
vm.runInContext(cut('  var lastPlateTap = {};', '\n  function doNudge('), ctx);
vm.runInContext(cut('  // ---- v48: the outbox, as the board uses it ----', '  // ---- Photo-first handover'), ctx);
vm.runInContext(cut('  function submitWithPhoto(', '\n  function ') + '\n', ctx);
const run = code => vm.runInContext(code, ctx);
const brief = e => [e.kind, e.fn, e.payload].concat(e.part ? [e.part, !!e.optional, e.after || ''] : []);

run("doBillReceived('A')");
eq('Bill received is written down for the outbox', brief(added[0]), ['bill', 'billReceivedViaLiff', { orderId: 'A' }]);

added.length = 0;
ctx.allRows = [{ orderId: 'B', stage: 0, plates: { sent: 0, total: 3 } }];
run("doPlateOut('B'); doPlateOut('B')");
eq('two taps at once are one plate', added.map(brief), [['plate', 'plateOutViaLiff', { orderId: 'B' }]]);
inputs[0].files = ['f'];
inputs[0].onchange();
eq('the first plate\'s photo goes on its own, without a stamp', brief(added[1]), ['photo', 'submitOrderFoodForm', { liffSource: 'order', ticketId: 'B', photoOnly: true }, 'plate', true, '']);

added.length = 0;
el('photo-C').files = ['kitchen.jpg'];
run("submitWithPhoto('C', 'submitOrderFoodForm', 1, 'kitchen')");
eq('Food ready: the stamp, then its photo held until the stamp is through', added.map(brief), [
  ['food', 'submitOrderFoodForm', { stampOnly: true, liffSource: 'order', ticketId: 'C' }],
  ['photo', 'submitOrderFoodForm', { liffSource: 'order', ticketId: 'C' }, 'kitchen', true, 'op1'],
]);

added.length = 0;
el('amt-D').value = '120'; el('pay-D').value = 'Cash'; el('food-D').files = ['f']; el('photo-D').files = ['b'];
calls.length = 0;
run("submitWithPhoto('D', 'submitOrderFulfillForm', 2, 'handover')");
eq('Delivered: both photos are queued before the stamp', calls.filter(c => c[0] === 'upload').map(c => c[1]).concat(added.map(e => e.kind)), ['food', 'bill', 'deliver']);

// the board shows what is waiting
queued = [
  { orderId: 'A', kind: 'bill', pressedAt: Date.now(), attempts: 1 },
  { orderId: 'D', kind: 'deliver', pressedAt: Date.now(), attempts: 3 },
  { orderId: 'E', kind: 'deliver', pressedAt: Date.now(), attempts: 1, state: 'needPhoto' },
];
const rows = [{ orderId: 'A', stage: 0, billAt: '' }, { orderId: 'D', stage: 1 }, { orderId: 'E', stage: 1 }];
ctx.rows = rows;
run('applyFloor(rows)');
eq('pending presses keep their rows where the press put them', rows.map(r => [r.stage, r.billAt || '']), [[0, 'now'], [2, ''], [1, '']]);
eq('a second Save of a pending delivery is "already saved"; one missing its photo is not', [run("alreadySavedHere('D', 2)"), run("alreadySavedHere('E', 2)")], [true, false]);
run('renderUploadStrip()');
const strip = el('uploadStrip').innerHTML;
eq('the strip says what is on its way, and what needs a photo', [/#?D · Delivered \d\d:\d\d — saved on this phone, sending… \(try 3\)/.test(strip), /E — a photo is missing/.test(strip), el('uploadStrip').hidden], [true, true, false]);

calls.length = 0;
queued = [];
ctx.allRows = [{ orderId: 'D', stage: 1 }];
run("photoFirst.D = {}; stepDone({ orderId: 'D', kind: 'deliver', pressedAt: Date.now(), attempts: 1 }, { ok: true })");
eq('an answered delivery moves the row, forgets the form photos and republishes', [ctx.allRows[0].stage, 'D' in ctx.photoFirst, calls.some(c => c[0] === 'publish')], [2, false, true]);

run("rememberFloor('F', { billAt: 'now' }); stepRefused({ orderId: 'F', kind: 'bill' }, 'Only the kitchen can tap this')");
eq('a refusal takes the guess back and stays on screen until dismissed', ['F' in run('localFloor'), /F · Bill received not saved — Only the kitchen can tap this/.test(el('uploadStrip').innerHTML)], [false, true]);

setTimeout(() => process.exit(fails ? 1 : 0), 20);
