import {validateEvidenceTokens} from "./loader.js";
import { HOUR, iso, round1 } from "./csv.js";
import { signatureFor } from "./signature.js";
import { DEFAULT_CRITICAL, ERROR_CATEGORIES, OPEN_CATEGORIES, statusInfo, type StatusInfo } from "./status.js";
import type { Analysis, Cluster, Dataset, Diff, DuplicateRisk, Idoc, RateRow, StatusRecord, PartnerProfile } from "./types.js";

export const TOOL_VERSION = "1.0.0";

/** Business-hours age: counts only hours on non-weekend, non-holiday days (UTC). */
export function businessAgeHours(startMs: number, endMs: number, weekendDays = [0, 6], holidays: string[] = []): number {
  if (!Number.isFinite(startMs)||!Number.isFinite(endMs)||endMs<=startMs||Number.isNaN(new Date(startMs).getTime())||Number.isNaN(new Date(endMs).getTime())) return 0;
  const holidaySet = new Set(holidays);
  let hours = 0;
  // Slice at UTC day boundaries; an hour starting before midnight is not wholly
  // a business hour if the next day is a weekend/holiday. Day slices also avoid
  // hourly loops for years of stale IDocs.
  for(let t=startMs;t<endMs;){
    const d=new Date(t),next=Math.min(endMs,Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate()+1));
    if(!weekendDays.includes(d.getUTCDay())&&!holidaySet.has(d.toISOString().slice(0,10)))hours+=(next-t)/HOUR;
    t=next;
  }
  return round1(hours);
}

interface Enriched {
  doc: Idoc; info: StatusInfo | null; category: Cluster["category"];
  ageHours: number | null; slaHours: number; breach: boolean; stuck: boolean;
  signature: string; exampleText: string; profileMode: string;
}

