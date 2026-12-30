#!/usr/bin/env node
import { mkdirSync, writeFileSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { anonymiseAnalysis } from "./anonymise.js";
import { parseSapDateTime } from "./csv.js";
import { analyze, TOOL_VERSION } from "./engine.js";
import { loadDataset, SCHEMAS } from "./loader.js";
import { renderHtml, renderMarkdown } from "./report.js";
import { STATUS_TABLE } from "./status.js";

const HELP = `sap-idoc-triage ${TOOL_VERSION} — offline IDoc error triage from EDIDC/EDIDS exports

Usage:
  sap-idoc-triage analyze <export-dir> [options]
  sap-idoc-triage init <dir>       write template exports + config
  sap-idoc-triage schemas          print export schemas
  sap-idoc-triage statuses         print the status / retry-safety catalogue

analyze options:
  --out <dir>          report directory (default: current directory)
  --name <base>        new report base name (default: idoc-triage-report; never overwrites)
  --as-of <datetime>   ageing reference, e.g. 2026-12-30T09:00:00Z (default: config asOf, else now)
  --previous <dir>     previous export folder for snapshot diff (new/resolved/persisting)
  --anonymise          hash partners/users stably in reports (PARTNER-<sha256[:8]>)
  --batch-size <n>     max IDocs per planned BD87 batch (default: config or 100)
  --fail-on <mode>     attention (default) | critical | never
                       exit 2 = CRITICAL-BACKLOG, 1 = ATTENTION/INCOMPLETE gate, 0 = pass, 64 = usage error

Offline and read-only. Never connects to SAP; never reprocesses anything.
The BD87 batch plan is a plan for a human, not an execution.`;

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

/** Reject all collisions before writing. O_EXCL prevents overwriting even
 * when a destination appears between preflight and publication. */
function writeNewFiles(dir:string,files:Record<string,string>):void{
  for(const name of Object.keys(files)){
    try{lstatSync(join(dir,name));throw new Error("Output already exists; choose a new directory/name");}
    catch(err){if((err as NodeJS.ErrnoException).code!=="ENOENT")throw err;}
  }
  for(const [name,content] of Object.entries(files))writeFileSync(join(dir,name),content,{flag:"wx",mode:0o600});
}
function init(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const files: Record<string, string> = {
    "edidc.csv": "DOCNUM,DIRECT,STATUS,MESTYP,IDOCTP,SNDPRN,RCVPRN,SNDPOR,RCVPOR,CREDAT,CRETIM,EXTERNAL_REFERENCE\n",
    "edids.csv": "DOCNUM,STATUS,STATXT,STACOD,LOGDAT,LOGTIM,UNAME\n",
    "partner-profiles.csv": "partner,messageType,direction,processCode,mode\n",
    "config.json": JSON.stringify({
      slaHours: { ORDERS: 24, DESADV: 24, INVOIC: 48 }, defaultSlaHours: 72,
      stuckCollectHours: 4, batchSize: 100,
    }, null, 2) + "\n",
  };
  writeNewFiles(dir,files);
  console.log(`Templates written to ${dir}. Fill from SE16/WE02 exports — see README. Fictionalise before sharing.`);
}

export function exitCodeFor(verdict: string, failOn: string): number {
  if (failOn === "never") return 0;
  if (verdict === "CRITICAL-BACKLOG") return 2;
  if (verdict === "INCOMPLETE") return 1;
  if (failOn === "critical") return 0;
  return verdict === "HEALTHY" ? 0 : 1;
}

function main(argv: string[]): number {
  const [command, ...rest] = argv;
  if (!command || command === "--help" || command === "-h") { console.log(HELP); return 0; }
  if (command === "--version" || command === "-v") { console.log(TOOL_VERSION); return 0; }
  if (command === "schemas") { console.log(SCHEMAS); return 0; }
  if (command === "statuses") {
    for (const s of STATUS_TABLE) console.log(`${s.direction.padEnd(8)} ${s.code}  ${s.category.padEnd(17)} ${s.retrySafety.padEnd(18)} ${s.label}`);
    return 0;
  }
  if (command === "init") {
    if (!rest[0]) { console.error("init needs a directory"); return 64; }
    init(rest[0]); return 0;
  }
  if (command !== "analyze") { console.error(`unknown command: ${command}\n\n${HELP}`); return 64; }
  const dir = rest.find((a) => !a.startsWith("--") && rest[rest.indexOf(a) - 1]?.startsWith("--") !== true);
  if (!dir) { console.error("analyze needs an export directory\n\n" + HELP); return 64; }
  const failOn = flag(rest, "--fail-on") ?? "attention";
  if (!["attention", "critical", "never"].includes(failOn)) { console.error(`bad --fail-on: ${failOn}`); return 64; }
  const ds = loadDataset(dir);
  const asOfRaw = flag(rest, "--as-of") ?? ds.config.asOf;
  const asOfMs = asOfRaw ? parseSapDateTime(asOfRaw) : Date.now();
  if (Number.isNaN(asOfMs)) { console.error(`unparseable --as-of: ${asOfRaw}`); return 64; }
  const batchRaw = flag(rest, "--batch-size");
  if (batchRaw) {
    const n = Number(batchRaw);
    if (!Number.isInteger(n) || n < 1) { console.error(`bad --batch-size: ${batchRaw}`); return 64; }
    ds.config.batchSize = n;
  }
  const previousPath = flag(rest, "--previous");
  const previous = previousPath ? loadDataset(previousPath) : undefined;
  let analysis = analyze(ds, asOfMs, previous);
  if (rest.includes("--anonymise")) analysis = anonymiseAnalysis(analysis, ds, previous);
  const out = flag(rest, "--out") ?? ".";
  const name = flag(rest, "--name") ?? "idoc-triage-report";
  if(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name))throw new Error("Invalid report base name; choose a plain filename");
  mkdirSync(out,{recursive:true});
  writeNewFiles(out,{[`${name}.md`]:renderMarkdown(analysis),[`${name}.html`]:renderHtml(analysis),[`${name}.json`]:JSON.stringify(analysis,null,2)+"\n"});
  const s = analysis.summary;
  console.log(`Verdict: ${analysis.verdict}${analysis.degraded ? " (incomplete evidence)" : ""} — ${s.total} IDocs, ${s.open} open, ${s.errors} errors, ${s.clusters} clusters, ${s.slaBreaches} SLA breaches, ${s.stuckCollect} stuck, ${s.duplicateRisks} duplicate risks.`);
  for (const c of analysis.clusters.slice(0, 5)) {
    console.log(`  ${c.id} ${c.direction} ${c.mestyp}/${c.status} x${c.count} ${c.retrySafety} — ${c.signature}`);
  }
  console.log(`Reports: ${join(out, name)}.md/.html/.json`);
  return exitCodeFor(analysis.verdict, failOn);
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error?error.message:"Analysis failed");
  process.exitCode = 64;
}
