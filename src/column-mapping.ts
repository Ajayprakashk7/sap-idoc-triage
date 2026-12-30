import { normalizeHeader, pick } from "./csv.js";

export class ColumnMappingError extends Error {}

const targets = {
  EDIDC: "DOCNUM DIRECT STATUS MESTYP IDOCTP SNDPRN RCVPRN SNDPOR RCVPOR CREDAT CRETIM EXTERNAL_REFERENCE REFEXT REFERENCE REFINT REFGRP REFMES",
  EDIDS: "DOCNUM STATUS STATXT STACOD LOGDAT LOGTIM UNAME ARBGB MSGNO MSGV1 MSGV2 MSGV3 MSGV4",
};
type Table = keyof typeof targets;

const docnum = ["DOCNUM", "idocNumber", "idoc"];
export const required = {
  EDIDC: { docnum, status: ["STATUS", "currentStatus"], direct: ["DIRECT", "direction"], mestyp: ["MESTYP", "messageType"] },
  EDIDS: { docnum, status: ["STATUS"] },
};

export function columnMapping(rows: Record<string, string>[]) {
  const names = { EDIDC: new Map<string, string>(), EDIDS: new Map<string, string>() };
  if (!rows.length) throw new ColumnMappingError("column-mapping.csv needs table,source,target rows");
  for (const [index, row] of rows.entries()) {
    const table = pick(row, ["table"]).toUpperCase();
    const source = pick(row, ["source"]);
    const target = pick(row, ["target"]).toUpperCase();
    if ((table !== "EDIDC" && table !== "EDIDS") || !source || !targets[table].split(" ").includes(target)) {
      throw new ColumnMappingError(`column-mapping.csv row ${index + 2}: expected EDIDC or EDIDS, a source header and a valid target field`);
    }
    if (names[table].has(source)) throw new ColumnMappingError(`${table}: duplicate mapping for ${source}`);
    names[table].set(source, target);
  }

  return (table: Table) => (headers: string[]) => {
    const mapping = names[table];
    for (const source of mapping.keys()) {
      if (!headers.includes(source)) throw new ColumnMappingError(`${table}: mapped source column "${source}" not found`);
    }
    const mapped = headers.map((h) => mapping.get(h) ?? h);
    const keys = mapped.map(normalizeHeader);
    for (const target of mapping.values()) {
      if (keys.indexOf(normalizeHeader(target)) !== keys.lastIndexOf(normalizeHeader(target))) {
        throw new ColumnMappingError(`${table}: duplicate column ${target} after mapping`);
      }
    }
    for (const aliases of Object.values(required[table])) {
      if (!aliases.some((a) => keys.includes(normalizeHeader(a)))) {
        throw new ColumnMappingError(`${table}: missing required column ${aliases[0]}. Check column-mapping.csv`);
      }
    }
    return mapped;
  };
}
