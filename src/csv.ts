/** Tolerant CSV parsing: BOM, CRLF, quoted fields, delimiter sniffing (; , \t |) for ALV exports. */
export function parseCsv(text: string, mapHeaders?: (headers: string[]) => string[]): Record<string, string>[] {
  const clean = text.replace(/^\uFEFF/, "");
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? "";
  const delim = [";", ",", "\t", "|"]
    .map((d) => [d, firstLine.split(d).length] as const)
    .sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (quoted) {
      if (c === '"') { if (clean[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === delim) { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && clean[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((v) => v.trim() !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((v) => v.trim() !== "")) rows.push(row);
  const raw = (rows[0] ?? []).map((h) => h.trim());
  const headers = mapHeaders ? mapHeaders(raw) : raw;
  return rows.slice(1).map((r) => {
    const o: Record<string, string> = {};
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
  const hh = (s: string) => {
    const m = s.match(/^(\d{1,2}):?(\d{2})?:?(\d{2})?/);
    return m ? [+m[1], +(m[2] ?? 0), +(m[3] ?? 0)] : [0, 0, 0];
  };
  let m = d.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? hh(t)[0]), +(m[5] ?? hh(t)[1]), +(m[6] ?? hh(t)[2]));
  m = d.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) { const [h, mi, s] = hh(t); return Date.UTC(+m[1], +m[2] - 1, +m[3], h, mi, s); }
  m = d.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (m) { const [h, mi, s] = hh(t); return Date.UTC(+m[3], +m[2] - 1, +m[1], h, mi, s); }
  const parsed = Date.parse(d);
  return Number.isNaN(parsed) ? NaN : parsed;
}
export function iso(ms: number): string { return Number.isNaN(ms) ? "" : new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z"); }
export const HOUR = 3_600_000;
export function round1(n: number): number { return Math.round(n * 10) / 10; }
