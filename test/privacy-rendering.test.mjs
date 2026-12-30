import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync,mkdirSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {spawnSync} from 'node:child_process';
import {analyze,anonymiseAnalysis,loadDataset,renderHtml,renderMarkdown,pseudonym} from '../dist/index.js';
const ch='DOCNUM,DIRECT,STATUS,MESTYP,IDOCTP,SNDPRN,RCVPRN,SNDPOR,RCVPOR,CREDAT,CRETIM,EXTERNAL_REFERENCE';
const sh='DOCNUM,STATUS,STATXT,STACOD,LOGDAT,LOGTIM,UNAME';
const asOf=Date.UTC(2026,11,30,9);
const row=(id,partner='PRIVATEPARTNER',ref='BUSINESSREFERENCE',status='64')=>`${id},2,${status},FICTION,X01,${partner},SYS,EDI,SYS,20261230,080000,${ref}`;
const st=(id,text='PRIVATEPARTNER PrivateUser',user='PRIVATEUSER',status='64')=>`${id},${status},"${text.replaceAll('"','""')}",,20261230,080000,${user}`;
function fixture(fn){
 const root=mkdtempSync(join(tmpdir(),'idoc-privacy-'));
 try{fn(root);}finally{rmSync(root,{recursive:true,force:true});}
}
function put(dir,rows,history,control='edidc.csv'){
 writeFileSync(join(dir,control),ch+'\n'+rows.join('\n')+'\n');
 writeFileSync(join(dir,'edids.csv'),sh+'\n'+history.join('\n')+'\n');
}
test('Pseudonymised current and prior derived text/keys are opaque, source values and JSON structural keys protected',()=>fixture(dir=>{
 const previous=join(dir,'previous');const current=join(dir,'current');
 mkdirSync(previous);mkdirSync(current);
 put(current,[row('1'),row('2')],[st('1','PRIVATEPARTNER PrivateUser otherfreecanary'),st('2','PRIVATEPARTNER PrivateUser otherfreecanary')],'edidc-PRIVATEPARTNER.csv');
 put(previous,[row('8','OLD-PARTNER','OLDREFERENCE')],[st('8','old-partner OldUser previousfreecanary','OLDUSER')]);
 const d=loadDataset(current),p=loadDataset(previous),raw=analyze(d,asOf,p),report=anonymiseAnalysis(raw,d,p);
 const all=[JSON.stringify(report),renderHtml(report),renderMarkdown(report)];
 for(const output of all)for(const secret of ['privatepartner','privateuser','old-partner','old partner','olduser','otherfreecanary','previousfreecanary','businessreference'])assert.ok(!output.toLowerCase().includes(secret),secret);
 assert.ok(report.diff.resolvedClusters[0].key.startsWith('CLUSTER-'));
 assert.equal(report.privacyMode,'pseudonymised');
 assert.ok(report.clusters[0].key.startsWith('CLUSTER-'));assert.ok(report.clusters[0].signature.startsWith('SIGNATURE-'));
 assert.equal(report.clusters[0].exampleText,'[status text withheld]');
 assert.equal(report.clusters[0].partners[0],pseudonym('PARTNER','privatepartner'));
 assert.ok(report.duplicateRisks[0].reference.startsWith('REFERENCE-'));
 assert.deepEqual(Object.keys(report.summary),Object.keys(raw.summary));
 assert.equal(raw.clusters[0].exampleText,'PRIVATEPARTNER PrivateUser otherfreecanary');
 assert.ok(raw.diff.resolvedClusters[0].key.includes('old partner'));
 assert.deepEqual(anonymiseAnalysis(raw,d,p),report);
 const cli=spawnSync(process.execPath,['dist/cli.js','analyze',current,'--previous',previous,'--anonymise','--out',join(dir,'reports'),'--as-of','2026-12-30T09:00:00Z'],{encoding:'utf8'});
 assert.equal(cli.status,1,cli.stderr);
 for(const suffix of ['json','html','md']){
  const result=readFileSync(join(dir,'reports','idoc-triage-report.'+suffix),'utf8').toLowerCase();
  for(const secret of ['privatepartner','privateuser','old-partner','old partner','olduser','otherfreecanary','previousfreecanary','businessreference'])assert.ok(!result.includes(secret),suffix+' '+secret);
 }
}));
test('Markup-shaped DOCNUM and status/mestyp tokens fail before any report is written; safe fixture ID retained',()=>fixture(dir=>{
 const marker='<em id=synthetic-marker>not markup</em>';
 for(const [control,history] of [[row(marker),st(marker)],[row('1','TEST','','<em>64</em>'),st('1')],[row('1').replace('FICTION','<em>F</em>'),st('1')]]){
  put(dir,[control],[history]);assert.throws(()=>loadDataset(dir),/Invalid evidence identifier/);
  const cli=spawnSync(process.execPath,['dist/cli.js','analyze',dir,'--out',join(dir,'out')],{encoding:'utf8'});
  assert.equal(cli.status,64);assert.ok(!existsSync(join(dir,'out','idoc-triage-report.html')));
 }
 put(dir,[row('0000000000000042')],[st('0000000000000042')]);assert.equal(loadDataset(dir).idocs[0].docnum,'0000000000000042');
}));
test('Every report interpolation escapes nested caller-controlled values; no HTML/Markdown markup injection',()=>fixture(dir=>{
 put(dir,[row('1','TEST','R','51'),row('2','TEST','R','64'),row('3','OTHER','','64')],[st('1','fixture','U','51'),st('2'),st('3')]);
 const d=loadDataset(dir),raw=analyze(d,asOf,d);
 // Existing runtime objects may also be supplied directly to the renderer;
 // defend in depth beyond the loader's lexical identifier checks.
 const marker='<em id=synthetic-marker>not markup</em>';
 const mdMarker='\n![fake](https://example.invalid/test) `broken';
 const mutate=v=>typeof v==='string'?marker+mdMarker:Array.isArray(v)?v.map(mutate):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).map(([k,x])=>[k,mutate(x)])):v;
 const hostile=mutate(raw);
 const html=renderHtml(hostile),md=renderMarkdown(hostile);
 assert.ok(!html.includes(marker));assert.match(html,/&lt;em id=synthetic-marker&gt;/);
 assert.ok(!md.includes(marker));assert.match(md,/&lt;em id=synthetic-marker&gt;/);
 assert.ok(!md.includes('![fake]('));assert.ok(!md.includes('`broken'));
 assert.ok(!html.includes('<em id=synthetic-marker>'));
 assert.match(html,/Content-Security-Policy/);
}));