export function analyze(ds: Dataset, asOfMs: number, previous?: Dataset): Analysis {
  validateEvidenceTokens(ds.idocs,ds.statuses);
  const cfg = ds.config;
  const uniqueDocnums = new Set(ds.idocs.map(d => d.docnum));
  const duplicateControlRows = uniqueDocnums.size !== ds.idocs.length;
  if(!Number.isFinite(asOfMs))throw new Error("Invalid as-of timestamp");
  if(!cfg||typeof cfg!=="object"||Array.isArray(cfg)||cfg.batchSize!==undefined&&(!Number.isSafeInteger(cfg.batchSize)||cfg.batchSize<1))throw new Error("Invalid batch configuration");
  const historyById=new Map<string,{ms:number;minMs:number;status:string;conflict:boolean;invalid:boolean;history:Set<string>}>();
  for(const event of ds.statuses){
    if(!uniqueDocnums.has(event.docnum))continue; // wider history exports may include unrelated IDs
    let row=historyById.get(event.docnum);
    if(!row){row={ms:-Infinity,minMs:Infinity,status:"",conflict:false,invalid:false,history:new Set()};historyById.set(event.docnum,row);}
    row.history.add(event.status);
    if(!Number.isFinite(event.ms)||event.ms>asOfMs||!event.status){row.invalid=true;continue;}
    row.minMs=Math.min(row.minMs,event.ms);
    if(event.ms>row.ms){row.ms=event.ms;row.status=event.status;row.conflict=false;}
    else if(event.ms===row.ms&&event.status!==row.status)row.conflict=true;
  }
  let unresolvedHistory=0;
  for(const d of ds.idocs){
    const h=historyById.get(d.docnum),info=statusInfo(d.direction,d.status);
    const unsafePrior=info?.retrySafety==="SAFE-REPROCESS"&&h&&[...h.history].some(code=>{
      const prior=statusInfo(d.direction,code);
      return prior?.retrySafety!=="SAFE-REPROCESS";
    });
    if(!h||h.invalid||h.conflict||h.status!==d.status||unsafePrior||
      (!Number.isFinite(d.createdMs)||d.createdMs>asOfMs||h.minMs<d.createdMs))unresolvedHistory++;
  }
  const unresolvedIdentity=ds.idocs.filter(d=>!d.docnum||!d.mestyp||(!d.partner&&(d.reference||d.references?.some(r=>r.value)||statusInfo(d.direction,d.status)?.retrySafety==="SAFE-REPROCESS"))).length;
  const incompleteEvidence = ds.degraded || duplicateControlRows || unresolvedHistory>0||unresolvedIdentity>0;
  const critical = new Set((cfg.criticalMessageTypes ?? DEFAULT_CRITICAL).map((s) => s.toUpperCase()));
  const stuckThreshold = cfg.stuckCollectHours ?? 4;
  const batchSize = Math.max(1, cfg.batchSize ?? 100);
  const slaFor = (mestyp: string) => cfg.slaHours?.[mestyp] ?? cfg.slaHours?.[mestyp.toUpperCase()] ?? cfg.defaultSlaHours ?? 72;
  const ageOf = (createdMs: number): number | null => {
    if (Number.isNaN(createdMs)) return null;
    if (cfg.businessCalendar?.enabled) {
      return businessAgeHours(createdMs, asOfMs, cfg.businessCalendar.weekendDays ?? [0, 6], cfg.businessCalendar.holidays ?? []);
    }
    return round1(Math.max(0, (asOfMs - createdMs) / HOUR));
  };

  // Latest EDIDS record per DOCNUM+STATUS (the record that explains the current status).
  const latest = new Map<string, StatusRecord>();
  for (const s of ds.statuses) {
    const k = `${s.docnum}:${s.status}`;
    const prev = latest.get(k);
    if (!prev || (s.ms || 0) >= (prev.ms || 0)) latest.set(k, s);
  }
  const profiles=new Map<string,PartnerProfile|null>();
  const profileKey=(partner:string,mestyp:string,direction:string)=>JSON.stringify([partner,mestyp,direction]);
  for(const p of ds.partners){const key=profileKey(p.partner,p.mestyp,p.direction);if(!profiles.has(key))profiles.set(key,p);else if(profiles.get(key)?.mode!==p.mode)profiles.set(key,null);}
  const profileFor=(d:Idoc)=>{const key=profileKey(d.partner,d.mestyp,d.direction);return profiles.has(key)?profiles.get(key):profiles.get(profileKey(d.partner,d.mestyp,"unknown"));};
  const groupBy=<T>(map:Map<string,T[]>,key:string,value:T)=>{const group=map.get(key);if(group)group.push(value);else map.set(key,[value]);};
  const max=(values:number[])=>values.reduce((a,b)=>Math.max(a,b),-Infinity);
  const min=(values:number[])=>values.reduce((a,b)=>Math.min(a,b),Infinity);

  const enriched: Enriched[] = ds.idocs.map((doc) => {
    const info = statusInfo(doc.direction, doc.status);
    const category = info?.category ?? "unknown";
    const rec = latest.get(`${doc.docnum}:${doc.status}`);
    const ageHours = ageOf(doc.createdMs);
    const slaHours = slaFor(doc.mestyp);
    const open = OPEN_CATEGORIES.includes(category);
    return {
      doc, info, category, ageHours, slaHours,
      breach: open && ageHours != null && ageHours > slaHours,
      stuck: (doc.status === "30" || doc.status === "64") && ageHours != null && ageHours > stuckThreshold,
      signature: signatureFor(rec?.text ?? "", rec?.messageClass, rec?.messageNumber, rec?.stacod),
      exampleText: rec?.text ?? "",
      profileMode: profileFor(doc)?.mode ?? "unknown",
    };
  });

  // Shared-reference evidence is evaluated across ALL matching identities,
  // independent of their current category. A final/edited/unknown counterpart
  // may have posted earlier; even two apparently ready IDs need identity and
  // sequencing review. Different reference fields can carry the same value.
  const duplicateRisks: DuplicateRisk[] = [];
  const riskDocnums = new Set<string>();
  const ambiguousRefDocnums=new Set<string>();
  const byRef=new Map<string,{group:Enriched[];fields:Set<string>;value:string}>();
  for(const e of enriched){
    const refs=[{field:e.doc.referenceField,value:e.doc.reference},...(e.doc.references??[])];
    const distinct=new Map<string,Set<string>>();
    for(const r of refs){
      if(!r.value)continue;const fields=distinct.get(r.value)??new Set<string>();fields.add(r.field);distinct.set(r.value,fields);
    }
    for(const [value,fields] of distinct){
      const k=JSON.stringify([e.doc.mestyp,e.doc.partner,value]);
      const bucket=byRef.get(k)??{group:[],fields:new Set<string>(),value};
      bucket.group.push(e);for(const field of fields)bucket.fields.add(field);byRef.set(k,bucket);
    }
  }
  const hasDispatchEvidence=(e:Enriched)=>{
    const observed=new Set([e.doc.status,...(historyById.get(e.doc.docnum)?.history??[])]);
    return [...observed].some(code=>statusInfo(e.doc.direction,code)?.category==="posted"||
      (e.doc.direction==="outbound"&&["14","15","22"].includes(code)));
  };
  for (const {group,fields,value} of byRef.values()) {
    if(new Set(group.map(e=>e.doc.docnum)).size<2)continue;
    const actionable=group.filter(e=>OPEN_CATEGORIES.includes(e.category)||e.category==="unknown");
    if(!actionable.length)continue;
    const posted=group.filter(hasDispatchEvidence);
    // Repeated reference is not proof of duplication. Any historically
    // posted/dispatched counterpart is stronger evidence, never an all-clear.
    for(const e of actionable){
      if(posted.length)riskDocnums.add(e.doc.docnum);
      else ambiguousRefDocnums.add(e.doc.docnum);
    }
    duplicateRisks.push({
      mestyp:group[0].doc.mestyp,partner:group[0].doc.partner,
      reference:value,
      referenceField:[...fields].sort().join(" / "),
      postedDocnums:[...new Set(posted.map(e=>e.doc.docnum))].sort(),
      riskDocnums:[...new Set(actionable.map(e=>e.doc.docnum))].sort(),
      relatedDocnums:[...new Set(group.map(e=>e.doc.docnum))].sort(),
    });
  }
  duplicateRisks.sort((a, b) => `${a.mestyp}${a.reference}`.localeCompare(`${b.mestyp}${b.reference}`));

  // Root-cause clusters: direction + message type + status + normalised signature.
  const clusterMap = new Map<string, Enriched[]>();
  for (const e of enriched) {
    const k = `${e.doc.direction}|${e.doc.mestyp}|${e.doc.status}|${e.signature}`;
    groupBy(clusterMap,k,e);
  }
  const clusters: Cluster[] = [...clusterMap.entries()].map(([key, group]) => {
    const first = group[0];
    const ages = group.map((e) => e.ageHours).filter((a): a is number => a != null);
    const created = group.map((e) => e.doc.createdMs).filter((m) => !Number.isNaN(m));
    const postedRisk=group.filter(e=>riskDocnums.has(e.doc.docnum)).length;
    const dupDocs=group.filter(e=>riskDocnums.has(e.doc.docnum)||ambiguousRefDocnums.has(e.doc.docnum)).map(e=>e.doc.docnum).sort();
    let retrySafety = first.info?.retrySafety ?? "UNKNOWN";
    let retryReason = first.info?.retryReason ?? `Unknown status ${first.doc.status} for ${first.doc.direction} — flagged, never guessed. Check WE02 status help.`;
    if(postedRisk===group.length){
      retrySafety="DO-NOT-REPROCESS";
      retryReason="Duplicate-posting risk: the shared reference has observed posting or dispatch evidence; verify business identity and state.";
    }else if(dupDocs.length===group.length){
      retrySafety="UNKNOWN";
      retryReason="Shared explicit reference with another IDoc, irrespective of current status. Confirm business identity and sequencing manually; a repeated reference alone does not prove duplicates.";
    }else if(dupDocs.length){
      retryReason+=` ${dupDocs.length} doc(s) with shared-reference risk are excluded pending functional review.`;
    }
    // Status semantics may identify a normally retryable code, but no
    // actionable batch is supportable when the supplied control/history
    // evidence is globally incomplete or contains duplicate identities.
    if (incompleteEvidence && retrySafety === "SAFE-REPROCESS") {
      retrySafety = "UNKNOWN";
      retryReason = "Incomplete control/status evidence: inspect corrected exports before constructing a reprocess plan.";
    }
    const breachCount = group.filter((e) => e.breach).length;
    const oldestAge = ages.length ? max(ages) : null;
    const isCritical = critical.has(first.doc.mestyp);
    const open = OPEN_CATEGORIES.includes(first.category);
    const score = (open ? 1000 : 0) + group.length * 10 + breachCount * 25 + (isCritical && open ? 50 : 0)
      + Math.min(30, (oldestAge ?? 0) / 24) + (dupDocs.length ? 40 : 0);
    return {
      id: "", key, direction: first.doc.direction, mestyp: first.doc.mestyp, status: first.doc.status,
      statusLabel: first.info?.label ?? `Unknown status ${first.doc.status}`,
      category: first.category, signature: first.signature,
      exampleText: group.find((e) => e.exampleText)?.exampleText ?? "",
      count: group.length, docnums: group.map((e) => e.doc.docnum).sort(),
      partners: [...new Set(group.map((e) => e.doc.partner).filter(Boolean))].sort(),
      oldestAt: created.length ? iso(min(created)) : "",
      newestAt: created.length ? iso(max(created)) : "",
      oldestAgeHours: oldestAge, slaHours: first.slaHours, breachCount,
      critical: isCritical, stuckCount: group.filter((e) => e.stuck).length,
      retrySafety, retryReason,
      owner: first.info?.owner ?? "functional",
      action: first.info?.action ?? "Identify the status in WE02 before any action",
      duplicateRiskDocnums: dupDocs, score: round1(score),
    };
  }).sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
  clusters.forEach((c, i) => { c.id = `C${String(i + 1).padStart(3, "0")}`; });
  const clusterIdOf = new Map<string, string>();
  for (const c of clusters) for (const d of c.docnums) clusterIdOf.set(d, c.id);

  const openDocs = enriched.filter((e) => OPEN_CATEGORIES.includes(e.category));
  const errorDocs = enriched.filter((e) => ERROR_CATEGORIES.includes(e.category));
  const buckets: [string, (a: number) => boolean][] = [
    ["<4h", (a) => a < 4], ["4-24h", (a) => a >= 4 && a < 24], ["1-3d", (a) => a >= 24 && a < 72],
    ["3-7d", (a) => a >= 72 && a < 168], [">7d", (a) => a >= 168],
  ];
  const agingBuckets = buckets.map(([bucket, test]) => ({
    bucket, count: openDocs.filter((e) => e.ageHours != null && test(e.ageHours)).length,
  }));
  const unknownAge = openDocs.filter((e) => e.ageHours == null).length;
  if (unknownAge) agingBuckets.push({ bucket: "unknown age", count: unknownAge });

  const slaBreaches = enriched.filter((e) => e.breach).map((e) => ({
    docnum: e.doc.docnum, mestyp: e.doc.mestyp, direction: e.doc.direction, status: e.doc.status,
    partner: e.doc.partner, createdAt: e.doc.createdAt, ageHours: e.ageHours ?? 0,
    slaHours: e.slaHours, clusterId: clusterIdOf.get(e.doc.docnum) ?? "",
  })).sort((a, b) => b.ageHours - a.ageHours || a.docnum.localeCompare(b.docnum));

  const stuckCollect = enriched.filter((e) => e.stuck).map((e) => ({
    docnum: e.doc.docnum, mestyp: e.doc.mestyp, direction: e.doc.direction, status: e.doc.status,
    partner: e.doc.partner, ageHours: e.ageHours ?? 0, profileMode: e.profileMode,
    note: e.profileMode === "collect"
      ? "Partner profile collects — batch/dispatch job may be missing or the collect setting was forgotten."
      : e.profileMode === "immediate"
        ? "Partner profile is immediate yet the IDoc waits — check transfer/dispatch job (RBDAPP01/RSEOUT00)."
        : "No partner-profile summary for this partner/message type — check WE20 collect setting.",
  })).sort((a, b) => b.ageHours - a.ageHours || a.docnum.localeCompare(b.docnum));

  const rates = (keyOf: (e: Enriched) => string): RateRow[] => {
    const map = new Map<string, { total: number; errors: number }>();
    for (const e of enriched) {
      const k = keyOf(e) || "(blank)";
      const row = map.get(k) ?? { total: 0, errors: 0 };
      row.total++; if (ERROR_CATEGORIES.includes(e.category)) row.errors++;
      map.set(k, row);
    }
    return [...map.entries()].map(([key, v]) => ({
      key, total: v.total, errors: v.errors,
      errorRatePct: v.total ? round1((v.errors / v.total) * 100) : 0,
    })).sort((a, b) => b.errorRatePct - a.errorRatePct || b.total - a.total || a.key.localeCompare(b.key));
  };

  // Partner follow-up actions, grouped by owner (open clusters only).
  const actionMap = new Map<string, { owner: Cluster["owner"]; action: string; clusters: string[]; count: number }>();
  for (const c of clusters.filter((c) => OPEN_CATEGORIES.includes(c.category))) {
    const k = `${c.owner}|${c.action}`;
    const row = actionMap.get(k) ?? { owner: c.owner, action: c.action, clusters: [], count: 0 };
    row.clusters.push(c.id); row.count += c.count;
    actionMap.set(k, row);
  }
  const actions = [...actionMap.values()].sort((a, b) => b.count - a.count || a.owner.localeCompare(b.owner));

  // BD87 reprocess batch PLAN (never executed by this tool).
  const batches: Analysis["batchPlan"]["batches"] = [];
  const exclusions: Analysis["batchPlan"]["exclusions"] = [];
  for (const c of clusters) {
    if (!OPEN_CATEGORIES.includes(c.category) && c.category !== "unknown") continue;
    const eligible = !incompleteEvidence && c.retrySafety === "SAFE-REPROCESS"
      ? c.docnums.filter((d) => !riskDocnums.has(d)&&!ambiguousRefDocnums.has(d)) : [];
    for (let i = 0; i < eligible.length; i += batchSize) {
      batches.push({
        batch: batches.length + 1, clusterId: c.id, mestyp: c.mestyp, status: c.status,
        docnums: eligible.slice(i, i + batchSize),
        note: c.direction === "inbound" ? "BD87: process in background after confirming no predecessor/duplicate issue"
          : "BD87/RSEOUT00: dispatch after confirming port/RFC health",
      });
    }
    const eligibleSet=new Set(eligible);
    const excluded = c.docnums.filter((d) => !eligibleSet.has(d));
    if (excluded.length) {
      exclusions.push({
        clusterId: c.id, mestyp: c.mestyp, status: c.status, retrySafety: c.retrySafety==="SAFE-REPROCESS"?"UNKNOWN":c.retrySafety,
        count: excluded.length, docnums: excluded,
        reason: c.retrySafety === "SAFE-REPROCESS"
          ? "Shared-reference risk: confirm business identity, sequence and posting state before considering any retry."
          : `${c.retrySafety}: ${c.retryReason}`,
      });
    }
  }

  const unknownStatus = enriched.filter((e) => e.category === "unknown").length;
  const oldestOpen = openDocs.map((e) => e.ageHours).filter((a): a is number => a != null);
  const summary: Analysis["summary"] = {
    total: enriched.length,
    inbound: enriched.filter((e) => e.doc.direction === "inbound").length,
    outbound: enriched.filter((e) => e.doc.direction === "outbound").length,
    open: openDocs.length, errors: errorDocs.length,
    posted: enriched.filter((e) => e.category === "posted").length,
    finalOrEdited: enriched.filter((e) => e.category === "final" || e.category === "edited").length,
    unknownStatus, clusters: clusters.length,
    slaBreaches: slaBreaches.length, stuckCollect: stuckCollect.length,
    duplicateRisks: duplicateRisks.length,
    oldestOpenAgeHours: oldestOpen.length ? max(oldestOpen) : null,
    errorRatePct: enriched.length ? round1((errorDocs.length / enriched.length) * 100) : 0,
  };

  let verdict: Analysis["verdict"];
  const criticalBreach = slaBreaches.some((b) => critical.has(b.mestyp));
  if (enriched.length === 0 || incompleteEvidence) verdict = "INCOMPLETE";
  else if (criticalBreach || slaBreaches.length >= 10 || (summary.oldestOpenAgeHours ?? 0) > 168
    || (duplicateRisks.length > 0 && slaBreaches.length > 0)) verdict = "CRITICAL-BACKLOG";
  else if (errorDocs.length > 0 || slaBreaches.length > 0 || stuckCollect.length > 0 || unknownStatus > 0 || duplicateRisks.length>0) verdict = "ATTENTION";
  else verdict = "HEALTHY";

  const warnings = [...ds.warnings];
  if(unresolvedIdentity)warnings.push(`${unresolvedIdentity} IDoc(s) lack identity or partner scope needed for reference/ retry review — advisory batches withheld.`);
  if(unresolvedHistory)warnings.push(`${unresolvedHistory} IDoc(s) lack complete creation/current history timestamps, have contradictory evidence, or have a prior stage not classified safe for retry — advisory batches withheld.`);
  if (duplicateControlRows && !warnings.some(w => w.includes("duplicate DOCNUM"))) warnings.push("Duplicate DOCNUM control rows — advisory batches withheld.");
  if (unknownStatus) warnings.push(`${unknownStatus} IDoc(s) carry a status code not in the semantics table — flagged UNKNOWN, never guessed.`);
  if (duplicateRisks.length) warnings.push(`${duplicateRisks.length} duplicate-posting risk reference(s): same partner/message type/reference shared across IDs; historical posting/dispatch and all current categories considered. Review manually, not proof of duplicates.`);

  return {
    tool: "sap-idoc-triage", version: TOOL_VERSION, asOf: iso(asOfMs), verdict, degraded: incompleteEvidence,
    summary, clusters, agingBuckets, slaBreaches, stuckCollect, duplicateRisks,
    errorRateByPartner: rates((e) => e.doc.partner),
    errorRateByMessageType: rates((e) => e.doc.mestyp),
    actions,
    batchPlan: {
      note: "PLAN ONLY — this tool never connects to SAP and never reprocesses. A human executes (or not) in BD87 after fixing causes and confirming duplicates."+ (incompleteEvidence ? " Incomplete/duplicate control or status evidence: no advisory batches emitted." : ""),
      batchSize, batches, exclusions,
    },
    diff: previous ? diffClusters(analyze({ ...previous, config: { ...previous.config, ...cfg } }, asOfMs), clusters) : null,
    inputs: ds.files, warnings,
  };
}

function diffClusters(previous: Analysis, current: Cluster[]): Diff {
  const prev = new Map(previous.clusters.map((c) => [c.key, c.count]));
  const cur = new Map(current.map((c) => [c.key, c.count]));
  return {
    newClusters: [...cur.entries()].filter(([k]) => !prev.has(k)).map(([key, count]) => ({ key, count })).sort((a, b) => a.key.localeCompare(b.key)),
    resolvedClusters: [...prev.entries()].filter(([k]) => !cur.has(k)).map(([key, count]) => ({ key, count })).sort((a, b) => a.key.localeCompare(b.key)),
    persistingClusters: [...cur.entries()].filter(([k]) => prev.has(k))
      .map(([key, currentCount]) => ({ key, previousCount: prev.get(key)!, currentCount, delta: currentCount - prev.get(key)! }))
      .sort((a, b) => a.key.localeCompare(b.key)),
  };
}
export function diffAnalyses(previous: Analysis, current: Analysis): Diff {
  return diffClusters(previous, current.clusters);
}
