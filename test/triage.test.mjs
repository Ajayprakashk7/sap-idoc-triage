import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  analyze, anonymiseAnalysis, businessAgeHours, loadDataset, normalizeSignature,
  parseCsv, parseSapDateTime, pseudonym, renderHtml, renderMarkdown, statusInfo,
} from "../dist/index.js";

const AS_OF = Date.UTC(2026, 11, 30, 9, 0, 0);
const HEAD_C = "DOCNUM,DIRECT,STATUS,MESTYP,IDOCTP,SNDPRN,RCVPRN,SNDPOR,RCVPOR,CREDAT,CRETIM,EXTERNAL_REFERENCE";
const HEAD_S = "DOCNUM,STATUS,STATXT,STACOD,LOGDAT,LOGTIM,UNAME";
function dataset(idocs, statuses, config = {}, partners = null) {
  const dir = mkdtempSync(join(tmpdir(), "idoc-triage-"));
  writeFileSync(join(dir, "edidc.csv"), [HEAD_C, ...idocs].join("\n") + "\n");
  if (statuses) writeFileSync(join(dir, "edids.csv"), [HEAD_S, ...statuses].join("\n") + "\n");
  if (partners) writeFileSync(join(dir, "partner-profiles.csv"), ["partner,messageType,direction,processCode,mode", ...partners].join("\n") + "\n");
  writeFileSync(join(dir, "config.json"), JSON.stringify(config));
  return loadDataset(dir);
}
const row = (doc, direct, status, mestyp, partner, date, ref = "") =>
  direct === 2
    ? `${doc},2,${status},${mestyp},X01,${partner},SAPPRD,EDI,SAP,${date},080000,${ref}`
    : `${doc},1,${status},${mestyp},X01,SAPPRD,${partner},SAP,EDI,${date},080000,${ref}`;
const st = (doc, status, text, date = "20261229") => `${doc},${status},"${text}",,${date},080000,TESTUSER`;

