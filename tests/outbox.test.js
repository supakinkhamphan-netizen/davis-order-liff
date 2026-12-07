// v48 — the outbox: a press is written down on the phone first and sent until
// the server answers. Run: node tests/outbox.test.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const from = SRC.indexOf('// ==== outbox:start');
const to = SRC.indexOf('// ==== outbox:end');
assert.ok(from > 0 && to > from, 'the outbox block is marked in index.html');
const BLOCK = SRC.slice(from, to);

const tick = () => new Promise(r => setTimeout(r, 0));
const settle = async () => { for (let i = 0; i < 12; i++) await tick(); };

/** A phone: its storage survives `phone.open()` the way localStorage and IndexedDB survive a reload. */
function phone(opts) {
  opts = opts || {};
  const disk = { list: '[]', photos: new Map() };
  const p = { clock: 1000000, user: 'u1', sent: [], done: [], refused: [], needs: [], answer: () => ({ ok: true }), disk, timers: [] };
  p.open = () => {
    const ctx = vm.createContext({ Object, Promise, JSON, Math, Uint8Array, String, Array, Error, crypto: require('crypto').webcrypto, window: {}, setTimeout, clearTimeout });
    vm.runInContext(BLOCK, ctx);
    const store = opts.brokenStore ? { load() { throw new Error('no storage'); }, save() { throw new Error('no storage'); } }
      : { load: () => JSON.parse(disk.list), save: list => { disk.list = JSON.stringify(list); } };
    const photos = { put: async (k, v) => { disk.photos.set(k, v); }, get: async k => disk.photos.get(k) || null, del: async k => { disk.photos.delete(k); } };
    p.ctx = ctx;
    p.box = ctx.createOutbox({
      store, photos, now: () => p.clock, user: () => p.user,
      setTimer: (fn, ms) => { p.timers.push({ fn, ms }); },
      send: (fn, payload) => { p.sent.push({ fn, payload: JSON.parse(JSON.stringify(payload)) }); const a = p.answer(fn, payload, p.sent.length); return a instanceof Error ? Promise.reject(a) : Promise.resolve(a); },
      onDone: e => p.done.push(e.kind + (e.part ? ':' + e.part : '') + ' ' + e.orderId),
      onRefused: (e, m) => p.refused.push(e.kind + ' ' + e.orderId + ' | ' + m),
      onNeedPhoto: (e, m) => p.needs.push(e.orderId),
      onChange() {},
    });
    return p.box;
  };
  p.open();
  return p;
}

const bill = (id) => ({ orderId: id, kind: 'bill', fn: 'billReceivedViaLiff', payload: { orderId: id } });
const deliver = (id) => ({ orderId: id, kind: 'deliver', fn: 'submitOrderFulfillForm', payload: { liffSource: 'order', ticketId: id, stampOnly: true, amount: '90' } });
const food = (id) => ({ orderId: id, kind: 'food', fn: 'submitOrderFoodForm', payload: { liffSource: 'order', ticketId: id, stampOnly: true } });
const photo = (id, part, extra) => Object.assign({ orderId: id, kind: 'photo', part, fn: part === 'kitchen' || part === 'plate' ? 'submitOrderFoodForm' : 'submitOrderFulfillPhotos', payload: { liffSource: 'order', ticketId: id } }, extra);
const names = p => p.sent.map(s => (s.payload.stampOnly || s.fn === 'billReceivedViaLiff' || s.fn === 'plateOutViaLiff' ? 'stamp ' : 'photo ') + (s.payload.ticketId || s.payload.orderId) + (s.payload.foodPhotoDataUrls ? ' food' : '') + (s.payload.billPhotoDataUrls ? ' bill' : ''));

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('ok   ' + name); }
  catch (e) { console.log('FAIL ' + name + '\n     ' + String(e && e.message).split('\n').join('\n     ')); process.exitCode = 1; }
}

