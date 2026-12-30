import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseCsv, parseEvidenceDateTime, iso, pick, pickField, normalizeHeader } from "./csv.js";
import { columnMapping, required } from "./column-mapping.js";
import { padStatus } from "./status.js";
import type { Config, Dataset, Direction, Idoc, InputFile, PartnerProfile, StatusRecord } from "./types.js";

export const SCHEMAS = `Export folder layout (CSV; comma/semicolon/tab ALV exports all work):

  edidc.csv            REQUIRED  EDIDC control records, one row per IDoc
    DOCNUM, DIRECT (1=outbound, 2=inbound), STATUS, MESTYP, IDOCTP,
    SNDPRN, RCVPRN, SNDPOR, RCVPOR, CREDAT (YYYYMMDD), CRETIM (HHMMSS)
    optional reference: EXTERNAL_REFERENCE (or REFEXT/REFERENCE/REFINT/REFGRP/REFMES)
  edids.csv            STRONGLY RECOMMENDED  EDIDS status records (history)
    DOCNUM, STATUS, STATXT (or STACOD, or message class/number: ARBGB/MSGNO + MSGV1..4),
    LOGDAT, LOGTIM, UNAME
    Without it the run is degraded/INCOMPLETE: clusters fall back to status code only.
  column-mapping.csv   optional  table,source,target (e.g. EDIDC,Document number,DOCNUM)
  partner-profiles.csv optional  WE20 summary
    partner, messageType, direction, processCode, mode (immediate|collect)
    (SAP names PARTNER/MESTYP/DIRECT/EVCODE also accepted; OUTMOD 2/4 = collect)
  config.json          optional
    { "slaHours": {"ORDERS": 24}, "defaultSlaHours": 72, "asOf": "2026-12-30T09:00:00Z",
      "stuckCollectHours": 4, "batchSize": 100,
      "criticalMessageTypes": ["ORDERS","DESADV"],
      "businessCalendar": {"enabled": false, "weekendDays": [0,6], "holidays": ["2026-12-25"]} }

How to export: SE16/SE16N on EDIDC and EDIDS (filter CREDAT/LOGDAT to your window),
or WE02/WE05 list -> export. Keep DOCNUM identical in both files. See README.`;

function findFile(dir: string, patterns: RegExp[]): string | null {
  if (!existsSync(dir)) return null;
  const names = readdirSync(dir).sort();
  const hits=names.filter(n=>patterns.some(p=>p.test(n)));
  if(hits.length>1)throw new Error("Competing exports for one evidence table; provide one source file");
  if(hits.length===1)return hits[0];
  return null;
}
function sha256(text: string): string { return createHash("sha256").update(text).digest("hex"); }
export function directionOf(raw: string): Direction {
  const v = (raw ?? "").trim().toLowerCase();
  if (v === "1" || v === "outbound" || v === "out" || v === "o") return "outbound";
  if (v === "2" || v === "inbound" || v === "in" || v === "i") return "inbound";
  return "unknown";
}

/** Export IDs are data identifiers, not markup, whitespace or shell input.
 * SAP DOCNUM is normally NUMC16; safe synthetic IDs remain supported for fixtures.
 * Status tokens may be unknown, not silently normalized into known statuses. */
export function validateEvidenceTokens(idocs:Idoc[],statuses:StatusRecord[]):void {
  const docnum=(id:string)=>typeof id==="string"&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id);
  const status=(id:string)=>typeof id==="string"&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(id);
  const mestyp=(id:string)=>typeof id==="string"&&/^[A-Za-z0-9_/][A-Za-z0-9_./-]{0,63}$/.test(id);
  if(idocs.some(d=>!docnum(d.docnum)||!status(d.status)||!mestyp(d.mestyp))||statuses.some(s=>!docnum(s.docnum)||!status(s.status)))
    throw new Error("Invalid evidence identifier: DOCNUM, status or message-type token");
}

export function parseIdocs(rows: Record<string, string>[]): Idoc[] {
  return rows.map((r) => {
    const direction = directionOf(pick(r, required.EDIDC.direct));
    const sndprn = pick(r, ["SNDPRN", "senderPartner", "sender"]);
    const rcvprn = pick(r, ["RCVPRN", "receiverPartner", "receiver"]);
    const createdMs = parseEvidenceDateTime(
      pick(r, ["CREDAT", "createdDate", "createdAt", "created"]),
      pick(r, ["CRETIM", "createdTime"]));
    const refs=["EXTERNAL_REFERENCE","REFEXT","REFERENCE","REFINT","REFGRP","REFMES"].map(field=>pickField(r,[field])).filter(ref=>ref.value);
    const ref=refs[0]??{field:"",value:""};
    return {
      docnum: pick(r, required.EDIDC.docnum),
      direct: pick(r, required.EDIDC.direct), direction,
      status: padStatus(pick(r, required.EDIDC.status)),
      mestyp: pick(r, required.EDIDC.mestyp).toUpperCase(),
      idoctp: pick(r, ["IDOCTP", "basicType", "idocType"]).toUpperCase(),
      sndprn, rcvprn,
      partner: direction === "inbound" ? sndprn : direction === "outbound" ? rcvprn : (sndprn || rcvprn),
      sndpor: pick(r, ["SNDPOR", "senderPort"]), rcvpor: pick(r, ["RCVPOR", "receiverPort"]),
      createdMs, createdAt: iso(createdMs),
      reference: ref.value, referenceField: ref.field,references:refs,
    };
  }).filter((d) => d.docnum !== "");
}

