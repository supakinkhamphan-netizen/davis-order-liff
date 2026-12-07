// v48 data page: what is written into a CSV, what is put into the page, and
// what the address bar keeps. Run: node tests/data-page.test.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'data.html'), 'utf8');
const from = SRC.indexOf('// ==== pure:start'), to = SRC.indexOf('// ==== pure:end');
if (from < 0 || to < from) { console.log('FAIL the pure block is not marked in data.html'); process.exit(1); }
const ctx = vm.createContext({ Date, String, Number, Array, Object, JSON, Math, RegExp, encodeURIComponent, decodeURIComponent });
vm.runInContext(SRC.slice(from, to), ctx);
let fails = 0;
const eq = (label, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(ok ? 'ok  ' : 'FAIL', label, JSON.stringify(got)); };
const run = code => vm.runInContext(code, ctx);

// CSV: a name a guest typed cannot become a formula in Excel (bot rule 19)
ctx.rows = [['=HYPERLINK("x")', '+66 81', '-', '@all', -70, 150, 'a,b', 'say "hi"', 'two\nlines', null]];
eq('formulas are made text, numbers stay numbers, commas and quotes are quoted', run("csvOf(['a','b','c','d','e','f','g','h','i','j'], rows)"),
  '﻿a,b,c,d,e,f,g,h,i,j\r\n"\'=HYPERLINK(""x"")",\'+66 81,\'-,\'@all,-70,150,"a,b","say ""hi""","two\nlines",');

ctx.order = { id: 'ORD_1', day: '2026-12-08', orderedAt: '2026-12-08 13:00:00', shop: 'AMORE', buyer: '', place: 'ห้อง 205', guest: '<img src=x onerror=alert(1)>', items: '1 x "Pad"', amount: 150, payment: 'Cash', status: 'ส่งมอบแล้ว', billAt: '2026-12-08 13:02:00', billBy: 'Cee', readyAt: '', readyBy: '', deliveredAt: '2026-12-08 13:20:11', deliveredBy: 'Sam', photos: { kitchen: [], handover: ['javascript:alert(1)'], bill: ['https://x.test/b.jpg'] } };
const table = run('ordersTable([order], "", {})');
eq('what a guest typed is shown as text', [table.includes('<img'), table.includes('&lt;img src=x onerror=alert(1)&gt;')], [false, true]);
const open = run('ordersTable([order], "ORD_1", { ORD_1: [{ at: "2026-12-08 13:00:00", action: "CREATE", who: "Sam", detail: "<b>x</b>" }] })');
eq('an opened order shows its timeline, escaped, and only web links for photos', [open.includes('CREATE'), open.includes('<b>x</b>'), open.includes('javascript:'), open.includes('href="https://x.test/b.jpg"')], [true, false, false, true]);
const csv = run('ordersCsv([order])');
eq('the orders file has one line per order with the times', [csv.split('\r\n').length, /ORD_1,2026-12-08,13:00,AMORE,.*13:02,Cee,,,13:20,Sam/.test(csv.split('\r\n')[1])], [2, true]);

ctx.os = [{ status: 'ส่งมอบแล้ว', amount: 100 }, { status: 'บันทึกแล้ว', amount: 50 }, { status: 'ยกเลิก', amount: 500 }, { status: 'อาหารพร้อม', amount: null }];
eq('the orders headline counts delivered money only, like the reconciliation', run('deliveredSum(os)'), 150);
ctx.fs = [{ baht: 70, payable: true, status: 'ยืนยัน' }, { baht: 70, payable: false, status: '' }, { baht: 70, payable: false, status: 'ยกเลิก' }, { baht: 0, payable: false, status: 'บันทึก' }];
eq('the fines headline separates what is deducted from what is not settled', run('fineSums(fs)'), { payable: 70, open: 70 });
eq('the file starts with a byte-order mark written as an escape', SRC.includes("'\\uFEFF'"), true);
eq('the editor offers what the person already has, so saving cannot drop it', run("withCurrent(['runner', 'kitchen'], ['kitchen', 'chef'])"), ['runner', 'kitchen', 'chef']);
eq('the address bar keeps the view, never a person\'s name', run("queryOf({ tab: 'fines', from: '2026-12-01', to: '2026-12-08', person: 'Cee', shop: '', status: '', month: '' })"), '?tab=fines&from=2026-12-01&to=2026-12-08');
eq('and reads it back', run("stateOf('?tab=orders&shop=NOT%20IN%20BANGKOK&status=%E0%B8%A2%E0%B8%81%E0%B9%80%E0%B8%A5%E0%B8%B4%E0%B8%81&liff.state=x')"), { tab: 'orders', from: '', to: '', shop: 'NOT IN BANGKOK', status: 'ยกเลิก', month: '', person: '' });
eq('a tab that is not one falls back to orders', run("stateOf('?tab=<x>').tab"), 'orders');
process.exit(fails ? 1 : 0);
