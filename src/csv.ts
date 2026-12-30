/** Tolerant CSV parsing: BOM, CRLF, quoted fields, delimiter sniffing (; , \t |) for ALV exports. */
export function parseCsv(text: string, mapHeaders?: (headers: string[]) => string[]): Record<string, string>[] {
  const clean = text.replace(/^\uFEFF/, "");
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? "";
  const delim = [";", ",", "\t", "|"]
    .map((d) => [d, firstLine.split(d).length] as const)
    .sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false, closed = false;
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (quoted) {
      if (c === '"') { if (clean[i + 1] === '"') { field += '"'; i++; } else {quoted = false; closed=true;} }
      else field += c;
    } else if(c==='"'){
      if(field.length||closed)throw new Error("Malformed CSV quote");
      quoted=true;
    }
    else if (c === delim) { row.push(field); field = "";closed=false; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && clean[i + 1] === "\n") i++;
      row.push(field); field = "";closed=false;
      if (row.length>1||row.some((v) => v.trim() !== "")) rows.push(row);
      row = [];
    } else {if(closed)throw new Error("Malformed CSV after quoted field");field += c;}
  }
  row.push(field);
  if (row.length>1||row.some((v) => v.trim() !== "")) rows.push(row);
  const raw = (rows[0] ?? []).map((h) => h.trim());
  if(quoted)throw new Error("Malformed CSV: unterminated quoted field");
  const headers = mapHeaders ? mapHeaders(raw) : raw;
  if(!headers.length||headers.some(h=>!normalizeHeader(h))||new Set(headers.map(normalizeHeader)).size!==headers.length)
    throw new Error("Malformed CSV: empty or duplicate header");
  if(rows.slice(1).some(r=>r.length!==headers.length))throw new Error("Malformed CSV: row width differs from header");
  return rows.slice(1).map((r) => {
    const o: Record<string, string> = Object.create(null);
    headers.forEach((h, i) => { o[h] = (r[i] ?? "").trim(); });
    return o;
  });
}

export function normalizeHeader(s: string): string { return s.toLowerCase().replace(/[^a-z0-9]/g, ""); }

export function pick(row: Record<string, unknown>, aliases: string[]): string {
  const map = new Map(Object.keys(row).map((k) => [normalizeHeader(k), k]));
  for (const a of aliases) {
    const k = map.get(normalizeHeader(a));
    if (k !== undefined && row[k] != null && String(row[k]).trim() !== "") return String(row[k]).trim();
  }
  return "";
}
export function pickField(row: Record<string, unknown>, aliases: string[]): { value: string; field: string } {
  const map = new Map(Object.keys(row).map((k) => [normalizeHeader(k), k]));
  for (const a of aliases) {
    const k = map.get(normalizeHeader(a));
    if (k !== undefined && row[k] != null && String(row[k]).trim() !== "") return { value: String(row[k]).trim(), field: a };
  }
  return { value: "", field: "" };
}

/** SAP date+time (YYYYMMDD + HHMMSS), ISO datetime/date, DD.MM.YYYY. Returns epoch ms UTC or NaN. */
export function parseSapDateTime(date: string, time = ""): number {
  const d = (date ?? "").trim(), t = (time ?? "").trim();
  if (!d) return NaN;
  const hh=(value:string):number[]|null=>{
    if(!value)return [0,0,0];
    const m=/^(\d{2})(\d{2})(\d{2})$/.exec(value)||/^(\d{2}):(\d{2}):(\d{2})$/.exec(value)||/^(\d{2}):(\d{2})$/.exec(value);
    if(!m)return null;
    return [+m[1],+m[2],+(m[3]??0)];
  };
  const dt=/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(d);
  const sap=/^(\d{4})(\d{2})(\d{2})$/.exec(d);
  const european=/^(\d{2})\.(\d{2})\.(\d{4})$/.exec(d);
  if(!dt&&!sap&&!european)return NaN;
  const [y,mo,day]=dt?[+dt[1],+dt[2],+dt[3]]:sap?[+sap[1],+sap[2],+sap[3]]:[+european![3],+european![2],+european![1]];
  if(y<100||mo<1||mo>12||day<1||day>31)return NaN;
  const hm=dt?.[4]!==undefined?[+dt[4],+dt[5],+(dt[6]??0)]:hh(t);
  if(dt?.[4]!==undefined&&t){const separate=hh(t);if(!separate||separate.some((v,i)=>v!==hm?.[i]))return NaN;}
  if(!hm||hm[0]>23||hm[1]>59||hm[2]>59)return NaN;
  const ms=Date.UTC(y,mo-1,day,hm[0],hm[1],hm[2],Number((dt?.[7]??"").padEnd(3,"0")));
  const check=new Date(ms);if(check.getUTCDate()!==day||check.getUTCMonth()!==mo-1||check.getUTCFullYear()!==y)return NaN;
  const zone=dt?.[8];if(!zone||zone==="Z")return ms;
  const offset=zone.slice(1).replace(":","");const zh=+offset.slice(0,2),zm=+offset.slice(2);
  if(zh>23||zm>59)return NaN;
  return ms-(zone[0]==="+"?1:-1)*(zh*60+zm)*60000;
}
/** Evidence requires a complete clock, unlike CLI date-only convenience.
 * An embedded full clock and separate field must agree exactly to seconds. */
export function parseEvidenceDateTime(date:string,time=""):number {
  const d=(date??"").trim(),t=(time??"").trim();
  const complete=/^(?:\d{6}|\d{2}:\d{2}:\d{2})$/;
  if(t&&!complete.test(t))return NaN;
  if(/[T ]\d{2}:\d{2}/.test(d)){
    if(!/[T ]\d{2}:\d{2}:\d{2}/.test(d))return NaN;
  }else if(!t)return NaN;
  return parseSapDateTime(d,t);
}
export function iso(ms: number): string { return Number.isNaN(ms) ? "" : new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z"); }
export const HOUR = 3_600_000;
export function round1(n: number): number { return Math.round(n * 10) / 10; }