test("status semantics: inbound core codes", () => {
  assert.equal(statusInfo("inbound", "51").category, "application-error");
  assert.equal(statusInfo("inbound", "64").category, "ready");
  assert.equal(statusInfo("inbound", "53").category, "posted");
  assert.equal(statusInfo("inbound", "68").category, "final");
  assert.equal(statusInfo("inbound", "69").category, "edited");
  assert.equal(statusInfo("inbound", "70").category, "edited");
  assert.equal(statusInfo("inbound", "56").category, "ale-error");
  assert.equal(statusInfo("inbound", "66").category, "collect");
});
test("status semantics: outbound core codes", () => {
  assert.equal(statusInfo("outbound", "30").category, "collect");
  assert.equal(statusInfo("outbound", "29").category, "ale-error");
  assert.equal(statusInfo("outbound", "02").category, "port-error");
  assert.equal(statusInfo("outbound", "12").category, "posted");
  assert.equal(statusInfo("outbound", "01").category, "ready");
  assert.equal(statusInfo("outbound", "26").category, "application-error");
});
test("unknown status is flagged, never guessed", () => {
  assert.equal(statusInfo("inbound", "99"), null);
  const ds = dataset([row("1", 2, "99", "ORDERS", "CUST-1", "20261229")], [st("1", "99", "custom")]);
  const a = analyze(ds, AS_OF);
  assert.equal(a.summary.unknownStatus, 1);
  assert.equal(a.clusters[0].retrySafety, "UNKNOWN");
  assert.ok(a.warnings.some((w) => w.includes("never guessed")));
});
test("signature normalization strips quoted values, numbers, ids, dates", () => {
  const a = normalizeSignature("Material 'MAT-991' does not exist in plant 1000 on 2026-12-01");
  const b = normalizeSignature("Material 'MAT-123' does not exist in plant 2000 on 2026-12-29");
  assert.equal(a, b);
  assert.ok(!a.includes("991") && !a.includes("1000"));
  assert.equal(normalizeSignature("Order 4500012345 blocked"), normalizeSignature("Order 4500099999 blocked"));
});
test("clustering groups same root cause, splits different causes", () => {
  const ds = dataset(
    [row("1", 2, "51", "ORDERS", "CUST-1", "20261229"), row("2", 2, "51", "ORDERS", "CUST-1", "20261229"),
     row("3", 2, "51", "ORDERS", "CUST-1", "20261229")],
    [st("1", "51", "Material 'A-1' missing"), st("2", "51", "Material 'B-2' missing"), st("3", "51", "Customer 'C-9' blocked")]);
  const a = analyze(ds, AS_OF);
  assert.equal(a.clusters.length, 2);
  assert.equal(a.clusters[0].count, 2);
});
test("retry-safety rules per status", () => {
  const cases = [["64", 2, "SAFE-REPROCESS"], ["51", 2, "FIX-DATA-FIRST"], ["56", 2, "FIX-CONFIG-FIRST"],
    ["53", 2, "DO-NOT-REPROCESS"], ["68", 2, "DO-NOT-REPROCESS"], ["30", 1, "SAFE-REPROCESS"],
    ["29", 1, "FIX-CONFIG-FIRST"], ["02", 1, "SAFE-REPROCESS"]];
  for (const [status, direct, expected] of cases) {
    const ds = dataset([row("1", direct, status, "ORDERS", "P-1", "20261230")], [st("1", status, "x", "20261230")]);
    assert.equal(analyze(ds, AS_OF).clusters[0].retrySafety, expected, status);
  }
});
test("duplicate-posting risk: same reference posted + error", () => {
  const ds = dataset(
    [row("1", 2, "53", "ORDERS", "CUST-1", "20261229", "PO-9"), row("2", 2, "51", "ORDERS", "CUST-1", "20261229", "PO-9"),
     row("3", 2, "51", "ORDERS", "CUST-1", "20261229", "PO-10")],
    [st("1", "53", "posted"), st("2", "51", "already exists"), st("3", "51", "already exists")]);
  const a = analyze(ds, AS_OF);
  assert.equal(a.duplicateRisks.length, 1);
  assert.deepEqual(a.duplicateRisks[0].riskDocnums, ["2"]);
  assert.ok(a.batchPlan.exclusions.some((e) => e.docnums.includes("2")));
});
test("no duplicate risk without a reference column value", () => {
  const ds = dataset([row("1", 2, "53", "ORDERS", "CUST-1", "20261229"), row("2", 2, "51", "ORDERS", "CUST-1", "20261229")],
    [st("1", "53", "posted"), st("2", "51", "err")]);
  assert.equal(analyze(ds, AS_OF).duplicateRisks.length, 0);
});
test("aging buckets and SLA breach by message type", () => {
  const ds = dataset(
    [row("1", 2, "51", "ORDERS", "CUST-1", "20261220"), row("2", 2, "51", "ORDERS", "CUST-1", "20261230")],
    [st("1", "51", "err"), st("2", "51", "err", "20261230")], { slaHours: { ORDERS: 24 } });
  const a = analyze(ds, AS_OF);
  assert.equal(a.slaBreaches.length, 1);
  assert.equal(a.slaBreaches[0].docnum, "1");
  assert.equal(a.agingBuckets.find((b) => b.bucket === ">7d").count, 1);
  assert.equal(a.verdict, "CRITICAL-BACKLOG"); // critical type breaching SLA
});
test("stuck collect detection with partner profile mode", () => {
  const ds = dataset([row("1", 1, "30", "INVOIC", "CUST-1", "20261227"), row("2", 1, "30", "INVOIC", "CUST-1", "20261230")],
    [st("1", "30", "ready"), st("2", "30", "ready", "20261230")], { stuckCollectHours: 4 },
    ["CUST-1,INVOIC,outbound,,collect"]);
  const a = analyze(ds, AS_OF);
  assert.equal(a.stuckCollect.length, 1);
  assert.equal(a.stuckCollect[0].profileMode, "collect");
  assert.match(a.stuckCollect[0].note, /collect/i);
});
test("batch plan: safe only, chunked by batch size, exclusions reasoned", () => {
  const idocs = [], sts = [];
  for (let i = 1; i <= 5; i++) { idocs.push(row(String(i), 2, "64", "DESADV", "SUPP-1", "20261229")); sts.push(st(String(i), "64", "ready")); }
  idocs.push(row("9", 2, "51", "ORDERS", "CUST-1", "20261229")); sts.push(st("9", "51", "data err"));
  const a = analyze(dataset(idocs, sts, { batchSize: 2 }), AS_OF);
  assert.deepEqual(a.batchPlan.batches.map((b) => b.docnums.length), [2, 2, 1]);
  assert.ok(a.batchPlan.exclusions.some((e) => e.docnums.includes("9") && e.retrySafety === "FIX-DATA-FIRST"));
  assert.match(a.batchPlan.note, /PLAN ONLY/);
});
test("diff mode: new, resolved, persisting clusters", () => {
  const prev = dataset([row("1", 2, "51", "ORDERS", "C-1", "20261229"), row("2", 1, "05", "INVOIC", "C-1", "20261229")],
    [st("1", "51", "Material missing"), st("2", "05", "Translation error")]);
  const cur = dataset([row("3", 2, "51", "ORDERS", "C-1", "20261229"), row("4", 2, "51", "ORDERS", "C-1", "20261229"),
    row("5", 2, "64", "DESADV", "S-1", "20261229")],
    [st("3", "51", "Material missing"), st("4", "51", "Material missing"), st("5", "64", "ready")]);
  const a = analyze(cur, AS_OF, prev);
  assert.equal(a.diff.newClusters.length, 1);
  assert.equal(a.diff.resolvedClusters.length, 1);
  assert.equal(a.diff.persistingClusters[0].delta, 1);
});
test("missing EDIDS = degraded INCOMPLETE, clusters still produced", () => {
  const ds = dataset([row("1", 2, "51", "ORDERS", "C-1", "20261229")], null);
  const a = analyze(ds, AS_OF);
  assert.equal(a.degraded, true);
  assert.equal(a.verdict, "INCOMPLETE");
  assert.equal(a.clusters[0].signature, "(no status text)");
});
test("clean backlog is HEALTHY; fresh ready/collect do not alarm", () => {
  const ds = dataset([row("1", 2, "53", "ORDERS", "C-1", "20261230"), row("2", 2, "64", "ORDERS", "C-1", "20261230")],
    [st("1", "53", "posted", "20261230"), st("2", "64", "ready", "20261230")]);
  assert.equal(analyze(ds, AS_OF).verdict, "HEALTHY");
});
test("error rates by partner and message type", () => {
  const ds = dataset([row("1", 2, "51", "ORDERS", "C-1", "20261229"), row("2", 2, "53", "ORDERS", "C-1", "20261229"),
    row("3", 2, "53", "DESADV", "S-1", "20261229")],
    [st("1", "51", "e"), st("2", "53", "p"), st("3", "53", "p")]);
  const a = analyze(ds, AS_OF);
  assert.equal(a.errorRateByPartner.find((r) => r.key === "C-1").errorRatePct, 50);
  assert.equal(a.errorRateByMessageType.find((r) => r.key === "DESADV").errorRatePct, 0);
});
test("anonymiser hashes partners/users stably and removes raw values", () => {
  const ds = dataset([row("1", 2, "51", "ORDERS", "CUST-SECRET-1", "20261229")],
    [st("1", "51", "Partner CUST-SECRET-1 blocked")]);
  const a = anonymiseAnalysis(analyze(ds, AS_OF), ds);
  const text = JSON.stringify(a);
  assert.ok(!text.includes("CUST-SECRET-1"));
  assert.ok(text.includes(pseudonym("PARTNER", "CUST-SECRET-1")));
  assert.equal(pseudonym("PARTNER", "X"), pseudonym("PARTNER", "X"));
});
test("CSV parser: semicolon ALV, BOM, CRLF, quoted delimiters", () => {
  const rows = parseCsv("\uFEFFDOCNUM;STATXT\r\n1;\"a;b\"\r\n2;plain\r\n");
  assert.equal(rows.length, 2);
  assert.equal(rows[0].STATXT, "a;b");
  assert.equal(parseCsv("A\tB\n1\t2\n")[0].B, "2");
});
test("SAP date/time parsing", () => {
  assert.equal(parseSapDateTime("20261230", "090000"), AS_OF);
  assert.equal(parseSapDateTime("2026-12-30T09:00:00Z"), AS_OF);
  assert.ok(Number.isNaN(parseSapDateTime("")));
});
test("business calendar excludes weekends", () => {
  // Fri 2026-12-25 09:00 -> Mon 2026-12-28 09:00 UTC = 24 business hours (Sat/Sun excluded)
  const h = businessAgeHours(Date.UTC(2026, 11, 25, 9), Date.UTC(2026, 11, 28, 9));
  assert.equal(h, 24);
});
test("reports render verdict, clusters, hashes; HTML escapes", () => {
  const ds = dataset([row("1", 2, "51", "ORDERS", "C-1", "20261229")], [st("1", "51", "<script>alert(1)</script>")]);
  const a = analyze(ds, AS_OF);
  assert.match(renderMarkdown(a), /Verdict: ATTENTION/);
  assert.match(renderMarkdown(a), /SHA-256/);
  assert.ok(!renderHtml(a).includes("<script>alert"));
  assert.equal(a.inputs.length, 3);
  assert.match(a.inputs[0].sha256, /^[0-9a-f]{64}$/);
});
test("sample fixture is CRITICAL-BACKLOG with duplicate + stuck; clean is HEALTHY", () => {
  const sample = analyze(loadDataset("examples/sample-exports"), AS_OF, loadDataset("examples/previous-exports"));
  assert.equal(sample.verdict, "CRITICAL-BACKLOG");
  assert.ok(sample.duplicateRisks.length >= 1);
  assert.ok(sample.stuckCollect.length >= 10);
  assert.ok(sample.clusters.some((c) => c.mestyp === "ORDERS" && c.status === "51" && c.count === 8));
  assert.ok(sample.diff.resolvedClusters.length >= 1);
  assert.equal(analyze(loadDataset("examples/clean-exports"), AS_OF).verdict, "HEALTHY");
});
test("CLI exit codes: critical=2, healthy=0, never=0, usage=64", () => {
  const out = mkdtempSync(join(tmpdir(), "idoc-out-"));
  const run = (args) => spawnSync("node", ["dist/cli.js", ...args], { encoding: "utf8" });
  assert.equal(run(["analyze", "examples/sample-exports", "--as-of", "2026-12-30T09:00:00Z", "--out", out]).status, 2);
  assert.equal(run(["analyze", "examples/clean-exports", "--as-of", "2026-12-30T09:00:00Z", "--out", out, "--name", "clean"]).status, 0);
  assert.equal(run(["analyze", "examples/sample-exports", "--out", out, "--fail-on", "never", "--name", "never"]).status, 0);
  assert.equal(run(["analyze", "examples/sample-exports", "--out", out, "--fail-on", "critical", "--name", "critical"]).status, 2);
  assert.equal(run(["bogus"]).status, 64);
  const json = JSON.parse(readFileSync(join(out, "idoc-triage-report.json"), "utf8"));
  assert.equal(json.tool, "sap-idoc-triage");
});
test("CLI init + schemas + statuses", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "idoc-init-")), "tpl");
  execFileSync("node", ["dist/cli.js", "init", dir]);
  assert.match(readFileSync(join(dir, "edidc.csv"), "utf8"), /DOCNUM,DIRECT,STATUS/);
  assert.match(execFileSync("node", ["dist/cli.js", "schemas"], { encoding: "utf8" }), /EDIDC/);
  assert.match(execFileSync("node", ["dist/cli.js", "statuses"], { encoding: "utf8" }), /51/);
});

