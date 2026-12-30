import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync,cpSync,writeFileSync,readFileSync,rmSync,existsSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';import {spawnSync} from 'node:child_process';
const run=args=>spawnSync(process.execPath,['dist/cli.js',...args],{encoding:'utf8'});
test('CLI never overwrites input config, existing reports, template exports or symlink destinations',()=>{
 const dir=mkdtempSync(join(tmpdir(),'idoc-output-'));
 try{
  const input=join(dir,'input');cpSync('examples/clean-exports',input,{recursive:true});
  const config=join(input,'config.json');writeFileSync(config,'{"preserve":42}');
  const before=readFileSync(config,'utf8'), beforeControl=readFileSync(join(input,'edidc.csv'),'utf8');
  const report=(name,out=input,more=[])=>run(['analyze',input,'--out',out,'--name',name,'--as-of','2026-12-30T09:00:00Z',...more]);
  assert.equal(report('config').status,64);
  assert.equal(readFileSync(config,'utf8'),before);
  assert.ok(!existsSync(join(input,'config.md')));
  assert.equal(run(['init',input]).status,64);
  assert.equal(readFileSync(join(input,'edidc.csv'),'utf8'),beforeControl);
  assert.equal(report('../escaped').status,64);
  assert.ok(!existsSync(join(dir,'escaped.json')));
  const out=join(dir,'out');
  assert.equal(report('valid',out).status,0);
  const original=readFileSync(join(out,'valid.json'),'utf8');
  assert.equal(report('valid',out).status,64);
  assert.equal(readFileSync(join(out,'valid.json'),'utf8'),original);
  symlinkSync(config,join(out,'link.json'));
  assert.equal(report('link',out).status,64);
  assert.equal(readFileSync(config,'utf8'),before);
  assert.ok(!existsSync(join(out,'link.md')));
  rmSync(join(input,'edids.csv'));
  assert.equal(report('strict',out,['--fail-on','critical']).status,1);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
