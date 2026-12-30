import { createHash } from "node:crypto";
import type { Analysis, Dataset } from "./types.js";

const digest=(value:string)=>createHash("sha256").update(value).digest("hex");
const canonical=(value:string)=>value.normalize("NFKC").toUpperCase();
/** Stable case-insensitive pseudonym; not a secret-keyed anonymisation scheme. */
export function pseudonym(prefix: string, value: string): string {
  return `${prefix}-${digest(canonical(value)).slice(0,8)}`;
}
const privateToken=(prefix:string,value:string)=>`${prefix}-${digest(value).slice(0,24)}`;

/**
 * Produce a privacy-oriented report without re-running or mutating analysis.
 * Derived free text and cluster keys may contain any input text, including
 * transformations of personal names. Replace them with opaque deterministic
 * tokens rather than claiming a substring scrub is sufficient.
 * This is pseudonymisation, NOT a disclosure-safe anonymisation guarantee.
 */
export function anonymiseAnalysis(a: Analysis, ds: Dataset, previous?:Dataset): Analysis {
  const names=new Map<string,string>();
  // Distinct observed spellings may collapse to one canonical identity (e.g.
  // a case expansion or compatibility-normalized spelling). Retain every
  // observed and canonical spelling for the textual redaction pattern, while
  // selecting exactly one stable token for their shared identity.
  const spellings=new Set<string>();
  const remember=(prefix:string,raw:string)=>{
    if(!raw)return;
    const key=canonical(raw);
    if(!names.has(key))names.set(key,pseudonym(prefix,raw));
    for(const variant of [raw,raw.normalize("NFKC"),key])if(variant)spellings.add(variant);
  };
  for(const data of previous?[ds,previous]:[ds]){
    for(const d of data.idocs)for(const p of [d.sndprn,d.rcvprn,d.partner])remember("PARTNER",p);
    for(const s of data.statuses)remember("USER",s.uname);
    for(const p of data.partners)remember("PARTNER",p.partner);
  }
  // Single pass, case-insensitive, longest first; replacement text is never
  // passed through another pattern. Do not rewrite structural JSON keys.
  const escape=(s:string)=>s.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
  const alternatives=[...spellings].sort((x,y)=>y.length-x.length).map(raw=>raw.length>=3?escape(raw):`(?<![\\p{L}\\p{N}])${escape(raw)}(?![\\p{L}\\p{N}])`);
  const pattern=alternatives.length?new RegExp(`(?:${alternatives.join("|")})`,"giu"):null;
  const redact=(value:string)=>pattern?value.replace(pattern,m=>names.get(canonical(m))??"[identity redacted]"):value;
  const partner=(value:string)=>value?pseudonym("PARTNER",value):"";
  const ids=(values:string[])=>values.map(redact);
  const related=(d:Analysis["duplicateRisks"][number])=>d.relatedDocnums?ids(d.relatedDocnums):undefined;
  const out=structuredClone(a);
  out.privacyMode="pseudonymised";
  for(const c of out.clusters){
    c.key=privateToken("CLUSTER",c.key);
    c.signature=privateToken("SIGNATURE",c.signature);
    c.exampleText=c.exampleText?"[status text withheld]":"";
    c.partners=c.partners.map(partner);
    c.docnums=ids(c.docnums);c.duplicateRiskDocnums=ids(c.duplicateRiskDocnums);
    c.mestyp=redact(c.mestyp);c.status=redact(c.status);c.statusLabel=redact(c.statusLabel);
    c.retryReason=redact(c.retryReason);c.action=redact(c.action);
  }
  for(const b of out.slaBreaches){b.docnum=redact(b.docnum);b.partner=partner(b.partner);b.mestyp=redact(b.mestyp);b.status=redact(b.status);}
  for(const t of out.stuckCollect){t.docnum=redact(t.docnum);t.partner=partner(t.partner);t.mestyp=redact(t.mestyp);t.status=redact(t.status);t.note=redact(t.note);}
  for(const d of out.duplicateRisks){
    d.partner=partner(d.partner);d.mestyp=redact(d.mestyp);d.reference=privateToken("REFERENCE",d.reference);
    d.postedDocnums=ids(d.postedDocnums);d.riskDocnums=ids(d.riskDocnums);d.relatedDocnums=related(d);
  }
  for(const r of out.errorRateByPartner)r.key=r.key==="(blank)"?r.key:partner(r.key);
  for(const r of out.errorRateByMessageType)r.key=redact(r.key);
  for(const x of out.actions)x.action=redact(x.action);
  for(const b of out.batchPlan.batches){b.docnums=ids(b.docnums);b.mestyp=redact(b.mestyp);b.status=redact(b.status);b.note=redact(b.note);}
  for(const e of out.batchPlan.exclusions){e.docnums=ids(e.docnums);e.mestyp=redact(e.mestyp);e.status=redact(e.status);e.reason=redact(e.reason);}
  out.batchPlan.note=redact(out.batchPlan.note);
  if(out.diff)for(const group of [out.diff.newClusters,out.diff.resolvedClusters,out.diff.persistingClusters])
    for(const d of group)d.key=privateToken("CLUSTER",d.key);
  for(const f of out.inputs)f.name=privateToken("INPUT",f.name);
  out.warnings=out.warnings.map(redact);
  return out;
}
