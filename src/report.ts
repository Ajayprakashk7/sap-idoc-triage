import { STATUS_TABLE } from "./status.js";
import type { Analysis } from "./types.js";

// Each template interpolates only escaped data. Static markup lives in the
// template literals, so no caller-provided field is ever considered markup.
const hesc=(value:unknown)=>String(value).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
const mdesc=(value:unknown)=>String(value).replace(/[\r\n\u0000-\u001f\u007f]/g," ").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/`/g,"&#96;").replace(/[\\|*_[\]#!]/g,"\\$&");
const md=(parts:TemplateStringsArray,...values:unknown[])=>parts.reduce((out,part,i)=>out+part+(i<values.length?mdesc(values[i]):""),"");
class HtmlFragment { constructor(readonly text:string){} }
const html=(parts:TemplateStringsArray,...values:unknown[])=>new HtmlFragment(parts.reduce((out,part,i)=>out+part+(i<values.length?(values[i] instanceof HtmlFragment?(values[i] as HtmlFragment).text:hesc(values[i])):""),""));
const concatHtml=(fragments:HtmlFragment[])=>new HtmlFragment(fragments.map(f=>f.text).join("\n"));
const age = (h: number | null) => (h == null ? "?" : h >= 48 ? `${h}h (${(h / 24).toFixed(1)}d)` : `${h}h`);

export function renderMarkdown(a: Analysis): string {
  const s = a.summary;
  const lines: string[] = [
    md`# SAP IDoc Triage Report`, "",
    md`- Tool: sap-idoc-triage ${a.version} (offline; never connects to SAP, never reprocesses)`,
    md`- As of: ${a.asOf}`,
    md`- **Verdict: ${a.verdict}**${a.degraded ? " (incomplete evidence)" : ""}`,
    md`- IDocs: ${s.total} (${s.inbound} inbound, ${s.outbound} outbound) · open ${s.open} · errors ${s.errors} (${s.errorRatePct}%) · posted ${s.posted} · final/edited ${s.finalOrEdited} · unknown status ${s.unknownStatus}`,
    md`- Clusters: ${s.clusters} · SLA breaches: ${s.slaBreaches} · stuck in collect/ready: ${s.stuckCollect} · duplicate-posting risks: ${s.duplicateRisks} · oldest open: ${age(s.oldestOpenAgeHours)}`,
    "",
  ];
  if(a.privacyMode==="pseudonymised")lines.push("> Pseudonymised report: signatures and source text withheld. Retained evidence identifiers, counts and hashes may still be sensitive. Review before sharing.","");
  if (a.warnings.length) lines.push("## Warnings", "", ...a.warnings.map((w) => md`- ${w}`), "");
  lines.push("## Root-cause clusters (ranked)", "",
    "| # | Dir | Message | Status | Category | Count | Oldest | SLA | Breaches | Retry safety | Owner | Signature |",
    "|---|---|---|---|---|---:|---|---:|---:|---|---|---|");
  for (const c of a.clusters) {
    lines.push(md`| ${c.id} | ${c.direction} | ${c.mestyp}${c.critical ? " *" : ""} | ${c.status} ${c.statusLabel} | ${c.category} | ${c.count} | ${age(c.oldestAgeHours)} | ${c.slaHours}h | ${c.breachCount} | ${c.retrySafety} | ${c.owner} | ${c.signature} |`);
  }
  lines.push("", "\\* business-critical message type.", "");
  for (const c of a.clusters) {
    lines.push(md`### ${c.id} — ${c.direction} ${c.mestyp} status ${c.status} (${c.count})`, "",
      md`- Signature: ${c.signature}`,
      ...(c.exampleText ? [md`- Example: "${c.exampleText}"`] : []),
      md`- Partners: ${c.partners.join(", ") || "(none)"} · oldest ${c.oldestAt || "?"} · newest ${c.newestAt || "?"}`,
      md`- Retry safety: **${c.retrySafety}** — ${c.retryReason}`,
      md`- Action (${c.owner}): ${c.action}`,
      ...(c.duplicateRiskDocnums.length ? [md`- Duplicate-risk DOCNUMs: ${c.duplicateRiskDocnums.join(", ")}`] : []),
      md`- DOCNUMs: ${c.docnums.slice(0, 20).join(", ")}${c.docnums.length > 20 ? ` … (+${c.docnums.length - 20} in JSON)` : ""}`, "");
  }
  lines.push("## Aging of open IDocs", "", "| Bucket | Count |", "|---|---:|",
    ...a.agingBuckets.map((b) => md`| ${b.bucket} | ${b.count} |`), "");
  lines.push("## SLA breaches", "");
  if (!a.slaBreaches.length) lines.push("None.", "");
  else {
    lines.push("| DOCNUM | Message | Dir | Status | Partner | Created | Age | SLA | Cluster |", "|---|---|---|---|---|---|---:|---:|---|");
    for (const b of a.slaBreaches.slice(0, 50)) lines.push(md`| ${b.docnum} | ${b.mestyp} | ${b.direction} | ${b.status} | ${b.partner} | ${b.createdAt} | ${age(b.ageHours)} | ${b.slaHours}h | ${b.clusterId} |`);
    if (a.slaBreaches.length > 50) lines.push("", md`…and ${a.slaBreaches.length - 50} more in JSON.`);
    lines.push("");
  }
  lines.push("## Stuck in collect/ready (30/64)", "");
  if (!a.stuckCollect.length) lines.push("None.", "");
  else for (const t of a.stuckCollect) lines.push(md`- ${t.docnum} ${t.mestyp} status ${t.status} partner ${t.partner} age ${age(t.ageHours)} profile=${t.profileMode} — ${t.note}`);
  lines.push("", "## Duplicate-posting risks", "");
  if (!a.duplicateRisks.length) lines.push("None detected (needs a reference column; see README).", "");
  else for (const d of a.duplicateRisks) lines.push(md`- ${d.mestyp} partner ${d.partner} ${d.referenceField}=${d.reference}: ${d.postedDocnums.length? "observed posting/dispatch evidence in "+d.postedDocnums.join(", "):"reference shared across IDocs (not proof of duplicate posting)"}; do not reprocess ${d.riskDocnums.join(", ")} without functional confirmation. Related DOCNUMs: ${(d.relatedDocnums??[...new Set([...d.postedDocnums,...d.riskDocnums])]).join(", ")}.`);
  lines.push("", "## Error rate by partner", "", "| Partner | Total | Errors | Error % |", "|---|---:|---:|---:|",
    ...a.errorRateByPartner.map((r) => md`| ${r.key} | ${r.total} | ${r.errors} | ${r.errorRatePct}% |`),
    "", "## Error rate by message type", "", "| Message | Total | Errors | Error % |", "|---|---:|---:|---:|",
    ...a.errorRateByMessageType.map((r) => md`| ${r.key} | ${r.total} | ${r.errors} | ${r.errorRatePct}% |`), "");
  lines.push("## Partner follow-up actions (who fixes what)", "");
  if (!a.actions.length) lines.push("None.", "");
  else for (const x of a.actions) lines.push(md`- **${x.owner}** (${x.count} IDocs, clusters ${x.clusters.join(", ")}): ${x.action}`);
  lines.push("", "## BD87 reprocess batch plan (plan only)", "", md`> ${a.batchPlan.note}`, "",
    md`Batch size: ${a.batchPlan.batchSize}. Ordered by cluster rank; SAFE-REPROCESS clusters only.`, "");
  if (!a.batchPlan.batches.length) lines.push("No safe-to-reprocess batches.", "");
  else for (const b of a.batchPlan.batches) lines.push(md`- Batch ${b.batch} [${b.clusterId} ${b.mestyp}/${b.status}] ${b.docnums.length} IDoc(s): ${b.docnums.join(", ")} — ${b.note}`);
  lines.push("", "### Excluded from the plan", "");
  if (!a.batchPlan.exclusions.length) lines.push("Nothing excluded.", "");
  else for (const e of a.batchPlan.exclusions) lines.push(md`- [${e.clusterId} ${e.mestyp}/${e.status}] ${e.count} IDoc(s) ${e.retrySafety} — ${e.reason}`);
  if (a.diff) {
    lines.push("", "## Snapshot diff vs previous export", "",
      md`- New clusters: ${a.diff.newClusters.length}`, ...a.diff.newClusters.map((d) => md`  - ${d.key} (${d.count})`),
      md`- Resolved clusters: ${a.diff.resolvedClusters.length}`, ...a.diff.resolvedClusters.map((d) => md`  - ${d.key} (was ${d.count})`),
      md`- Persisting clusters: ${a.diff.persistingClusters.length}`,
      ...a.diff.persistingClusters.map((d) => md`  - ${d.key}: ${d.previousCount} -> ${d.currentCount} (${d.delta >= 0 ? "+" : ""}${d.delta})`));
  }
  lines.push("", "## Inputs (SHA-256)", "", "| File | Rows | SHA-256 |", "|---|---:|---|",
    ...a.inputs.map((f) => md`| ${f.name} | ${f.rows} | ${f.sha256} |`),
    "", "## Status catalogue used", "",
    "| Dir | Status | Label | Category | Default retry safety |", "|---|---|---|---|---|",
    ...STATUS_TABLE.map((t) => md`| ${t.direction} | ${t.code} | ${t.label} | ${t.category} | ${t.retrySafety} |`),
    "", "_Retry safety is a conservative triage default. Confirm duplicates and predecessor state in WE02/BD87 before any manual reprocessing._", "");
  return lines.join("\n");
}

