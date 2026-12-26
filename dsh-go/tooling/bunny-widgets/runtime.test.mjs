// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {projectWidgets,widgetGuide,widgetHost} from './runtime.mjs';

const examples=JSON.parse(readFileSync(new URL('./examples.json',import.meta.url)));
test('model history keeps explanation and removes raw widget input without rewriting persisted rows',()=>{
 const rows=examples.map(content=>({role:'assistant',content}));
 const before=JSON.stringify(rows);
 const compact=projectWidgets(rows);
 assert.equal(JSON.stringify(rows),before);
 assert.equal(compact.length,12);
 assert.ok(compact.every(row=>!row.content.includes('mavis-data')&&row.content.includes('离线演示')));
 assert.ok(compact.at(-1).content.endsWith('试试拖动参数。'));
 for(const row of [{role:'user',content:examples[0]},{role:'assistant',content:'~~~html\n'+examples[0]+'\n~~~'}]){
  assert.deepEqual(projectWidgets([row]),[row]);
 }
 assert.ok(widgetGuide.length<1800);
});
test('invalid setting rejected, off survives reload, stale cancellation cannot affect other runs',()=>{
 const db=new DatabaseSync(':memory:');
 const h=widgetHost(db);
 assert.equal(h.enabled(),true);
 for(const body of [null,{enabled:'false'},{enabled:true,op:'invoke'}])assert.throws(()=>h.set(body));
 h.set({enabled:false});
 assert.equal(widgetHost(db).enabled(),false);
 const a={widgetDraft:'A'},b={widgetDraft:'B'};
 h.track('t',a);h.track('t',b);h.end('t',a);
 assert.equal(h.preview('t'),'B');assert.equal(h.preview('u'),null);
 h.end('t',b);assert.equal(h.preview('t'),null);db.close();
});
test('renderer has no web runtime or arbitrary channels',()=>{
 for(const name of ['message','protocol','plots','painter']){
 const code=readFileSync(new URL('../../app/lib/bunny/widgets/'+name+'.dart',import.meta.url),'utf8');
 assert.doesNotMatch(code,/dart:io|WebView|MethodChannel|Image\.network|NetworkImage|JavascriptInterface|evaluateJavascript|dart:ffi|dart:js/);
 }
});
