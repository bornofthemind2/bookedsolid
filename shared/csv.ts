/** Parses CSV text, including quoted fields with commas, quotes and line breaks. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  const endRow = () => { row.push(cell); cell = ""; if (row.some((c) => c.trim())) rows.push(row.map((c) => c.trim())); row = []; };
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (src[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (ch === '"' && !cell.trim()) { quoted = true; cell = ""; }
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && src[i + 1] === "\n") i++; endRow(); }
    else cell += ch;
  }
  endRow();
  return rows;
}

export const IMPORT_FIELDS = {
  name: ["name", "full name", "customer", "customer name", "display name"], first: ["first name", "first"], last: ["last name", "last"],
  business: ["company", "business", "company name", "business name"], email: ["email", "email address", "e-mail"],
  phone: ["phone", "phone number", "mobile", "mobile number", "cell", "home number", "home phone"],
  street: ["street", "address", "street address", "address line 1", "street line 1"], city: ["city"], state: ["state", "province"],
  zip: ["zip", "zip code", "postal code", "zipcode"], notes: ["notes", "customer notes"],
} as const;
export type ImportField = keyof typeof IMPORT_FIELDS;

/** Best guess at which column holds each field; -1 when none matches. */
export function guessColumns(header: string[]): Record<ImportField, number> {
  const h = header.map((x) => x.toLowerCase().replace(/[_\s]+/g, " ").trim());
  return Object.fromEntries(Object.entries(IMPORT_FIELDS).map(([k, names]) => [k, names.map((n) => h.indexOf(n)).find((i) => i >= 0) ?? -1])) as any;
}
