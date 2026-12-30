import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Mark } from "./motion.tsx";
import { calcTotals, lineTotal, money, type JobStatus, type LineItem } from "../../shared/core.ts";

export type Obj = Record<string, any>;
export class ApiError extends Error { constructor(public status: number, m: string) { super(m); } }

export async function api<T = any>(path: string, method = "GET", body?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`/api${path}`, { method, headers: method === "GET" ? {} : { "Content-Type": "application/json" }, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  } catch { throw new ApiError(0, "No connection. Check your internet and try again."); }
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new ApiError(r.status, j?.error ?? "The server didn't respond properly. Try again.");
  return j;
}

export function useApi<T = any>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const seq = useRef(0);
  const reload = useCallback(async () => {
    if (!path) return;
    const n = ++seq.current;
    try { const d = await api<T>(path); if (n === seq.current) { setData(d); setError(null); } }
    catch (e) { if (n === seq.current) setError(e as ApiError); }
  }, [path]);
  useEffect(() => { reload(); addEventListener("bs:changed", reload); return () => { seq.current++; removeEventListener("bs:changed", reload); }; }, [reload]);
  return { data, error, reload };
}

/** Tells every list on screen to load again, for things created from the top bar. */
export const changed = () => dispatchEvent(new Event("bs:changed"));

export type Session = { user: Obj; company: Obj; services: Obj; app_url: string; new_bookings: number; new_leads: number; unread: number; alerts: number; clock: Obj | null };
export type CreateKind = "job" | "customer" | "lead" | "task" | "event" | "expense";
export const Ctx = createContext<{ s: Session; refresh: () => Promise<void>; toast: (m: string) => void; create: (kind: CreateKind, preset?: Obj) => void }>(null!);
export const useSession = () => useContext(Ctx);

/** Runs an action with a busy flag; failures land in `error`, or a toast when used without a form. */
export function useAction() {
  const { toast } = useContext(Ctx) ?? {};
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError("");
    try { await fn(); return true; } catch (e) { setError((e as Error).message); return false; } finally { setBusy(false); }
  };
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); return true; } catch (e) { toast((e as Error).message); return false; } finally { setBusy(false); }
  };
  return { busy, error, run, act };
}
export const onSubmit = (fn: () => void) => (e: FormEvent) => { e.preventDefault(); e.stopPropagation(); fn(); };

export const sentNote = (m: Obj | null | undefined) =>
  !m ? "No message sent: this customer has no email or texting consent."
    : m.status === "sent" ? `${m.channel === "sms" ? "Text" : "Email"} sent to ${m.recipient}.`
    : m.status === "off" ? "Saved. That message is turned off in Settings, so nothing was sent."
    : m.status === "failed" ? `Saved, but the message to ${m.recipient} failed to send.`
    : "Saved. No message went out because email and texting aren't set up yet.";

export const F = ({ label, children }: { label: string; children: ReactNode }) => <label className="f">{label}{children}</label>;
export const Check = ({ label, checked, onChange }: { label: ReactNode; checked: boolean; onChange: (v: boolean) => void }) =>
  <label className="c"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /><span>{label}</span></label>;
export const Err = ({ children }: { children: ReactNode }) => (children ? <p className="note red" role="alert">{children}</p> : null);
export const Loading = ({ error }: { error?: Error | null }) => <div className={`empty ${error ? "" : "load"}`} role="status">{error ? error.message : <><Mark size={44} loop /><span>Loading…</span></>}</div>;

export function Modal({ title, onClose, wide, children }: { title: string; onClose: () => void; wide?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} className={wide ? "wide" : ""} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }}><h2>{title}</h2>{children}</dialog>;
}

