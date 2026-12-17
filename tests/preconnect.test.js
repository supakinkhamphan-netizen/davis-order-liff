const fs=require('fs'); const path=require('path');
// v49: the page opens an early connection to the host it will call first. Until v49 it was still the old Apps
// Script host (script.google.com), so every open paid for DNS + TLS on the phone after LIFF answered.
// Run: node tests/preconnect.test.js
const SRC=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
let fails=0; const eq=(l,g,w)=>{const ok=JSON.stringify(g)===JSON.stringify(w); if(!ok)fails++; console.log(ok?'ok  ':'FAIL',l,JSON.stringify(g));};
const api=/var API_URL = '([^']+)'/.exec(SRC);
const origin=api?new URL(api[1]).origin:'';
const pre=[...SRC.matchAll(/<link rel="preconnect" href="([^"]+)"/g)].map(m=>m[1]);
eq('the board has an API_URL',!!origin,true);
eq('an early connection goes to the API host',pre.includes(origin),true);
eq('and none goes to the Apps Script hosts the board no longer calls',pre.filter(h=>/script\.google(usercontent)?\.com/.test(h)),[]);
eq('the API origin is not the old Apps Script one',/script\.google/.test(origin),false);
process.exit(fails?1:0);
