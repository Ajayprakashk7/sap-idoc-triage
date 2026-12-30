// Private, offline smoke of the exact built package (not source imports).
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const root=mkdtempSync(join(tmpdir(),'idoc-installed-'));
const sha=b=>createHash('sha256').update(b).digest('hex');
const npm=(args)=>spawnSync(process.platform==='win32'?'npm.cmd':'npm',args,{encoding:'utf8',timeout:60000,windowsHide:true});
const check=(r)=>assert.equal(r.status,0,r.stderr||r.stdout);
const controlHead='DOCNUM,DIRECT,STATUS,MESTYP,IDOCTP,SNDPRN,RCVPRN,SNDPOR,RCVPOR,CREDAT,CRETIM,EXTERNAL_REFERENCE\n';
const control='1,2,64,FICTION,X01,TEST,SYS,EDI,SYS,20261230,080000,\n';
const historyHead='DOCNUM,STATUS,STATXT,STACOD,LOGDAT,LOGTIM,UNAME\n';
const status='1,64,fixture,,20261230,080000,FIXTURE\n';
try{
 // CI runs npm test (including the build) immediately before this script.
 const pack=npm(['pack','--ignore-scripts','--pack-destination',root,'--json']);check(pack);
 const info=JSON.parse(pack.stdout)[0],tar=join(root,info.filename),install=join(root,'install');mkdirSync(install);
 const result=npm(['install','--prefix',install,'--offline','--ignore-scripts','--no-audit','--no-fund',tar]);check(result);
 const mod=join(install,'node_modules','sap-idoc-triage'),manifest=JSON.parse(readFileSync(join(mod,'package.json'),'utf8'));
 assert.equal(manifest.version,info.version);
 const cli=join(mod,manifest.bin['sap-idoc-triage']);
 for(const [name,rows,hist,wanted,ids,code] of [
  ['valid',control,status,'HEALTHY',['1'],0],
  ['empty-history',control,'','INCOMPLETE',[],1],
  ['duplicate',control+control,status,'INCOMPLETE',[],1],
  ['partial-history',control+control.replace(/^1,/,'2,'),status,'INCOMPLETE',[],1],
  ['later-posted',control,status+status.replace(',64,',',53,').replace('080000','083000'),'INCOMPLETE',[],1],
  ['same-time-conflict',control,status+status.replace(',64,',',53,'),'INCOMPLETE',[],1],
  ['invalid-history-time',control,status.replace('080000','invalid'),'INCOMPLETE',[],1],
  ['prior-inflight',control,status.replace(',64,',',62,')+status.replace('080000','083000'),'INCOMPLETE',[],1],
  ['prior-unknown',control,status.replace(',64,',',99,')+status.replace('080000','083000'),'INCOMPLETE',[],1],
  ['prior-ack',control.replace('1,2,64,','1,1,30,'),status.replace(',64,',',14,')+status.replace(',64,',',30,').replace('080000','083000'),'INCOMPLETE',[],1],
  ['mixed-separators',control,status.replace('080000','08:0000'),'INCOMPLETE',[],1],
  ['conflicting-clocks',control,status.replace('20261230,080000','2026-12-30T08:00:00Z,093000'),'INCOMPLETE',[],1],
  ['missing-create-clock',control.replace('080000',''),status,'INCOMPLETE',[],1],
  ['history-before-create',control,status.replace(',64,',',50,').replace('080000','070000')+status,'INCOMPLETE',[],1],
  ['shared-unposted-reference',control.replace(/,\n$/,',SAME\n')+control.replace(/^1,/,'2,').replace(/,\n$/,',SAME\n'),status+status.replace(/^1,/,'2,'),'ATTENTION',[],1],
  ['prior-posted-final-peer',control.replace(/,\n$/,',SAME\n')+control.replace(/^1,/,'2,').replace(',2,64,',',2,68,').replace(/,\n$/,',SAME\n'),status+status.replace(/^1,/,'2,').replace(',64,',',53,')+status.replace(/^1,/,'2,').replace(',64,',',68,').replace('080000','083000'),'ATTENTION',[],1],
  ['prior-posted-edited-peer',control.replace(/,\n$/,',SAME\n')+control.replace(/^1,/,'2,').replace(',2,64,',',2,70,').replace(/,\n$/,',SAME\n'),status+status.replace(/^1,/,'2,').replace(',64,',',53,')+status.replace(/^1,/,'2,').replace(',64,',',70,').replace('080000','083000'),'ATTENTION',[],1],
  ['unknown-current-peer',control.replace(/,\n$/,',SAME\n')+control.replace(/^1,/,'2,').replace(',2,64,',',2,99,').replace(/,\n$/,',SAME\n'),status+status.replace(/^1,/,'2,').replace(',64,',',99,'),'ATTENTION',[],1],
  ['invalid-direction-status',control.replace('1,2,64,','1,0,164,'),status,'INCOMPLETE',[],1],
 ]){
  const input=join(root,name),out=join(root,name+'-report');mkdirSync(input);
  const controlPath=join(input,'edidc.csv'),historyPath=join(input,'edids.csv');
  writeFileSync(controlPath,controlHead+rows);writeFileSync(historyPath,historyHead+hist);
  const before=[controlPath,historyPath].map(p=>sha(readFileSync(p)));
  const r=spawnSync(process.execPath,[cli,'analyze',input,'--out',out,'--as-of','2026-12-30T09:00:00Z'],{encoding:'utf8',timeout:15000});
  assert.equal(r.status,code,r.stderr||r.stdout);
  const report=JSON.parse(readFileSync(join(out,'idoc-triage-report.json'),'utf8'));
  assert.equal(report.verdict,wanted);assert.deepEqual(report.batchPlan.batches.flatMap(b=>b.docnums),ids);
  assert.deepEqual([controlPath,historyPath].map(p=>sha(readFileSync(p))),before);
  const repeated=spawnSync(process.execPath,[cli,'analyze',input,'--out',out,'--as-of','2026-12-30T09:00:00Z'],{encoding:'utf8',timeout:15000});
  assert.equal(repeated.status,64, repeated.stderr);
  assert.deepEqual(JSON.parse(readFileSync(join(out,'idoc-triage-report.json'),'utf8')),report);
  assert.deepEqual([controlPath,historyPath].map(p=>sha(readFileSync(p))),before);
  const config=join(input,'config.json');writeFileSync(config,'{"fictional":true}');
  const collision=spawnSync(process.execPath,[cli,'analyze',input,'--out',input,'--name','config','--as-of','2026-12-30T09:00:00Z'],{encoding:'utf8',timeout:15000});
  assert.equal(collision.status,64);assert.equal(readFileSync(config,'utf8'),'{"fictional":true}');
  console.log(name,wanted,'batch IDs',ids.length,'source unchanged');
 }
 const privateInput=join(root,'privacy'),privatePrior=join(root,'privacy-prior'),privateOut=join(root,'privacy-out');
 mkdirSync(privateInput);mkdirSync(privatePrior);
 writeFileSync(join(privateInput,'edidc-PRIVATEPARTNER.csv'),controlHead+control.replace(',TEST,',',PRIVATEPARTNER,'));
 writeFileSync(join(privateInput,'edids.csv'),historyHead+status.replace('fixture','PRIVATEPARTNER privateuser FREEFORMSECRET').replace('FIXTURE','PRIVATEUSER'));
 writeFileSync(join(privatePrior,'edidc.csv'),controlHead+control.replace(/^1,/,'2,').replace(',TEST,',',OLD-PARTNER,'));
 writeFileSync(join(privatePrior,'edids.csv'),historyHead+status.replace(/^1,/,'2,').replace('fixture','OLD-PARTNER OldUser PREVIOUSFREEFORM').replace('FIXTURE','OLDUSER'));
 const privateResult=spawnSync(process.execPath,[cli,'analyze',privateInput,'--previous',privatePrior,'--anonymise','--out',privateOut,'--as-of','2026-12-30T09:00:00Z'],{encoding:'utf8',timeout:15000});
 assert.equal(privateResult.status,0,privateResult.stderr);
 for(const suffix of ['json','html','md']){
   const body=readFileSync(join(privateOut,'idoc-triage-report.'+suffix),'utf8').toLowerCase();
   for(const secret of ['privatepartner','privateuser','freeformsecret','old-partner','old partner','olduser','previousfreeform'])assert.ok(!body.includes(secret),suffix+' '+secret);
 }
 const hostile=join(root,'hostile'),hostileOut=join(root,'hostile-out');mkdirSync(hostile);
 const marker='<em id=synthetic-marker>not markup</em>';
 writeFileSync(join(hostile,'edidc.csv'),controlHead+control.replace(/^1,/,marker+','));
 writeFileSync(join(hostile,'edids.csv'),historyHead+status.replace(/^1,/,marker+','));
 const blocked=spawnSync(process.execPath,[cli,'analyze',hostile,'--out',hostileOut,'--as-of','2026-12-30T09:00:00Z'],{encoding:'utf8',timeout:15000});
 assert.equal(blocked.status,64);assert.ok(!existsSync(join(hostileOut,'idoc-triage-report.html')));
 console.log('privacy current/prior JSON/HTML/MD canaries absent; markup DOCNUM rejected');
 console.log('Exact installed package SHA-256:',sha(readFileSync(tar)));
}finally{rmSync(root,{recursive:true,force:true});}