export function parseStatuses(rows: Record<string, string>[]): StatusRecord[] {
  return rows.map((r) => {
    const vars = ["MSGV1", "MSGV2", "MSGV3", "MSGV4"].map((v) => pick(r, [v])).filter(Boolean);
    let text = pick(r, ["STATXT", "statusText", "messageText", "text", "message"]);
    if (!text && vars.length) text = vars.join(" ");
    return {
      docnum: pick(r, required.EDIDS.docnum),
      status: padStatus(pick(r, required.EDIDS.status)),
      text, stacod: pick(r, ["STACOD", "statusCode"]),
      messageClass: pick(r, ["ARBGB", "messageClass", "MSGID"]),
      messageNumber: pick(r, ["MSGNO", "messageNumber", "MSGNR"]),
      ms: parseEvidenceDateTime(pick(r,["LOGDAT","date","timestamp"]),pick(r,["LOGTIM","time"])),
      uname: pick(r, ["UNAME", "user", "changedBy"]),
    };
  }).filter((s) => s.docnum !== "");
}

export function parsePartners(rows: Record<string, string>[]): PartnerProfile[] {
  return rows.map((r) => {
    const rawMode = pick(r, ["mode", "processingMode", "OUTMOD", "outputMode"]).toLowerCase();
    const mode = /collect|batch|^2$|^4$/.test(rawMode) ? "collect" as const
      : /immediate|direct|^1$|^3$/.test(rawMode) ? "immediate" as const : "unknown" as const;
    return {
      partner: pick(r, ["partner", "PARTNER", "PARNUM", "SNDPRN", "RCVPRN"]),
      mestyp: pick(r, ["MESTYP", "messageType"]).toUpperCase(),
      direction: directionOf(pick(r, required.EDIDC.direct)),
      processCode: pick(r, ["processCode", "EVCODE", "MESCOD", "processcode"]),
      mode,
    };
  }).filter((p) => p.partner !== "");
}

export function loadDataset(dir: string): Dataset {
  const warnings: string[] = [];
  const files: InputFile[] = [];
  const read = (name: string | null): string | null => {
    if (!name) return null;
    const text = readFileSync(join(dir, name), "utf8");
    files.push({ name, sha256: sha256(text), rows: 0 });
    return text;
  };
  const edidcName = findFile(dir, [/^edidc.*\.csv$/i, /^idocs?\.csv$/i, /control.*\.csv$/i]);
  const edidsName = findFile(dir, [/^edids.*\.csv$/i, /^status(es)?\.csv$/i]);
  const partnerName = findFile(dir, [/partner.*\.csv$/i, /^we20.*\.csv$/i]);
  const configName = findFile(dir, [/^config\.json$/i]);

  let idocs: Idoc[] = [], statuses: StatusRecord[] = [], partners: PartnerProfile[] = [];
  let config: Config = {};
  const mappingText = read(findFile(dir, [/^column-mapping\.csv$/i]));
  const rows = mappingText == null ? null : parseCsv(mappingText);
  const mapHeaders = rows && columnMapping(rows);
  if (rows) files[files.length - 1].rows = rows.length;
  const essential=(table:"EDIDC"|"EDIDS")=>(headers:string[])=>{
    const mapped=mapHeaders?.(table)(headers)??headers;
    const keys=mapped.map(normalizeHeader);
    for(const aliases of Object.values(required[table])){
      const matches=aliases.filter(a=>keys.includes(normalizeHeader(a)));
      if(matches.length!==1)throw new Error(`${table}: missing or ambiguous essential column ${aliases[0]}`);
    }
    return mapped;
  };
  const edidcText = read(edidcName);
  if (edidcText == null) warnings.push("No EDIDC export found (edidc.csv) — nothing to analyse.");
  else {
    const raw=parseCsv(edidcText,essential("EDIDC"));
    if(raw.some(r=>Object.values(required.EDIDC).some(a=>!pick(r,a))))throw new Error("EDIDC: row lacks essential identity/status/direction/message type");
    idocs=parseIdocs(raw);files[files.length-1].rows=idocs.length;
  }
  const edidsText = read(edidsName);
  if (edidsText == null) warnings.push("No EDIDS export found (edids.csv) — degraded mode: clusters use status code only, verdict INCOMPLETE.");
  else {
    const raw=parseCsv(edidsText,essential("EDIDS"));
    if(raw.some(r=>Object.values(required.EDIDS).some(a=>!pick(r,a))))throw new Error("EDIDS: row lacks essential identity/status");
    statuses=parseStatuses(raw);files[files.length-1].rows=statuses.length;
  }
  const partnerText = read(partnerName);
  if (partnerText != null) { partners = parsePartners(parseCsv(partnerText)); files[files.length - 1].rows = partners.length; }
  const configText = read(configName);
  if (configText != null) {
    try { config = JSON.parse(configText) as Config; files[files.length - 1].rows = 1; }
    catch { throw new Error("Invalid config.json"); }
  }
  if (idocs.length && idocs.every((d) => Number.isNaN(d.createdMs))) warnings.push("No parseable CREDAT/CRETIM in EDIDC — aging/SLA unavailable.");
  if (idocs.some((d) => d.direction === "unknown")) warnings.push("Some IDocs have unknown DIRECT (expected 1=outbound, 2=inbound).");
  const seen = new Set<string>(); let dup = 0;
  for (const d of idocs) { if (seen.has(d.docnum)) dup++; seen.add(d.docnum); }
  if (dup) warnings.push(`${dup} duplicate DOCNUM row(s) in EDIDC export.`);
  const missingStatusEvidence = edidsText == null || (idocs.length > 0 && statuses.length === 0);
  if (edidsText != null && missingStatusEvidence) warnings.push("EDIDS contains no status evidence for the nonempty control export — advisory batches withheld.");
  validateEvidenceTokens(idocs,statuses);
  return { idocs, statuses, partners, config, files, warnings, degraded: missingStatusEvidence || dup > 0 };
}