test('business hours partition exactly at midnight into weekends and holidays',()=>{
 assert.equal(businessAgeHours(Date.UTC(2026,11,25,23,30),Date.UTC(2026,11,26,0,30)),0.5);
 assert.equal(businessAgeHours(Date.UTC(2026,11,27,23,30),Date.UTC(2026,11,28,0,30)),0.5);
 assert.equal(businessAgeHours(Date.UTC(2026,11,28,23,30),Date.UTC(2026,11,29,0,30),[0,6],['2026-12-29']),0.5);
});
test('specific partner direction overrides fallback; contradictory exact modes remain unknown',()=>{
 const ds=dataset([row('1',2,'64','ORDERS','CUST-1','20261228')],[st('1','64','queued')],{},['CUST-1,ORDERS,unknown,X,collect','CUST-1,ORDERS,inbound,X,immediate']);
 assert.equal(analyze(ds,AS_OF).stuckCollect[0].profileMode,'immediate');ds.partners.push({...ds.partners[1],mode:'collect'});assert.equal(analyze(ds,AS_OF).stuckCollect[0].profileMode,'unknown');
});
test('large single cluster with distinct references keeps exact advisory batches without duplicate or skipped IDs',()=>{
 const ds=dataset([row('1',2,'64','ORDERS','CUST-1','20261230','PO-FICTION')],[st('1','64','queued','20261230')]);
 ds.idocs=Array.from({length:5000},(_,i)=>({...ds.idocs[0],docnum:String(i+1),reference:'PO-FICTION-'+i,references:[{field:'EXTERNAL_REFERENCE',value:'PO-FICTION-'+i}]}));ds.statuses=ds.idocs.map(d=>({...ds.statuses[0],docnum:d.docnum,ms:d.createdMs}));const r=analyze(ds,AS_OF);assert.equal(r.summary.total,5000);assert.equal(r.clusters.length,1);const ids=r.batchPlan.batches.flatMap(b=>b.docnums);assert.equal(ids.length,5000);assert.equal(new Set(ids).size,5000);
});
