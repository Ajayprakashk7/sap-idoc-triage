import { STATUS_TABLE } from "./status.js";
import type { Analysis } from "./types.js";

const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
const hesc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const age = (h: number | null) => (h == null ? "?" : h >= 48 ? `${h}h (${(h / 24).toFixed(1)}d)` : `${h}h`);

export function renderMarkdown(a: Analysis): string {
  const s = a.summary;
  const lines: string[] = [
    `# SAP IDoc Triage Report`, "",
    `- Tool: sap-idoc-triage ${a.version} (offline; never connects to SAP, never reprocesses)`,
    `- As of: ${a.asOf}`,
    `- **Verdict: ${a.verdict}**${a.degraded ? " (degraded: no EDIDS export)" : ""}`,
    `- IDocs: ${s.total} (${s.inbound} inbound, ${s.outbound} outbound) · open ${s.open} · errors ${s.errors} (${s.errorRatePct}%) · posted ${s.posted} · final/edited ${s.finalOrEdited} · unknown status ${s.unknownStatus}`,
    `- Clusters: ${s.clusters} · SLA breaches: ${s.slaBreaches} · stuck in collect/ready: ${s.stuckCollect} · duplicate-posting risks: ${s.duplicateRisks} · oldest open: ${age(s.oldestOpenAgeHours)}`,
    "",
  ];
  if (a.warnings.length) lines.push("## Warnings", "", ...a.warnings.map((w) => `- ${w}`), "");
  lines.push("## Root-cause clusters (ranked)", "",
    "| # | Dir | Message | Status | Category | Count | Oldest | SLA | Breaches | Retry safety | Owner | Signature |",
    "|---|---|---|---|---|---:|---|---:|---:|---|---|---|");
  for (const c of a.clusters) {
    lines.push(`| ${c.id} | ${c.direction} | ${c.mestyp}${c.critical ? " *" : ""} | ${c.status} ${esc(c.statusLabel)} | ${c.category} | ${c.count} | ${age(c.oldestAgeHours)} | ${c.slaHours}h | ${c.breachCount} | ${c.retrySafety} | ${c.owner} | ${esc(c.signature)} |`);
  }
  lines.push("", "\\* business-critical message type.", "");
  for (const c of a.clusters) {
    lines.push(`### ${c.id} — ${c.direction} ${c.mestyp} status ${c.status} (${c.count})`, "",
      `- Signature: \`${c.signature}\``,
      ...(c.exampleText ? [`- Example: "${esc(c.exampleText)}"`] : []),
      `- Partners: ${c.partners.join(", ") || "(none)"} · oldest ${c.oldestAt || "?"} · newest ${c.newestAt || "?"}`,
      `- Retry safety: **${c.retrySafety}** — ${c.retryReason}`,
      `- Action (${c.owner}): ${c.action}`,
      ...(c.duplicateRiskDocnums.length ? [`- Duplicate-risk DOCNUMs: ${c.duplicateRiskDocnums.join(", ")}`] : []),
      `- DOCNUMs: ${c.docnums.slice(0, 20).join(", ")}${c.docnums.length > 20 ? ` … (+${c.docnums.length - 20} in JSON)` : ""}`, "");
  }
  lines.push("## Aging of open IDocs", "", "| Bucket | Count |", "|---|---:|",
    ...a.agingBuckets.map((b) => `| ${b.bucket} | ${b.count} |`), "");
  lines.push("## SLA breaches", "");
  if (!a.slaBreaches.length) lines.push("None.", "");
  else {
    lines.push("| DOCNUM | Message | Dir | Status | Partner | Created | Age | SLA | Cluster |", "|---|---|---|---|---|---|---:|---:|---|");
    for (const b of a.slaBreaches.slice(0, 50)) lines.push(`| ${b.docnum} | ${b.mestyp} | ${b.direction} | ${b.status} | ${esc(b.partner)} | ${b.createdAt} | ${age(b.ageHours)} | ${b.slaHours}h | ${b.clusterId} |`);
    if (a.slaBreaches.length > 50) lines.push("", `…and ${a.slaBreaches.length - 50} more in JSON.`);
    lines.push("");
  }
  lines.push("## Stuck in collect/ready (30/64)", "");
  if (!a.stuckCollect.length) lines.push("None.", "");
  else for (const t of a.stuckCollect) lines.push(`- ${t.docnum} ${t.mestyp} status ${t.status} partner ${t.partner} age ${age(t.ageHours)} profile=${t.profileMode} — ${t.note}`);
  lines.push("", "## Duplicate-posting risks", "");
  if (!a.duplicateRisks.length) lines.push("None detected (needs a reference column; see README).", "");
  else for (const d of a.duplicateRisks) lines.push(`- ${d.mestyp} partner ${d.partner} ${d.referenceField}=${d.reference}: ${d.postedDocnums.length? "observed posting/dispatch evidence in "+d.postedDocnums.join(", "):"reference shared across IDocs (not proof of duplicate posting)"}; do not reprocess ${d.riskDocnums.join(", ")} without functional confirmation. Related DOCNUMs: ${(d.relatedDocnums??[...new Set([...d.postedDocnums,...d.riskDocnums])]).join(", ")}.`);
  lines.push("", "## Error rate by partner", "", "| Partner | Total | Errors | Error % |", "|---|---:|---:|---:|",
    ...a.errorRateByPartner.map((r) => `| ${esc(r.key)} | ${r.total} | ${r.errors} | ${r.errorRatePct}% |`),
    "", "## Error rate by message type", "", "| Message | Total | Errors | Error % |", "|---|---:|---:|---:|",
    ...a.errorRateByMessageType.map((r) => `| ${esc(r.key)} | ${r.total} | ${r.errors} | ${r.errorRatePct}% |`), "");
  lines.push("## Partner follow-up actions (who fixes what)", "");
  if (!a.actions.length) lines.push("None.", "");
  else for (const x of a.actions) lines.push(`- **${x.owner}** (${x.count} IDocs, clusters ${x.clusters.join(", ")}): ${x.action}`);
  lines.push("", "## BD87 reprocess batch plan (plan only)", "", `> ${a.batchPlan.note}`, "",
    `Batch size: ${a.batchPlan.batchSize}. Ordered by cluster rank; SAFE-REPROCESS clusters only.`, "");
  if (!a.batchPlan.batches.length) lines.push("No safe-to-reprocess batches.", "");
  else for (const b of a.batchPlan.batches) lines.push(`- Batch ${b.batch} [${b.clusterId} ${b.mestyp}/${b.status}] ${b.docnums.length} IDoc(s): ${b.docnums.join(", ")} — ${b.note}`);
  lines.push("", "### Excluded from the plan", "");
  if (!a.batchPlan.exclusions.length) lines.push("Nothing excluded.", "");
  else for (const e of a.batchPlan.exclusions) lines.push(`- [${e.clusterId} ${e.mestyp}/${e.status}] ${e.count} IDoc(s) ${e.retrySafety} — ${e.reason}`);
  if (a.diff) {
    lines.push("", "## Snapshot diff vs previous export", "",
      `- New clusters: ${a.diff.newClusters.length}`, ...a.diff.newClusters.map((d) => `  - ${d.key} (${d.count})`),
      `- Resolved clusters: ${a.diff.resolvedClusters.length}`, ...a.diff.resolvedClusters.map((d) => `  - ${d.key} (was ${d.count})`),
      `- Persisting clusters: ${a.diff.persistingClusters.length}`,
      ...a.diff.persistingClusters.map((d) => `  - ${d.key}: ${d.previousCount} -> ${d.currentCount} (${d.delta >= 0 ? "+" : ""}${d.delta})`));
  }
  lines.push("", "## Inputs (SHA-256)", "", "| File | Rows | SHA-256 |", "|---|---:|---|",
    ...a.inputs.map((f) => `| ${f.name} | ${f.rows} | \`${f.sha256}\` |`),
    "", "## Status catalogue used", "",
    "| Dir | Status | Label | Category | Default retry safety |", "|---|---|---|---|---|",
    ...STATUS_TABLE.map((t) => `| ${t.direction} | ${t.code} | ${esc(t.label)} | ${t.category} | ${t.retrySafety} |`),
    "", "_Retry safety is a conservative triage default. Confirm duplicates and predecessor state in WE02/BD87 before any manual reprocessing._", "");
  return lines.join("\n");
}

