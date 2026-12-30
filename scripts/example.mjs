import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
const out=mkdtempSync(join(tmpdir(),'idoc-example-'));
const r=spawnSync(process.execPath,['dist/cli.js','analyze','examples/sample-exports','--previous','examples/previous-exports','--as-of','2026-12-30T09:00:00Z','--out',out,'--name','sample-report','--fail-on','never'],{stdio:'inherit'});
process.exitCode=r.status??1;
