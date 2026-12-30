export type Direction = "inbound" | "outbound" | "unknown";
export type Category = "posted" | "ready" | "collect" | "application-error" | "ale-error" | "port-error" | "final" | "edited" | "unknown";
export type RetrySafety = "SAFE-REPROCESS" | "FIX-DATA-FIRST" | "FIX-CONFIG-FIRST" | "DO-NOT-REPROCESS" | "UNKNOWN";
export type Verdict = "HEALTHY" | "ATTENTION" | "CRITICAL-BACKLOG" | "INCOMPLETE";
export type Owner = "sender-data" | "receiver-config" | "BASIS" | "functional";

export interface Idoc {
  docnum: string; direct: string; direction: Direction; status: string;
  mestyp: string; idoctp: string; sndprn: string; rcvprn: string; partner: string;
  sndpor: string; rcvpor: string; createdMs: number; createdAt: string;
  reference: string; referenceField: string;
  /** All explicitly supplied recognized reference values, not only primary. */
  references?: {field:string;value:string}[];
}
export interface StatusRecord {
  docnum: string; status: string; text: string; stacod: string;
  messageClass: string; messageNumber: string; ms: number; uname: string;
}
export interface PartnerProfile {
  partner: string; mestyp: string; direction: Direction; processCode: string;
  mode: "immediate" | "collect" | "unknown";
}
export interface BusinessCalendar { enabled?: boolean; weekendDays?: number[]; holidays?: string[] }
export interface Config {
  slaHours?: Record<string, number>; defaultSlaHours?: number; asOf?: string;
  stuckCollectHours?: number; batchSize?: number;
  criticalMessageTypes?: string[]; businessCalendar?: BusinessCalendar;
}
export interface InputFile { name: string; sha256: string; rows: number }
export interface Dataset {
  idocs: Idoc[]; statuses: StatusRecord[]; partners: PartnerProfile[];
  config: Config; files: InputFile[]; warnings: string[]; degraded: boolean;
}
export interface Cluster {
  id: string; key: string; direction: Direction; mestyp: string; status: string;
  statusLabel: string; category: Category; signature: string; exampleText: string;
  count: number; docnums: string[]; partners: string[];
  oldestAt: string; newestAt: string; oldestAgeHours: number | null;
  slaHours: number; breachCount: number; critical: boolean; stuckCount: number;
  retrySafety: RetrySafety; retryReason: string; owner: Owner; action: string;
  duplicateRiskDocnums: string[]; score: number;
}
export interface SlaBreach { docnum: string; mestyp: string; direction: Direction; status: string; partner: string; createdAt: string; ageHours: number; slaHours: number; clusterId: string }
export interface StuckCollect { docnum: string; mestyp: string; direction: Direction; status: string; partner: string; ageHours: number; profileMode: string; note: string }
export interface DuplicateRisk { mestyp: string; partner: string; reference: string; referenceField: string; postedDocnums: string[]; riskDocnums: string[]; relatedDocnums?: string[] }
export interface RateRow { key: string; total: number; errors: number; errorRatePct: number }
export interface ActionItem { owner: Owner; action: string; clusters: string[]; count: number }
export interface Batch { batch: number; clusterId: string; mestyp: string; status: string; docnums: string[]; note: string }
export interface Exclusion { clusterId: string; mestyp: string; status: string; retrySafety: RetrySafety; count: number; docnums: string[]; reason: string }
export interface Diff {
  newClusters: { key: string; count: number }[];
  resolvedClusters: { key: string; count: number }[];
  persistingClusters: { key: string; previousCount: number; currentCount: number; delta: number }[];
}
export interface Analysis {
  tool: string; version: string; asOf: string; verdict: Verdict; degraded: boolean;
  privacyMode?: "pseudonymised";
  summary: {
    total: number; inbound: number; outbound: number; open: number; errors: number;
    posted: number; finalOrEdited: number; unknownStatus: number;
    clusters: number; slaBreaches: number; stuckCollect: number; duplicateRisks: number;
    oldestOpenAgeHours: number | null; errorRatePct: number;
  };
  clusters: Cluster[];
  agingBuckets: { bucket: string; count: number }[];
  slaBreaches: SlaBreach[];
  stuckCollect: StuckCollect[];
  duplicateRisks: DuplicateRisk[];
  errorRateByPartner: RateRow[];
  errorRateByMessageType: RateRow[];
  actions: ActionItem[];
  batchPlan: { note: string; batchSize: number; batches: Batch[]; exclusions: Exclusion[] };
  diff: Diff | null;
  inputs: InputFile[]; warnings: string[];
}