(async () => {
  await test('offline, then online: one press arrives, saying how long ago it was, with the same id', async () => {
    const p = phone();
    p.answer = () => new Error('Failed to fetch');
    p.box.add(bill('A'));
    await settle();
    p.clock += 41 * 60000;
    p.answer = () => ({ ok: true });
    p.box.flush(true);
    await settle();
    assert.strictEqual(p.sent.length, 2);
    assert.strictEqual(p.sent[0].payload.ageMs, 0);
    assert.strictEqual(p.sent[1].payload.ageMs, 41 * 60000);
    assert.strictEqual(p.sent[0].payload.opId, p.sent[1].payload.opId);
    assert.match(p.sent[0].payload.opId, /^[0-9a-f]{32}$/);
    assert.deepStrictEqual(p.done, ['bill A']);
    assert.strictEqual(p.box.all().length, 0);
  });

  await test('retries wait 3, 6, 15, 30 then 60 seconds', async () => {
    const p = phone();
    p.answer = () => new Error('Failed to fetch');
    p.box.add(bill('A'));
    const waits = [];
    for (let i = 0; i < 6; i++) { await settle(); const t = p.timers.pop(); waits.push(t.ms); p.timers.length = 0; p.clock += t.ms; t.fn(); }
    assert.deepStrictEqual(waits, [3000, 6000, 15000, 30000, 60000, 60000]);
  });

  await test('the press survives closing the page', async () => {
    const p = phone();
    p.answer = () => new Error('offline');
    p.box.add(deliver('A'));
    await settle();
    p.clock += 600000;
    p.answer = () => ({ ok: true });
    p.sent.length = 0;
    p.open().flush(true);
    await settle();
    assert.strictEqual(p.sent.length, 1);
    assert.strictEqual(p.sent[0].payload.ageMs, 600000);
  });

  await test('per order, photos go before the stamp that needs them; other orders do not wait', async () => {
    const p = phone();
    let release;
    p.answer = (fn, payload) => payload.foodPhotoDataUrls ? new Promise(r => { release = r; }) : { ok: true, missing: [] };
    p.box.add(photo('A', 'food'), Promise.resolve(['data:food']));
    p.box.add(deliver('A'));
    p.box.add(bill('B'));
    await settle();
    assert.deepStrictEqual(names(p).sort(), ['photo A food', 'stamp B']);
    release({ ok: true, missing: ['bill'] });
    await settle();
    assert.deepStrictEqual(names(p).slice(2), ['stamp A']);
  });

  await test('a photo still being prepared holds the stamp behind it', async () => {
    const p = phone();
    p.answer = () => ({ ok: true, missing: [] });
    let ready;
    p.box.add(photo('A', 'bill'), new Promise(r => { ready = r; }));
    p.box.add(deliver('A'));
    await settle();
    assert.strictEqual(p.sent.length, 0);
    ready(['data:bill']);
    await settle();
    assert.deepStrictEqual(names(p), ['photo A bill', 'stamp A']);
    assert.deepStrictEqual(p.sent[0].payload.billPhotoDataUrls, ['data:bill']);
    assert.strictEqual(p.disk.photos.size, 0, 'the picture is dropped from the phone once the server has it');
  });

  await test('the same button twice is one press; each plate is its own', async () => {
    const p = phone();
    p.answer = () => new Error('offline');
    const first = p.box.add(deliver('A'));
    p.clock += 5000;
    assert.strictEqual(p.box.add(deliver('A')), first, 'the first press and its time win');
    p.box.add({ orderId: 'B', kind: 'plate', fn: 'plateOutViaLiff', payload: { orderId: 'B' } });
    p.box.add({ orderId: 'B', kind: 'plate', fn: 'plateOutViaLiff', payload: { orderId: 'B' } });
    await settle();
    assert.deepStrictEqual(p.box.all().map(e => e.kind), ['deliver', 'plate', 'plate']);
  });

  await test('another person on the same phone does not send it under their name', async () => {
    const p = phone();
    p.answer = () => new Error('offline');
    p.box.add(bill('A'));
    await settle();
    p.user = 'u2';
    p.sent.length = 0;
    p.box.flush(true);
    await settle();
    assert.strictEqual(p.sent.length, 0);
    p.user = 'u1';
    p.answer = () => ({ ok: true });
    p.box.flush(true);
    await settle();
    assert.strictEqual(p.sent.length, 1);
  });

  await test("another person's waiting press neither blocks mine nor counts as mine", async () => {
    const p = phone();
    p.answer = () => new Error('offline');
    p.box.add(bill('A'));
    await settle();
    p.user = 'u2';
    p.sent.length = 0;
    p.answer = () => ({ ok: true });
    assert.deepStrictEqual(p.box.pending('A'), []);
    p.box.add(bill('A'));
    p.box.add(deliver('A'));
    await settle();
    assert.deepStrictEqual(names(p), ['stamp A', 'stamp A']);
    assert.deepStrictEqual(p.box.mine(), []);
    assert.deepStrictEqual(p.box.all().map(e => e.user), ['u1'], 'theirs is still there for them');
  });

  await test('two board pages on one phone do not erase each other\'s presses', async () => {
    const p = phone();
    p.answer = () => new Error('offline');
    const first = p.box;
    const second = p.open();
    first.add(bill('A'));
    await settle();
    second.add(bill('B'));
    await settle();
    first.add(bill('C'));
    await settle();
    assert.deepStrictEqual(JSON.parse(p.disk.list).map(e => e.orderId).sort(), ['A', 'B', 'C']);
  });

  await test('a phone whose IndexedDB never answers still sends, and does not call the picture lost', async () => {
    const p = phone();
    const never = () => ({ open: () => ({}) });
    const store = p.ctx.idbPhotoStore(never, 20);
    await store.put('k', ['data:x']);
    assert.deepStrictEqual(await store.get('k'), ['data:x']);
    assert.strictEqual(store.kept(), false);
    await assert.rejects(store.get('from-before-a-reload'), /IndexedDB/);
    await store.del('k');
  });

  await test('what the server said last is kept for the screen', async () => {
    const p = phone();
    p.answer = () => ({ ok: false, error: 'Could not confirm who you are — close this page and open it from LINE again' });
    p.box.add(bill('A'));
    await settle();
    assert.match(p.box.mine()[0].said, /Could not confirm/);
  });

  await test('a refusal removes the press and what was waiting on it, and says why', async () => {
    const p = phone();
    p.answer = () => ({ ok: false, error: 'This order was cancelled' });
    p.box.add(food('A'));
    p.box.add(photo('A', 'kitchen', { optional: true, after: p.box.all()[0].opId }), Promise.resolve(['data:k']));
    p.box.add(deliver('A'));
    await settle();
    assert.deepStrictEqual(p.box.all(), []);
    assert.deepStrictEqual(p.refused, ['food A | This order was cancelled']);
    assert.strictEqual(p.sent.length, 1);
  });

  await test('"the photo has not reached the server" asks for it again and keeps the press time', async () => {
    const p = phone();
    p.answer = fn => fn === 'submitOrderFulfillForm' ? { ok: false, error: 'The food has not reached the server yet — wait for "📷 sent" on the form, then Save again' } : { ok: true, missing: [] };
    p.box.add(deliver('A'));
    await settle();
    assert.deepStrictEqual(p.needs, ['A']);
    assert.strictEqual(p.box.all()[0].state, 'needPhoto');
    p.clock += 120000;
    p.answer = () => ({ ok: true, missing: [] });
    p.box.add(photo('A', 'food'), Promise.resolve(['data:food']));
    await settle();
    assert.deepStrictEqual(names(p), ['stamp A', 'photo A food', 'stamp A']);
    assert.strictEqual(p.sent[2].payload.ageMs, 120000);
    assert.strictEqual(p.sent[2].payload.opId, p.sent[0].payload.opId);
  });

  await test('Save again while a photo is missing: the new amount, the first press time', async () => {
    const p = phone();
    p.answer = () => ({ ok: false, error: 'The bill has not reached the server yet — wait for "📷 sent" on the form, then Save again' });
    const first = p.box.add(deliver('A'));
    await settle();
    p.clock += 90000;
    p.answer = () => ({ ok: true, missing: [] });
    const again = Object.assign(deliver('A'), { pressedAt: p.clock });
    again.payload.amount = '120';
    assert.strictEqual(p.box.add(again).opId, first.opId);
    p.box.add(photo('A', 'bill'), Promise.resolve(['data:bill']));
    await settle();
    const last = p.sent[p.sent.length - 1].payload;
    assert.deepStrictEqual([last.amount, last.ageMs, last.opId], ['120', 90000, first.opId]);
  });

  await test('the kitchen photo waits for its stamp, and a stuck one never blocks the delivery', async () => {
    const p = phone();
    p.answer = fn => new Error('offline');
    p.box.add(food('A'));
    p.box.add(photo('A', 'kitchen', { optional: true, after: p.box.all()[0].opId }), Promise.resolve(['data:k']));
    await settle();
    assert.deepStrictEqual(names(p), ['stamp A'], 'sending the photo first would stamp food ready without the press time');
    p.answer = (fn, payload) => payload.photoDataUrls ? { ok: true, photos: 0 } : { ok: true };
    p.sent.length = 0;
    p.box.flush(true);
    await settle();
    assert.deepStrictEqual(names(p), ['stamp A', 'photo A']);
    p.box.add(deliver('A'));
    await settle();
    assert.deepStrictEqual(names(p), ['stamp A', 'photo A', 'stamp A'], 'the delivery goes although the kitchen photo is still being retried');
    assert.deepStrictEqual(p.box.all().map(e => e.part), ['kitchen']);
  });

  await test('a retake replaces the picture still waiting, even one already on its way', async () => {
    const p = phone();
    let release;
    p.answer = () => new Promise(r => { release = release || r; });
    p.box.add(photo('A', 'food'), Promise.resolve(['data:old']));
    await settle();
    p.box.add(photo('A', 'food'), Promise.resolve(['data:new']));
    await settle();
    p.answer = () => ({ ok: true, missing: [] });
    release({ ok: true, missing: [] });
    await settle();
    assert.deepStrictEqual(p.sent.map(s => s.payload.foodPhotoDataUrls[0]), ['data:old', 'data:new']);
    assert.strictEqual(p.box.all().length, 0);
  });

  await test('without storage the press is still sent', async () => {
    const p = phone({ brokenStore: true });
    p.box.add(bill('A'));
    await settle();
    assert.strictEqual(p.sent.length, 1);
    assert.deepStrictEqual(p.done, ['bill A']);
  });

  await test('a press nobody could send for 12 hours is given up out loud', async () => {
    const p = phone();
    p.answer = () => new Error('offline');
    p.box.add(deliver('A'));
    await settle();
    p.clock += 12 * 3600000 + 1;
    p.sent.length = 0;
    p.box.flush(true);
    await settle();
    assert.strictEqual(p.sent.length, 0);
    assert.deepStrictEqual(p.refused, ['deliver A | Not saved — tell your manager']);
  });

  await test('what counts as done, as try again, and as no', async () => {
    const p = phone();
    const c = (e, answer, error) => p.ctx.classifySend(Object.assign({ kind: 'bill', attempts: 1 }, e), answer, error);
    assert.strictEqual(c({}, { ok: true }), 'done');
    assert.strictEqual(c({}, { ok: true, duplicate: true }), 'done');
    assert.strictEqual(c({}, null, new Error('abort')), 'retry');
    assert.strictEqual(c({}, { ok: false, error: 'Server error. Please try again.' }), 'retry');
    assert.strictEqual(c({}, { ok: false, error: 'Could not confirm who you are — close this page and open it from LINE again' }), 'retry');
    assert.strictEqual(c({}, {}), 'retry');
    assert.strictEqual(c({}, { ok: false, reason: 'Bill already received at 12:00' }), 'refused');
    // A stamp's own earlier success is answered as a duplicate (ok), so "already" is someone else's step: say so.
    assert.strictEqual(c({ attempts: 2 }, { ok: false, reason: 'Bill already received at 12:00' }), 'refused');
    assert.strictEqual(c({ kind: 'photo', part: 'kitchen', attempts: 2 }, { ok: false, error: 'The kitchen already marked this one ready' }), 'done');
    // The request never reached the code that could refuse it.
    assert.strictEqual(c({}, { ok: false, error: 'the request body did not arrive within 25000 ms', httpStatus: 408 }), 'retry');
    assert.strictEqual(c({}, { ok: false, error: 'anything', httpStatus: 502 }), 'retry');
    assert.strictEqual(c({ kind: 'photo', part: 'bill' }, { ok: false, error: 'Retake the photo', httpStatus: 413 }), 'refused');
    assert.strictEqual(c({ kind: 'photo', part: 'food', fn: 'submitOrderFulfillPhotos' }, { ok: true, missing: ['food'] }), 'retry');
    assert.strictEqual(c({ kind: 'photo', part: 'food', fn: 'submitOrderFulfillPhotos' }, { ok: true, missing: ['bill'] }), 'done');
    assert.strictEqual(c({ kind: 'photo', part: 'kitchen', fn: 'submitOrderFoodForm' }, { ok: true, photos: 0 }), 'retry');
    assert.strictEqual(c({ kind: 'photo', part: 'kitchen', fn: 'submitOrderFoodForm' }, { ok: true, photos: 1 }), 'done');
  });

  console.log(process.exitCode ? 'FAILED' : 'ALL ' + passed + ' PASS');
})();
