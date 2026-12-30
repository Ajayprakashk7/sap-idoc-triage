import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {analyze,loadDataset,statusInfo,padStatus} from '../dist/index.js';
const time=Date.UTC(2026,11,30,9);
const header='DOCNUM,DIRECT,STATUS,MESTYP,IDOCTP,SNDPRN,RCVPRN,SNDPOR,RCVPOR,CREDAT,CRETIM,EXTERNAL_REFERENCE';
const history='DOCNUM,STATUS,STATXT,STACOD,LOGDAT,LOGTIM,UNAME';
const row=(id,dir='2',status='64')=>[id,dir,status,'FICTION','X01','TEST','SYS','EDI','SYS','20261230','080000',''].join(',');
const st=(id,status='64')=>[id,status,'fixture','','20261230','080000','FIXTURE'].join(',');
function run(rows,events){
 const dir=mkdtempSync(join(tmpdir(),'idoc-evidence-'));
 try{
  writeFileSync(join(dir,'edidc.csv'),[header,...rows].join('\n')+'\n');
  if(events!==null)writeFileSync(join(dir,'edids.csv'),[history,...events].join('\n')+'\n');
  return analyze(loadDataset(dir),time);
 }finally{rmSync(dir,{recursive:true,force:true});}
}
const batchIds=a=>a.batchPlan.batches.flatMap(b=>b.docnums);
test('incomplete status history never emits an executable-looking SAFE advisory batch',()=>{
 for(const events of [null,[]]){
  const a=run([row('1')],events);assert.equal(a.verdict,'INCOMPLETE');
  assert.deepEqual(batchIds(a),[]);assert.equal(a.clusters[0].retrySafety,'UNKNOWN');
  assert.ok(a.batchPlan.exclusions.some(e=>e.docnums.includes('1')&&/incomplete/i.test(e.reason)));
 }
});
test('unknown direction and overlength status never silently become a known READY batch',()=>{
 assert.equal(statusInfo('unknown','64'),null);
 assert.notEqual(padStatus('164'),'64');assert.equal(padStatus('2'),'02');
 const a=run([row('1','0','64'),row('2','2','164'),row('3')],[st('1'),st('2','164'),st('3')]);
 assert.deepEqual(batchIds(a),['3']);assert.equal(a.summary.unknownStatus,2);
 assert.ok(a.batchPlan.exclusions.some(e=>e.docnums.includes('1')));
 assert.ok(a.batchPlan.exclusions.some(e=>e.docnums.includes('2')));
});
test('duplicate DOCNUM evidence cannot create a repeated advisory action or certify HEALTHY',()=>{
 const a=run([row('1'),row('1'),row('2')],[st('1'),st('2')]);
 assert.equal(a.verdict,'INCOMPLETE');assert.deepEqual(batchIds(a),[]);
 assert.ok(a.batchPlan.exclusions.some(e=>e.docnums.includes('1')&&/incomplete|duplicate/i.test(e.reason)));
});
test('clean control keeps exact ordered batch IDs',()=>{
 const a=run([row('1'),row('2')],[st('1'),st('2')]);
 assert.equal(a.verdict,'HEALTHY');assert.deepEqual(batchIds(a),['1','2']);
});
test('partial and contradictory per-document history never emits SAFE batch even if one row matches',()=>{
 const a=run([row('1'),row('2')],[st('1')]);
 assert.equal(a.verdict,'INCOMPLETE');assert.deepEqual(batchIds(a),[]);
 for(const historyRows of [
  [st('1'),st('1','53').replace('080000','083000')],
  [st('1'),st('1','53')],
  [st('1','53').replace('080000','070000'),st('1')],
  [st('1').replace('080000','invalid')],
  [st('1').replace('20261230','20260231')],
  [st('1').replace('080000','100000')],
  [st('1').replace('080000','070000')],
 ]){
  const r=run([row('1')],historyRows);
  assert.equal(r.verdict,'INCOMPLETE',JSON.stringify(historyRows));assert.deepEqual(batchIds(r),[]);
 }
});
test('malformed controls and status rows are rejected, not silently lost',()=>{
 assert.throws(()=>run([row('1'),',2,53,FICTION'],[st('1')]),/Malformed CSV/);
 assert.throws(()=>run([row('1')],[st('1'),st('','53')]),/EDIDS.*essential/);
 assert.throws(()=>run([row('1'),row('')],[st('1')]),/EDIDC.*essential/);
 assert.throws(()=>run([row('1')],[st('1')+',extra']),/Malformed CSV/);
 assert.throws(()=>run([row('1')],[st('1')+'\n"unterminated']),/Malformed CSV/);
});