export function renderHtml(a: Analysis): string {
  const s = a.summary;
  const rows = a.clusters.map((c) => `<tr><td>${c.id}</td><td>${c.direction}</td><td>${hesc(c.mestyp)}</td><td>${c.status} ${hesc(c.statusLabel)}</td><td>${c.category}</td><td>${c.count}</td><td>${age(c.oldestAgeHours)}</td><td>${c.breachCount}</td><td>${c.retrySafety}</td><td>${c.owner}</td><td>${hesc(c.signature)}</td></tr>`).join("\n");
  const list = (items: string[]) => items.length ? `<ul>${items.map((i) => `<li>${i}</li>`).join("")}</ul>` : "<p>None.</p>";
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>SAP IDoc Triage — ${a.verdict}</title>
<style>body{font-family:system-ui,sans-serif;margin:2rem;max-width:1100px}table{border-collapse:collapse;width:100%;font-size:.9em}th,td{border:1px solid #ccc;padding:.35rem .5rem;text-align:left}.verdict{font-size:1.4em;font-weight:700}code{word-break:break-all}</style></head>
<body><h1>SAP IDoc Triage Report</h1>
<p class="verdict">Verdict: ${a.verdict}${a.degraded ? " (degraded: no EDIDS)" : ""}</p>
<p>As of ${a.asOf} · sap-idoc-triage ${a.version} · offline, never connects to SAP, never reprocesses.</p>
<p>IDocs ${s.total} (${s.inbound} in / ${s.outbound} out) · open ${s.open} · errors ${s.errors} (${s.errorRatePct}%) · posted ${s.posted} · clusters ${s.clusters} · SLA breaches ${s.slaBreaches} · stuck ${s.stuckCollect} · duplicate risks ${s.duplicateRisks} · oldest open ${age(s.oldestOpenAgeHours)}</p>
${a.warnings.length ? `<h2>Warnings</h2>${list(a.warnings.map(hesc))}` : ""}
<h2>Root-cause clusters (ranked)</h2>
<table><tr><th>#</th><th>Dir</th><th>Message</th><th>Status</th><th>Category</th><th>Count</th><th>Oldest</th><th>Breaches</th><th>Retry safety</th><th>Owner</th><th>Signature</th></tr>
${rows}</table>
<h2>Aging of open IDocs</h2>${list(a.agingBuckets.map((b) => `${b.bucket}: ${b.count}`))}
<h2>SLA breaches</h2>${list(a.slaBreaches.slice(0, 50).map((b) => `${b.docnum} ${hesc(b.mestyp)}/${b.status} partner ${hesc(b.partner)} age ${age(b.ageHours)} (SLA ${b.slaHours}h) [${b.clusterId}]`))}
<h2>Stuck in collect/ready</h2>${list(a.stuckCollect.map((t) => `${t.docnum} ${hesc(t.mestyp)}/${t.status} partner ${hesc(t.partner)} age ${age(t.ageHours)} profile=${t.profileMode} — ${hesc(t.note)}`))}
<h2>Duplicate-posting risks</h2>${list(a.duplicateRisks.map((d) => `${hesc(d.mestyp)} partner ${hesc(d.partner)} ${hesc(d.referenceField)}=${hesc(d.reference)}: ${d.postedDocnums.length?"observed posting/dispatch evidence "+hesc(d.postedDocnums.join(", ")):"reference shared across IDocs; confirm business identity"}; risk ${hesc(d.riskDocnums.join(", "))}; related ${hesc((d.relatedDocnums??[...new Set([...d.postedDocnums,...d.riskDocnums])]).join(", "))}`))}
<h2>Actions (who fixes what)</h2>${list(a.actions.map((x) => `<b>${x.owner}</b> (${x.count}, ${x.clusters.join(", ")}): ${hesc(x.action)}`))}
<h2>BD87 reprocess batch plan (plan only)</h2><p>${hesc(a.batchPlan.note)}</p>
${list(a.batchPlan.batches.map((b) => `Batch ${b.batch} [${b.clusterId} ${hesc(b.mestyp)}/${b.status}] ${b.docnums.length}: ${b.docnums.join(", ")}`))}
<h3>Excluded</h3>${list(a.batchPlan.exclusions.map((e) => `[${e.clusterId} ${hesc(e.mestyp)}/${e.status}] ${e.count} ${e.retrySafety} — ${hesc(e.reason)}`))}
${a.diff ? `<h2>Snapshot diff</h2><p>New ${a.diff.newClusters.length} · resolved ${a.diff.resolvedClusters.length} · persisting ${a.diff.persistingClusters.length}</p>${list(a.diff.persistingClusters.map((d) => `${hesc(d.key)}: ${d.previousCount} -&gt; ${d.currentCount}`))}` : ""}
<h2>Inputs (SHA-256)</h2>${list(a.inputs.map((f) => `${hesc(f.name)} (${f.rows} rows) <code>${f.sha256}</code>`))}
</body></html>
`;
}
