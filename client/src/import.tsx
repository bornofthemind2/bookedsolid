import { useState } from "react";
import { guessColumns, parseCsv, type ImportField } from "../../shared/csv.ts";
import { api, Err, F, Modal, useAction, type Obj } from "./lib.tsx";

const LABELS: Record<ImportField, string> = { name: "Full name", first: "First name", last: "Last name", business: "Business", email: "Email", phone: "Phone", street: "Street", city: "City", state: "State", zip: "ZIP", notes: "Notes" };

export function ImportCustomers({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [rows, setRows] = useState<string[][]>([]); const [cols, setCols] = useState<Record<ImportField, number>>(guessColumns([]));
  const [result, setResult] = useState<{ added: number; skipped: number } | null>(null); const { busy, error, run } = useAction();
  const [header, ...body] = rows; const cell = (r: string[], f: ImportField) => (cols[f] >= 0 ? r[cols[f]] ?? "" : "");
  const people: Obj[] = body.map((r) => ({
    name: cell(r, "name") || [cell(r, "first"), cell(r, "last")].filter(Boolean).join(" ") || cell(r, "business"),
    business: cell(r, "business"), email: cell(r, "email"), phone: cell(r, "phone"), notes: cell(r, "notes"),
    street: cell(r, "street"), city: cell(r, "city"), state: cell(r, "state"), zip: cell(r, "zip"),
  })).filter((p) => p.name);
  const read = (file?: File) => file && run(async () => {
    setRows([]); setResult(null);
    if (file.size > 5_000_000) throw new Error("That file is too big. Split it into files under 5 MB.");
    const r = parseCsv(await file.text());
    if (r.length < 2) throw new Error("That file has no customers in it. Export your list as a CSV file with a heading row.");
    setRows(r); setCols(guessColumns(r[0]));
  });
  const go = () => run(async () => {
    let added = 0, skipped = body.length - people.length;
    // Sent in batches. Repeating a file is safe because known customers are skipped.
    for (let i = 0; i < people.length; i += 100) { const r = await api("/customers/import", "POST", { rows: people.slice(i, i + 100) }); added += r.added; skipped += r.skipped; }
    setResult({ added, skipped }); onDone();
  });
  return <Modal wide title="Import customers" onClose={onClose}><div className="stack">
    {result ? <><p className="note green">{result.added} added. {result.skipped} skipped because they were already here, had no name, or had details we couldn't read.</p><div><button className="btn go" onClick={onClose}>Done</button></div></> : <>
      <p>Save your spreadsheet as a CSV file with a heading row. Customers with an email or phone number you already have are skipped.</p>
      <F label="CSV file"><input type="file" accept=".csv,text/csv" onChange={(e) => read(e.target.files?.[0])} /></F>
      {header && <><h3>Match your columns</h3><div className="g2">{(Object.keys(LABELS) as ImportField[]).map((f) => <F key={f} label={LABELS[f]}><select value={cols[f]} onChange={(e) => setCols({ ...cols, [f]: Number(e.target.value) })}><option value={-1}>Not in file</option>{header.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}</select></F>)}</div>
        <h3>First few</h3><div className="scroll"><table><tbody>{people.slice(0, 4).map((p, i) => <tr key={i}><td className="strong">{p.name}</td><td>{p.phone}</td><td>{p.email}</td><td>{[p.street, p.city].filter(Boolean).join(", ")}</td></tr>)}</tbody></table></div>
        <p className="muted small">Imported customers won't get text messages until you record that they agreed to them.</p></>}
      <Err>{error}</Err><div className="row"><button className="btn go" disabled={busy || !people.length} onClick={go}>{busy ? "Working…" : `Import ${people.length} customers`}</button><button className="btn" onClick={onClose}>Cancel</button></div></>}
  </div></Modal>;
}