export const JOB_LABEL: Record<JobStatus, string> = { unscheduled: "Unscheduled", scheduled: "Scheduled", en_route: "On the way", in_progress: "In progress", completed: "Completed", canceled: "Canceled" };
const JOB_COLOR: Record<JobStatus, string> = { unscheduled: "amber", scheduled: "blue", en_route: "vis", in_progress: "vis", completed: "green", canceled: "" };
export const JobTag = ({ status }: { status: JobStatus }) => <span className={`tag ${JOB_COLOR[status]}`}>{JOB_LABEL[status]}</span>;
export const EstTag = ({ status }: { status: string }) => <span className={`tag ${{ sent: "blue", approved: "green", declined: "red" }[status] ?? ""}`}>{{ draft: "Draft", sent: "Waiting", approved: "Approved", declined: "Declined" }[status]}</span>;
export function invState(i: Obj, today: string): [string, string] {
  if (i.status === "void") return ["Void", ""];
  if (i.status === "draft") return ["Draft", ""];
  if (i.paid >= i.total) return ["Paid", "green"];
  if (i.due_on < today) return ["Overdue", "red"];
  return i.paid > 0 ? ["Part paid", "amber"] : ["Sent", "blue"];
}
export const InvTag = ({ i, today }: { i: Obj; today: string }) => { const [l, c] = invState(i, today); return <span className={`tag ${c}`}>{l}</span>; };
export const place = (a: Obj | null) => (a ? [a.street, a.city, [a.state, a.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ") : "");
export const mapUrl = (a: Obj) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place(a))}`;

/** Dollar input holding cents. Keeps what you type until you leave the field. */
export function Money({ value, onChange, ...rest }: { value: number; onChange: (c: number) => void; "aria-label"?: string; id?: string }) {
  const [text, setText] = useState<string | null>(null);
  return <input {...rest} inputMode="decimal" className="num" value={text ?? (value / 100).toFixed(2)} onFocus={(e) => e.target.select()}
    onChange={(e) => { const t = e.target.value.replace(/[^\d.]/g, ""); setText(t); onChange(Math.round((Number(t) || 0) * 100)); }} onBlur={() => setText(null)} />;
}

export const blankLine = (): LineItem => ({ name: "", description: "", qty: 1, price: 0, cost: 0, taxable: true });

export function LineEditor({ items, discount, taxBps, onItems, onDiscount }: { items: LineItem[]; discount: number; taxBps: number; onItems: (i: LineItem[]) => void; onDiscount: (d: number) => void }) {
  const { data: catalog } = useApi<Obj[]>("/catalog");
  const set = (n: number, p: Partial<LineItem>) => onItems(items.map((x, i) => (i === n ? { ...x, ...p } : x)));
  const cost = items.reduce((s, i) => s + Math.round(i.qty * i.cost), 0);
  const t = calcTotals(items, discount, taxBps);
  const net = t.subtotal - t.discount;
  return <div className="lines">
    {items.length > 0 && <div className="line head"><span>Item</span><span>Qty</span><span>Price</span><span>Your cost</span><span>Tax</span><span className="r">Total</span><span /></div>}
    {items.map((it, n) => <div className="line" key={n}>
      <input aria-label={`Item ${n + 1} name`} value={it.name} required placeholder="Item name" onChange={(e) => set(n, { name: e.target.value })} />
      <input aria-label={`Item ${n + 1} quantity`} type="number" min="0.01" step="0.01" required value={it.qty || ""} onChange={(e) => set(n, { qty: Number(e.target.value) })} />
      <Money aria-label={`Item ${n + 1} price`} value={it.price} onChange={(price) => set(n, { price })} />
      <Money aria-label={`Item ${n + 1} your cost`} value={it.cost} onChange={(cost) => set(n, { cost })} />
      <input className="chk" type="checkbox" aria-label={`Item ${n + 1} taxable`} checked={it.taxable} onChange={(e) => set(n, { taxable: e.target.checked })} />
      <span className="r num">{money(lineTotal(it))}</span>
      <button type="button" className="btn quiet sm" aria-label={`Remove item ${n + 1}`} onClick={() => onItems(items.filter((_, i) => i !== n))}>✕</button>
    </div>)}
    <div className="row">
      <select aria-label="Add from price book" style={{ width: 240 }} value="" onChange={(e) => {
        const c = catalog?.find((x) => x.id === e.target.value);
        if (c) onItems([...items, { name: c.name, description: c.description, qty: 1, price: c.price, cost: c.cost, taxable: c.taxable }]);
      }}><option value="">Add from price book…</option>{catalog?.map((c) => <option key={c.id} value={c.id}>{c.name} ({money(c.price)})</option>)}</select>
      <button type="button" className="btn" onClick={() => onItems([...items, blankLine()])}>Add custom line</button>
    </div>
    {items.length > 0 && <dl className="kv sum num">
      <dt>Subtotal</dt><dd>{money(t.subtotal)}</dd>
      <dt>Discount</dt><dd style={{ width: 110, justifySelf: "end" }}><Money aria-label="Discount" value={discount} onChange={onDiscount} /></dd>
      <dt>Tax ({taxBps / 100}%)</dt><dd>{money(t.tax)}</dd>
      <dt className="big">Total</dt><dd className="big">{money(t.total)}</dd>
      <dt>Margin</dt><dd className={net < cost ? "err" : ""}>{money(net - cost)}{net > 0 && ` (${Math.round(((net - cost) / net) * 100)}%)`}</dd>
    </dl>}
  </div>;
}

export function ItemTable({ items, t }: { items: LineItem[]; t: Obj }) {
  return <div className="stack"><div className="scroll"><table><thead><tr><th>Item</th><th className="r">Qty</th><th className="r">Price</th><th className="r">Total</th></tr></thead><tbody>
    {items.map((i, n) => <tr key={n}><td><span className="strong">{i.name}</span>{i.description && <div className="muted small pre">{i.description}</div>}</td><td className="r">{i.qty}</td><td className="r">{money(i.price)}</td><td className="r">{money(lineTotal(i))}</td></tr>)}
  </tbody></table></div>
    <dl className="kv sum num"><dt>Subtotal</dt><dd>{money(t.subtotal)}</dd>{t.discount > 0 && <><dt>Discount</dt><dd>−{money(t.discount)}</dd></>}<dt>Tax</dt><dd>{money(t.tax)}</dd><dt className="big">Total</dt><dd className="big">{money(t.total)}</dd></dl></div>;
}

/** Customer and service address pickers, with inline creation so booking a call never means leaving the form. */
export function CustomerPick({ customerId, addressId, onChange }: { customerId: string; addressId: string; onChange: (c: string, a: string) => void }) {
  const { data: list, reload } = useApi<Obj[]>("/customers");
  const { data: cust, reload: reloadCust } = useApi<Obj>(customerId ? `/customers/${customerId}` : null);
  const [adding, setAdding] = useState<"" | "customer" | "address">("");
  const known = cust?.id === customerId ? cust : null;
  useEffect(() => { if (known && !addressId && known.addresses[0]) onChange(customerId, known.addresses[0].id); }, [known]);
  return <><div className="g2">
    <F label="Customer"><select required value={customerId} onChange={(e) => (e.target.value === "+" ? setAdding("customer") : onChange(e.target.value, ""))}>
      <option value="">Choose a customer</option><option value="+">+ New customer</option>
      {known && !list?.some((c) => c.id === customerId) && <option value={customerId}>{known.name}</option>}
      {list?.map((c) => <option key={c.id} value={c.id}>{c.name}{c.business && ` (${c.business})`}</option>)}</select></F>
    <F label="Service address"><select value={addressId} disabled={!customerId} onChange={(e) => (e.target.value === "+" ? setAdding("address") : onChange(customerId, e.target.value))}>
      <option value="">None</option>{known?.addresses.map((a: Obj) => <option key={a.id} value={a.id}>{place(a)}</option>)}<option value="+">+ New address</option></select></F>
  </div>
    {adding === "customer" && <CustomerForm onClose={() => setAdding("")} onSaved={async (c) => { await reload(); setAdding(""); onChange(c.id, ""); }} />}
    {adding === "address" && <AddressForm customerId={customerId} onClose={() => setAdding("")} onSaved={async (a) => { await reloadCust(); setAdding(""); onChange(customerId, a.id); }} />}
  </>;
}

const AddressFields = ({ a, set }: { a: Obj; set: (p: Obj) => void }) => <>
  <F label="Street"><input value={a.street} onChange={(e) => set({ street: e.target.value })} /></F>
  <div className="g2"><F label="City"><input value={a.city} onChange={(e) => set({ city: e.target.value })} /></F><F label="State"><input value={a.state} onChange={(e) => set({ state: e.target.value })} /></F><F label="ZIP"><input value={a.zip} onChange={(e) => set({ zip: e.target.value })} /></F></div>
  <F label="Access notes"><input value={a.access_notes} placeholder="Gate code, parking, pets" onChange={(e) => set({ access_notes: e.target.value })} /></F></>;
const noAddress = { street: "", city: "", state: "", zip: "", access_notes: "" };

export function AddressForm({ customerId, onClose, onSaved }: { customerId: string; onClose: () => void; onSaved: (a: Obj) => void }) {
  const [a, setA] = useState<Obj>(noAddress); const { busy, error, run } = useAction();
  return <Modal title="New address" onClose={onClose}><form onSubmit={onSubmit(() => run(async () => onSaved(await api(`/customers/${customerId}/addresses`, "POST", a))))}>
    <AddressFields a={a} set={(p) => setA({ ...a, ...p })} /><Err>{error}</Err><Foot busy={busy} label="Save address" onClose={onClose} /></form></Modal>;
}
export const Foot = ({ busy, label, onClose }: { busy: boolean; label: string; onClose: () => void }) =>
  <div className="row"><button className="btn go" disabled={busy}>{label}</button><button type="button" className="btn" onClick={onClose}>Cancel</button></div>;

export function CustomerForm({ customer, onClose, onSaved }: { customer?: Obj; onClose: () => void; onSaved: (c: Obj) => void }) {
  const [c, setC] = useState<Obj>(customer ?? { name: "", business: "", email: "", phone: "", sms_ok: false, notes: "", source: "", tags: [] });
  const [a, setA] = useState<Obj>(noAddress); const { busy, error, run } = useAction();
  const set = (p: Obj) => setC({ ...c, ...p });
  return <Modal title={customer ? "Edit customer" : "New customer"} onClose={onClose}><form onSubmit={onSubmit(() => run(async () =>
    onSaved(customer ? await api(`/customers/${customer.id}`, "PATCH", c) : await api("/customers", "POST", { ...c, address: a.street ? a : null }))))}>
    <div className="g2"><F label="Name"><input required autoFocus value={c.name} onChange={(e) => set({ name: e.target.value })} /></F><F label="Business (optional)"><input value={c.business} onChange={(e) => set({ business: e.target.value })} /></F>
      <F label="Phone"><input type="tel" value={c.phone} onChange={(e) => set({ phone: e.target.value })} /></F><F label="Email"><input type="email" value={c.email} onChange={(e) => set({ email: e.target.value })} /></F></div>
    <Check label="Customer agreed to receive text messages" checked={c.sms_ok} onChange={(sms_ok) => set({ sms_ok })} />
    {!customer && <AddressFields a={a} set={(p) => setA({ ...a, ...p })} />}
    <TagInput tags={c.tags ?? []} onChange={(tags) => set({ tags })} />
    <F label="How they found you"><input value={c.source} onChange={(e) => set({ source: e.target.value })} /></F>
    <F label="Private notes"><textarea value={c.notes} onChange={(e) => set({ notes: e.target.value })} /></F>
    <Err>{error}</Err><Foot busy={busy} label={customer ? "Save changes" : "Add customer"} onClose={onClose} /></form></Modal>;
}

export function CopyLink({ url, label = "Copy customer link" }: { url: string; label?: string }) {
  const { toast } = useSession();
  return <button type="button" className="btn" onClick={() => navigator.clipboard.writeText(url).then(() => toast("Link copied."), () => prompt("Copy this link:", url))}>{label}</button>;
}

// ---------- Tags ----------
export const Tags = ({ tags }: { tags?: string[] }) => <>{tags?.map((t) => <span className="tag chip" key={t}>{t}</span>)}</>;
export function TagInput({ tags, onChange }: { tags: string[]; onChange: (t: string[]) => void }) {
  const { data: known } = useApi<string[]>("/tags"); const [text, setText] = useState(""); const id = useId();
  const add = (raw: string) => { const x = raw.replace(/,/g, "").trim().slice(0, 40); setText(""); if (x && !tags.some((t) => t.toLowerCase() === x.toLowerCase())) onChange([...tags, x].slice(0, 12)); };
  return <div className="stack" style={{ gap: 6 }}><F label="Tags"><input list={id} value={text} placeholder="VIP, Membership, Rental. Press Enter to add" onChange={(e) => (e.target.value.includes(",") || (!(e.nativeEvent as InputEvent).inputType?.startsWith("insertText") && known?.includes(e.target.value)) ? add(e.target.value) : setText(e.target.value))}
    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(text); } }} onBlur={() => add(text)} /></F><datalist id={id}>{known?.map((t) => <option key={t} value={t} />)}</datalist>
    {tags.length > 0 && <div className="row" style={{ gap: 6 }}>{tags.map((t) => <button type="button" className="tag chip" key={t} aria-label={`Remove tag ${t}`} onClick={() => onChange(tags.filter((x) => x !== t))}>{t} ✕</button>)}</div>}</div>;
}

// ---------- Checklists ----------
export type Step = { text: string; required?: boolean; done?: boolean };
export function StepsEditor({ steps, onChange, saved }: { steps: Step[]; onChange: (s: Step[]) => void; saved?: boolean }) {
  const { data: lists } = useApi<Obj[]>(saved ? "/checklists" : null); const set = (n: number, p: Partial<Step>) => onChange(steps.map((x, i) => (i === n ? { ...x, ...p } : x)));
  return <div className="stack" style={{ gap: 8 }}>
    {steps.map((x, n) => <div className="step" key={n}><input aria-label={`Step ${n + 1}`} value={x.text} placeholder="Shut off water" autoFocus={!x.text && n === steps.length - 1 && n > 0} onChange={(e) => set(n, { text: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); onChange([...steps, { text: "" }]); } }} />
      <Check label="Required" checked={!!x.required} onChange={(required) => set(n, { required })} /><button type="button" className="btn quiet sm" aria-label={`Remove step ${n + 1}`} onClick={() => onChange(steps.filter((_, i) => i !== n))}>✕</button></div>)}
    <div className="row"><button type="button" className="btn" onClick={() => onChange([...steps, { text: "" }])}>Add step</button>
      {saved && !!lists?.length && <select aria-label="Add a saved checklist" style={{ width: 230 }} value="" onChange={(e) => { const l = lists.find((x) => x.id === e.target.value); if (l) onChange([...steps.filter((x) => x.text.trim()), ...l.steps.map((x: Step) => ({ ...x, done: false }))]); }}><option value="">Add a saved checklist…</option>{lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>}</div></div>;
}

// ---------- Photos ----------
/** Shrinks a photo in the browser, so a 5 MB phone picture becomes a few hundred KB before it is sent. */
export async function shrink(file: File, side = 1600, max = 640_000): Promise<string> {
  const img = await createImageBitmap(file).catch(() => { throw new Error(`${file.name} isn't a photo this browser can open.`); });
  const c = document.createElement("canvas");
  for (let edge = side, q = 0.82; ; edge *= 0.8, q -= 0.06) {
    const k = Math.min(1, edge / Math.max(img.width, img.height)); c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
    const g = c.getContext("2d")!; g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
    const b64 = c.toDataURL("image/jpeg", Math.max(0.5, q)).split(",")[1];
    if (b64.length * 0.75 < max || edge < 500) { img.close(); return b64; }
  }
}
export function PhotoButton({ label, onPick, multiple, className = "btn", disabled }: { label: string; onPick: (f: File[]) => void; multiple?: boolean; className?: string; disabled?: boolean }) {
  return <label className={`${className} file`}><input type="file" accept="image/*" multiple={multiple} disabled={disabled} onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ""; if (f.length) onPick(f); }} />{label}</label>;
}

