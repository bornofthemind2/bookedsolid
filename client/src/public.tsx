import { useState, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { dayIn, fmtDay, money } from "../../shared/core.ts";
import { api, Check, Err, F, ItemTable, Loading, onSubmit, useAction, useApi, type Obj } from "./lib.tsx";

export const Logo = () => <><svg viewBox="0 0 26 24" aria-hidden="true"><path d="M1 2h24v6H1zM1 10h14v6H1zM1 18h19v4H1z" fill="#d3f04a" /></svg>BookedSolid</>;

function Gate({ children }: { children: ReactNode }) {
  return <div className="gate"><section className="pitch"><Link className="brand" to="/">{<Logo />}</Link><div><h1>Keep every crew booked and every job paid.</h1><p>Schedule and dispatch, estimates, invoices and customer updates for plumbing, HVAC, electrical, cleaning and other home service companies.</p></div>
    <div className="mini" aria-hidden="true"><div style={{ width: "62%" }} className="v" /><div style={{ width: "38%", marginLeft: "30%" }} /><div style={{ width: "50%", marginLeft: "46%" }} className="v" /><div style={{ width: "44%", marginLeft: "8%" }} /></div></section><section className="panel"><div>{children}</div></section></div>;
}

export function Login({ onDone }: { onDone: () => void }) {
  const [f, setF] = useState({ email: "", password: "" }); const { busy, error, run } = useAction();
  return <Gate><h1>Log in</h1><form onSubmit={onSubmit(() => run(async () => { await api("/login", "POST", f); onDone(); }))}><F label="Email"><input type="email" autoComplete="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></F><F label="Password"><input type="password" autoComplete="current-password" required value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></F><Err>{error}</Err><button className="btn go" disabled={busy}>Log in</button></form>
    <p>New here? <Link to="/signup">Create your company</Link></p><p className="muted small">Forgot your password? Ask your company's owner for a reset link.</p></Gate>;
}

export function Signup({ onDone }: { onDone: () => void }) {
  const [f, setF] = useState<Obj>({ company: "", trade: "", name: "", email: "", password: "", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "America/New_York" }); const { busy, error, run } = useAction(); const on = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  return <Gate><h1>Create your company</h1><form onSubmit={onSubmit(() => run(async () => { await api("/signup", "POST", f); onDone(); }))}><F label="Company name"><input required value={f.company} onChange={on("company")} /></F><F label="Trade"><select value={f.trade} onChange={on("trade")}><option value="">Choose one</option>{["Plumbing", "HVAC", "Electrical", "Cleaning", "Handyman", "Landscaping", "Other"].map((t) => <option key={t}>{t}</option>)}</select></F>
    <F label="Your name"><input autoComplete="name" required value={f.name} onChange={on("name")} /></F><F label="Email"><input type="email" autoComplete="email" required value={f.email} onChange={on("email")} /></F><F label="Password (at least 10 characters)"><input type="password" autoComplete="new-password" minLength={10} required value={f.password} onChange={on("password")} /></F><Err>{error}</Err><button className="btn go" disabled={busy}>Create company</button></form><p>Already have an account? <Link to="/login">Log in</Link></p></Gate>;
}

export function Invite({ onDone }: { onDone: () => void }) {
  const { token } = useParams(); const { data, error: e } = useApi<Obj>(`/invites/${token}`); const [password, setP] = useState(""); const { busy, error, run } = useAction();
  return <Gate>{!data ? e ? <p>This link has expired or was already used. Ask your company's owner for a new one.</p> : <Loading /> : <><h1>Welcome, {data.name}</h1><p>Set a password to join {data.company} as {data.email}.</p><form onSubmit={onSubmit(() => run(async () => { await api(`/invites/${token}`, "POST", { password }); onDone(); }))}><F label="Password (at least 10 characters)"><input type="password" autoComplete="new-password" minLength={10} required value={password} onChange={(x) => setP(x.target.value)} /></F><Err>{error}</Err><button className="btn go" disabled={busy}>Set password</button></form></>}</Gate>;
}

const Letterhead = ({ c }: { c: Obj }) => <header><h1>{c.name}</h1><p className="muted">{[c.address, c.phone, c.email].filter(Boolean).join(" | ")}</p></header>;

export function PublicEstimate() {
  const { token } = useParams(); const { data: e, error: le, reload } = useApi<Obj>(`/public/estimates/${token}`); const [pick, setPick] = useState(0); const [name, setName] = useState(""); const [ok, setOk] = useState(false); const { busy, error, run } = useAction();
  if (!e) return <div className="pub"><Loading error={le} /></div>;
  const open = e.status === "sent" && !e.expired; const shown = e.chosen ?? pick; const o = e.options[shown] ?? e.options[0];
  const decide = (body: Obj) => run(async () => { await api(`/public/estimates/${token}`, "POST", body); await reload(); });
  return <div className="pub"><Letterhead c={e.company} /><div className="card"><div className="hd"><h2>{e.title}</h2><span className="muted">Estimate #{e.number}</span></div><p>For {e.customer_name}{e.expires_on && `. Good until ${fmtDay(e.expires_on, { month: "long", day: "numeric", year: "numeric" })}`}</p>{e.message && <p className="pre">{e.message}</p>}
    {e.status === "approved" && <p className="note green">Approved and signed by {e.signed_name}. {e.company.name} will be in touch to schedule.</p>}{e.status === "declined" && <p className="note">You declined this estimate.</p>}{e.expired && <p className="note">This estimate has expired. Contact {e.company.name} for an updated one.</p>}
    {e.options.length > 1 && open && <div className="stack" role="radiogroup" aria-label="Choose an option">{e.options.map((x: Obj, n: number) => <label key={n} className={`opt ${pick === n ? "on" : ""}`}><span className="row"><input type="radio" name="o" checked={pick === n} onChange={() => setPick(n)} /><span className="strong">{x.name}</span><span className="right strong num">{money(x.total)}</span></span></label>)}</div>}
    <ItemTable items={o.items} t={o} /></div>
    {open && <form className="card noprint" onSubmit={onSubmit(() => decide({ decision: "approved", signed_name: name, option: shown, total: o.total }))}><h2>Approve this estimate</h2><F label="Type your full name to sign"><input required value={name} onChange={(x) => setName(x.target.value)} /></F><Check label={`I approve ${e.options.length > 1 ? o.name : "this work"} for ${money(o.total)}`} checked={ok} onChange={setOk} /><Err>{error}</Err><div className="row"><button className="btn go" disabled={busy || !ok}>Approve and sign</button><button type="button" className="btn" disabled={busy} onClick={() => confirm("Decline this estimate?") && decide({ decision: "declined" })}>Decline</button></div></form>}</div>;
}

export function PublicInvoice() {
  const { token } = useParams(); const [sp] = useSearchParams(); const { data: i, error: le } = useApi<Obj>(`/public/invoices/${token}`); const { busy, error, run } = useAction();
  if (!i) return <div className="pub"><Loading error={le} /></div>;
  const owed = i.total - i.paid;
  return <div className="pub"><Letterhead c={i.company} />{sp.get("paid") && owed > 0 && <p className="note green">Thanks. Your payment is being confirmed and will show here shortly.</p>}<div className="card"><div className="hd"><h2>{i.title}</h2><span className="muted">Invoice #{i.number}</span></div><p>For {i.customer_name}. Due {fmtDay(i.due_on, { month: "long", day: "numeric", year: "numeric" })}</p><ItemTable items={i.items} t={i} />
    {i.status === "void" ? <p className="note">This invoice was voided. You don't owe anything on it.</p> : owed <= 0 ? <p className="note green">Paid in full. Thank you!</p> : <dl className="kv sum num">{i.paid > 0 && <><dt>Paid</dt><dd>{money(i.paid)}</dd></>}<dt className="big">Balance due</dt><dd className="big">{money(owed)}</dd></dl>}<Err>{error}</Err>
    <div className="row noprint">{i.can_pay && <button className="btn go" disabled={busy} onClick={() => run(async () => location.assign((await api(`/public/invoices/${token}/checkout`, "POST")).url))}>Pay {money(owed)} by card</button>}<button className="btn" onClick={() => print()}>Print or save PDF</button></div>{!i.can_pay && i.status === "sent" && owed > 0 && <p className="muted">To pay, contact {i.company.name}{i.company.phone && ` at ${i.company.phone}`}.</p>}</div></div>;
}

export function Book() {
  const { slug } = useParams(); const { data, error: le } = useApi<Obj>(`/public/book/${slug}`); const [done, setDone] = useState(false); const { busy, error, run } = useAction(); const [f, setF] = useState<Obj>({ catalog_id: "", preferred_on: "", time_window: "any", name: "", email: "", phone: "", sms_ok: false, street: "", city: "", state: "", zip: "", notes: "" }); const on = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  if (!data) return <div className="pub"><Loading error={le} /></div>;
  if (done) return <div className="pub"><h1>Request sent</h1><p>{data.company.name} will contact you to confirm the time. Your appointment isn't final until they do.</p></div>;
  return <div className="pub"><header><h1>Request a visit from {data.company.name}</h1>{data.company.phone && <p className="muted">Or call <a href={`tel:${data.company.phone}`}>{data.company.phone}</a></p>}</header><form className="card" onSubmit={onSubmit(() => run(async () => { await api(`/public/book/${slug}`, "POST", { ...f, catalog_id: f.catalog_id || null }); setDone(true); scrollTo(0, 0); }))}>
    <h2>What do you need?</h2><div className="stack">{[...data.services, { id: "", name: "Something else", description: "Tell us about it below." }].map((x: Obj) => <label key={x.id} className={`opt ${f.catalog_id === x.id ? "on" : ""}`}><span className="row"><input type="radio" name="svc" checked={f.catalog_id === x.id} onChange={() => setF({ ...f, catalog_id: x.id })} /><span className="strong">{x.name}</span>{x.price > 0 && <span className="right num">{money(x.price)}</span>}</span>{x.description && <span className="muted small">{x.description}</span>}</label>)}</div>
    <F label={f.catalog_id ? "Anything we should know? (optional)" : "Describe the work"}><textarea required={!f.catalog_id} value={f.notes} onChange={on("notes")} /></F><h2>When?</h2><div className="g2"><F label="Preferred date"><input type="date" required min={dayIn(new Date(), data.company.timezone)} value={f.preferred_on} onChange={on("preferred_on")} /></F><F label="Time of day"><select value={f.time_window} onChange={on("time_window")}><option value="any">Any time</option><option value="morning">Morning</option><option value="afternoon">Afternoon</option></select></F></div>
    <h2>Where?</h2><F label="Street address"><input autoComplete="street-address" required value={f.street} onChange={on("street")} /></F><div className="g2"><F label="City"><input required value={f.city} onChange={on("city")} /></F><F label="State"><input required value={f.state} onChange={on("state")} /></F><F label="ZIP"><input autoComplete="postal-code" required value={f.zip} onChange={on("zip")} /></F></div>
    <h2>How do we reach you?</h2><div className="g2"><F label="Name"><input autoComplete="name" required value={f.name} onChange={on("name")} /></F><F label="Phone"><input type="tel" autoComplete="tel" required value={f.phone} onChange={on("phone")} /></F><F label="Email"><input type="email" autoComplete="email" required value={f.email} onChange={on("email")} /></F></div><Check label={`${data.company.name} may text me about my appointments. Message rates may apply.`} checked={f.sms_ok} onChange={(sms_ok) => setF({ ...f, sms_ok })} /><Err>{error}</Err><div><button className="btn go" disabled={busy}>Request visit</button></div></form></div>;
}

export function Rate() {
  const { token } = useParams(); const { data, error: le, reload } = useApi<Obj>(`/public/reviews/${token}`); const [rating, setR] = useState(0); const [review, setV] = useState(""); const { busy, error, run } = useAction();
  if (!data) return <div className="pub"><Loading error={le} /></div>;
  if (data.rating) return <div className="pub"><h1>Thanks for the feedback</h1><p>{data.company} can see your rating and comments.</p>{data.review_url && <p><a className="btn" href={data.review_url} rel="noreferrer">Post a public review too</a></p>}</div>;
  return <div className="pub"><h1>How did {data.company} do?</h1><form className="card" onSubmit={onSubmit(() => run(async () => { await api(`/public/reviews/${token}`, "POST", { rating, review }); await reload(); }))}><p>{data.title}</p>
    <div className="row" role="radiogroup" aria-label="Rating">{["Poor", "Fair", "Good", "Very good", "Excellent"].map((l, n) => <label key={l} className={`opt ${rating === n + 1 ? "on" : ""}`}><span className="row"><input type="radio" name="r" required checked={rating === n + 1} onChange={() => setR(n + 1)} />{n + 1}, {l}</span></label>)}</div>
    <F label="Anything to add? (optional)"><textarea value={review} onChange={(e) => setV(e.target.value)} /></F><Err>{error}</Err><div><button className="btn go" disabled={busy}>Send feedback</button></div></form></div>;
}