export function renderHtml(a: Analysis): string {
  const s=a.summary;
  const rows=concatHtml(a.clusters.map(c=>html`<tr><td>${c.id}</td><td>${c.direction}</td><td>${c.mestyp}</td><td>${c.status} ${c.statusLabel}</td><td>${c.category}</td><td>${c.count}</td><td>${age(c.oldestAgeHours)}</td><td>${c.breachCount}</td><td>${c.retrySafety}</td><td>${c.owner}</td><td>${c.signature}</td></tr>`));
  const list=(items:HtmlFragment[])=>items.length?html`<ul>${concatHtml(items.map(i=>html`<li>${i}</li>`))}</ul>`:html`<p>None.</p>`;
  return html`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>SAP IDoc Triage — ${a.verdict}</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<style>body{font-family:system-ui,sans-serif;margin:2rem;max-width:1100px}table{border-collapse:collapse;width:100%;font-size:.9em}th,td{border:1px solid #ccc;padding:.35rem .5rem;text-align:left}.verdict{font-size:1.4em;font-weight:700}code{word-break:break-all}</style></head>
<body><h1>SAP IDoc Triage Report</h1>
<p class="verdict">Verdict: ${a.verdict}${a.degraded?" (incomplete evidence)":""}</p>
<p>As of ${a.asOf} · sap-idoc-triage ${a.version} · offline, never connects to SAP, never reprocesses.</p>
<p>IDocs ${s.total} (${s.inbound} in / ${s.outbound} out) · open ${s.open} · errors ${s.errors} (${s.errorRatePct}%) · posted ${s.posted} · clusters ${s.clusters} · SLA breaches ${s.slaBreaches} · stuck ${s.stuckCollect} · duplicate risks ${s.duplicateRisks} · oldest open ${age(s.oldestOpenAgeHours)}</p>
${a.warnings.length?html`<h2>Warnings</h2>${list(a.warnings.map(w=>html`${w}`))}`:""}
${a.privacyMode==="pseudonymised"?html`<p>Pseudonymised report: signatures and source text withheld. Retained evidence identifiers, counts and hashes may still be sensitive. Review before sharing.</p>`:""}
<h2>Root-cause clusters (ranked)</h2>
<table><tr><th>#</th><th>Dir</th><th>Message</th><th>Status</th><th>Category</th><th>Count</th><th>Oldest</th><th>Breaches</th><th>Retry safety</th><th>Owner</th><th>Signature</th></tr>
${rows}</table>
<h2>Aging of open IDocs</h2>${list(a.agingBuckets.map(b=>html`${b.bucket}: ${b.count}`))}
<h2>SLA breaches</h2>${list(a.slaBreaches.slice(0,50).map(b=>html`${b.docnum} ${b.mestyp}/${b.status} partner ${b.partner} age ${age(b.ageHours)} (SLA ${b.slaHours}h) [${b.clusterId}]`))}
<h2>Stuck in collect/ready</h2>${list(a.stuckCollect.map(t=>html`${t.docnum} ${t.mestyp}/${t.status} partner ${t.partner} age ${age(t.ageHours)} profile=${t.profileMode} — ${t.note}`))}
<h2>Duplicate-posting risks</h2>${list(a.duplicateRisks.map(d=>html`${d.mestyp} partner ${d.partner} ${d.referenceField}=${d.reference}: ${d.postedDocnums.length?"observed posting/dispatch evidence "+d.postedDocnums.join(", "):"reference shared across IDocs; confirm business identity"}; risk ${d.riskDocnums.join(", ")}; related ${(d.relatedDocnums??[...new Set([...d.postedDocnums,...d.riskDocnums])]).join(", ")}`))}
<h2>Actions (who fixes what)</h2>${list(a.actions.map(x=>html`<b>${x.owner}</b> (${x.count}, ${x.clusters.join(", ")}): ${x.action}`))}
<h2>BD87 reprocess batch plan (plan only)</h2><p>${a.batchPlan.note}</p>
${list(a.batchPlan.batches.map(b=>html`Batch ${b.batch} [${b.clusterId} ${b.mestyp}/${b.status}] ${b.docnums.length}: ${b.docnums.join(", ")}`))}
<h3>Excluded</h3>${list(a.batchPlan.exclusions.map(e=>html`[${e.clusterId} ${e.mestyp}/${e.status}] ${e.count} ${e.retrySafety} — ${e.reason}`))}
${a.diff?html`<h2>Snapshot diff</h2><p>New ${a.diff.newClusters.length} · resolved ${a.diff.resolvedClusters.length} · persisting ${a.diff.persistingClusters.length}</p>${list(a.diff.persistingClusters.map(d=>html`${d.key}: ${d.previousCount} → ${d.currentCount}`))}`:""}
<h2>Inputs (SHA-256)</h2>${list(a.inputs.map(f=>html`${f.name} (${f.rows} rows) <code>${f.sha256}</code>`))}
</body></html>
`.text;
}