// ---------- Small pieces ----------
/** A button that opens a small menu. Closes on a choice, Escape, or a click elsewhere. */
export function Menu({ label, className = "btn", title, children }: { label: ReactNode; className?: string; title?: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false); const ref = useRef<HTMLDivElement>(null); const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); }, key = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); btn.current?.focus(); } };
    document.addEventListener("pointerdown", away); document.addEventListener("focusin", away); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("focusin", away); document.removeEventListener("keydown", key); };
  }, [open]);
  return <div className="menu" ref={ref}><button type="button" ref={btn} className={className} aria-expanded={open} title={title} aria-label={title} onClick={() => setOpen(!open)}>{label}</button>{open && <div className="pop">{children(() => setOpen(false))}</div>}</div>;
}
/** Ranked bars with the value written beside each one. */
export function Bars({ rows, format = money, empty }: { rows: { key: string; label: ReactNode; value: number; note?: string }[]; format?: (n: number) => string; empty: string }) {
  const max = Math.max(1, ...rows.map((x) => x.value)); if (!rows.length) return <p className="muted">{empty}</p>;
  return <ul className="plain bars">{rows.map((x) => <li key={x.key}><span className="bl">{x.label}</span><span className="bt"><i style={{ width: `${Math.max(0, x.value / max) * 100}%` }} /></span><span className="bv num">{format(x.value)}{x.note && <small className="muted"> {x.note}</small>}</span></li>)}</ul>;
}
export const hm = (ms: number) => { const m = Math.max(0, Math.round(ms / 60_000)); return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`; };
