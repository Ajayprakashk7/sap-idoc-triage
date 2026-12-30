import test from 'node:test';
import assert from 'node:assert/strict';
import {analyze,STATUS_TABLE,renderHtml,renderMarkdown} from '../dist/index.js';
const created=Date.UTC(2026,11,30,7),asOf=Date.UTC(2026,11,30,9),ms=Date.UTC(2026,11,30,8);
const cases=[...STATUS_TABLE.map(s=>({direction:s.direction,code:s.code})),{direction:'unknown',code:'64'},{direction:'inbound',code:'99'},{direction:'outbound',code:'99'}];
const id=(docnum,s,reference='SAME',referenceField='EXTERNAL_REFERENCE')=>({docnum,direct:s.direction==='inbound'?'2':s.direction==='outbound'?'1':'0',direction:s.direction,status:s.code,mestyp:'FICTION',idoctp:'X01',sndprn:'FIXTURE',rcvprn:'FIXTURE',partner:'FIXTURE',sndpor:'X',rcvpor:'Y',createdMs:created,createdAt:'2026-12-30T07:00:00Z',reference,referenceField});
const ev=(d,status=d.status,clock=ms)=>({docnum:d.docnum,status,text:'fiction',stacod:'',messageClass:'',messageNumber:'',ms:clock,uname:'FIXTURE'});
const ds=(idocs,statuses=idocs.map(d=>ev(d)))=>({idocs,statuses,partners:[],config:{},files:[],warnings:[],degraded:false});
const safe={direction:'inbound',code:'64'};
const ids=a=>a.batchPlan.batches.flatMap(b=>b.docnums);
test('Every pair of reachable catalogue and unknown statuses sharing an explicit reference excludes both; an independent ready ID remains eligible',()=>{
 let count=0;
 for(const x of cases)for(const y of cases){
   const a=id('A',x),b=id('B',y),c=id('C',safe,'DISTINCT');
   const r=analyze(ds([a,b,c]),asOf);
   assert.deepEqual(ids(r),['C'],`${x.direction}/${x.code} + ${y.direction}/${y.code}`);
   count++;
 }
 assert.equal(count,cases.length**2);
});
test('Each peer status with a historical posted/dispatched observation blocks the shared-reference group; unknown history or prior unsafe safe status fails globally',()=>{
 for(const s of cases){
   const a=id('A',safe),b=id('B',s),c=id('C',safe,'DISTINCT');
   const prior=s.direction==='outbound'?'12':s.direction==='inbound'?'53':'99';
   const r=analyze(ds([a,b,c],[ev(a),ev(b,prior,ms-1000),ev(b),ev(c)]),asOf);
   assert.ok(!ids(r).includes('A')&&!ids(r).includes('B'),`${s.direction}/${s.code}`);
   if(r.verdict==='INCOMPLETE')assert.deepEqual(ids(r),[]);
   else assert.deepEqual(ids(r),['C']);
   const risk=r.duplicateRisks.find(r=>r.reference==='SAME');
   assert.ok(risk?.relatedDocnums.includes('B'));
   if(s.direction!=='unknown')assert.ok(risk.postedDocnums.includes('B'));
 }
});
test('Repeated matching reference across source fields is reviewed, not mistakenly separated; output reports all related IDs without claiming duplicate',()=>{
 const a=id('A',safe,'SAME','EXTERNAL_REFERENCE'),b=id('B',{direction:'inbound',code:'70'},'SAME','REFEXT'),c=id('C',safe,'DISTINCT');
 const result=analyze(ds([a,b,c]),asOf);
 assert.deepEqual(ids(result),['C']);
 const risk=result.duplicateRisks[0];assert.deepEqual(risk.postedDocnums,[]);assert.deepEqual(risk.relatedDocnums,['A','B']);assert.match(risk.referenceField,/EXTERNAL_REFERENCE.*REFEXT/);
 assert.match(renderMarkdown(result),/reference shared across IDocs \(not proof of duplicate posting\)/);
 assert.match(renderHtml(result),/reference shared across IDocs; confirm business identity/);
 assert.equal(analyze(ds([a,c]),asOf).verdict,'HEALTHY');assert.deepEqual(ids(analyze(ds([a,c]),asOf)),['A','C']);
});
test('Secondary reference fields cannot hide matching counterpart and a missing partner cannot certify unique scope',()=>{
 const a=id('A',safe,'PRIMARY-A'),b=id('B',{direction:'inbound',code:'68'},'PRIMARY-B'),c=id('C',safe,'DISTINCT');
 a.references=[{field:'REFEXT',value:'SHARED'}];b.references=[{field:'REFGRP',value:'SHARED'}];
 const r=analyze(ds([a,b,c]),asOf);assert.deepEqual(ids(r),['C']);
 assert.equal(r.duplicateRisks[0].reference,'SHARED');assert.deepEqual(r.duplicateRisks[0].relatedDocnums,['A','B']);
 b.partner='';const missing=analyze(ds([a,b,c]),asOf);assert.equal(missing.verdict,'INCOMPLETE');assert.deepEqual(ids(missing),[]);
});
