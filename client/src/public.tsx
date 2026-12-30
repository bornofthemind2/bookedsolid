import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { Logo } from "./motion.tsx";
import { Tour } from "./tour.tsx";
import { addDays, dayIn, fmtDay, fmtTime, money, whenText } from "../../shared/core.ts";
import { api, Check, Err, F, invState, ItemTable, Loading, onSubmit, PhotoButton, place, shrink, useAction, useApi, type Obj } from "./lib.tsx";

function Gate({ children }: { children: ReactNode }) {
  return <div className="gate"><section className="pitch"><Link className="brand" to="/">{<Logo />}</Link><Tour /></section><section className="panel"><div>{children}</div></section></div>;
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

/** Draws a signature with a finger, pen or mouse. Optional: typing the name is what signs. */
function SignaturePad({ onChange }: { onChange: (png: string | null) => void }) {
  const ref = useRef<HTMLCanvasElement>(null); const last = useRef<[number, number] | null>(null); const [inked, setInked] = useState(false);
  const at = (e: PointerEvent) => { const c = ref.current!, b = c.getBoundingClientRect(); return [((e.clientX - b.left) / b.width) * c.width, ((e.clientY - b.top) / b.height) * c.height] as [number, number]; };
  const down = (e: PointerEvent) => { e.currentTarget.setPointerCapture(e.pointerId); last.current = at(e); };
  const move = (e: PointerEvent) => {
    if (!last.current) return; const g = ref.current!.getContext("2d")!, p = at(e);
    g.lineWidth = 4; g.lineCap = "round"; g.strokeStyle = "#12467e"; g.beginPath(); g.moveTo(...last.current); g.lineTo(...p); g.stroke(); last.current = p; if (!inked) setInked(true);
  };
  const up = () => { if (last.current && inked) onChange(ref.current!.toDataURL("image/png")); last.current = null; };
  const clear = () => { const c = ref.current!; c.getContext("2d")!.clearRect(0, 0, c.width, c.height); setInked(false); onChange(null); };
  return <div className="stack" style={{ gap: 6 }}><span className="small strong">Draw your signature (optional)</span><canvas ref={ref} className="pad" width={720} height={200} aria-label="Signature pad" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />{inked && <div><button type="button" className="btn sm" onClick={clear}>Clear</button></div>}</div>;
}

export function PublicEstimate() {
  const { token } = useParams(); const { data: e, error: le, reload } = useApi<Obj>(`/public/estimates/${token}`); const [pick, setPick] = useState(0); const [name, setName] = useState(""); const [ok, setOk] = useState(false); const [agree, setAgree] = useState(false); const [signature, setSig] = useState<string | null>(null); const { busy, error, run } = useAction();
  if (!e) return <div className="pub"><Loading error={le} /></div>;
  const open = e.status === "sent" && !e.expired; const shown = e.chosen ?? pick; const o = e.options[shown] ?? e.options[0]; const many = e.options.length > 1, side = many && e.layout === "side";
  const decide = (body: Obj) => run(async () => { await api(`/public/estimates/${token}`, "POST", body); await reload(); scrollTo(0, 0); });
  return <div className={`pub ${side ? "roomy" : ""}`}><Letterhead c={e.company} /><div className="card"><div className="hd"><h2>{e.title}</h2><span className="muted">Estimate #{e.number}</span></div><p>For {e.customer_name}{e.address && `, ${place(e.address)}`}{e.expires_on && `. Good until ${fmtDay(e.expires_on, { month: "long", day: "numeric", year: "numeric" })}`}</p>{e.message && <p className="pre">{e.message}</p>}
    {e.status === "approved" && <><p className="note green">Approved and signed by {e.signed_name}. {e.company.name} will be in touch to schedule.</p>{e.signature && <img className="sig" src={e.signature} alt="Signature" />}</>}{e.status === "declined" && <p className="note">You declined this estimate.</p>}{e.expired && <p className="note">This estimate has expired. Contact {e.company.name} for an updated one.</p>}
    {many && open && <div className={side ? "sideby" : "stack"} role="radiogroup" aria-label="Choose an option">{e.options.map((x: Obj, n: number) => <label key={n} className={`opt ${pick === n ? "on" : ""}`}>{x.photo && <img src={x.photo} alt="" />}<span className="row"><input type="radio" name="o" checked={pick === n} onChange={() => { setPick(n); setOk(false); }} /><span className="strong">{x.name}</span><span className="right strong num">{money(x.total)}</span></span>{x.description && <span className="pre">{x.description}</span>}</label>)}</div>}
    {(!many || !open) && (o.photo || o.description) && <div className="optinfo">{o.photo && <img src={o.photo} alt="" />}{o.description && <p className="pre">{o.description}</p>}</div>}
    {many && <h3>{o.name}</h3>}<ItemTable items={o.items} t={o} /></div>
    {open && <form className="card noprint" onSubmit={onSubmit(() => decide({ decision: "approved", signed_name: name, option: shown, total: o.total, consent: agree, signature }))}><h2>Approve this estimate</h2><F label="Type your full name to sign"><input required value={name} onChange={(x) => setName(x.target.value)} /></F><SignaturePad onChange={setSig} /><Check label={`I approve ${many ? o.name : "this work"} for ${money(o.total)}`} checked={ok} onChange={setOk} /><Check label="I agree to sign electronically and get records of this online" checked={agree} onChange={setAgree} /><Err>{error}</Err><div className="row"><button className="btn go" disabled={busy || !ok || !agree}>Approve and sign</button><button type="button" className="btn" disabled={busy} onClick={() => confirm("Decline this estimate?") && decide({ decision: "declined" })}>Decline</button></div></form>}</div>;
}

export function PublicInvoice() {
  const { token } = useParams(); const [sp] = useSearchParams(); const { data: i, error: le } = useApi<Obj>(`/public/invoices/${token}`); const { busy, error, run } = useAction();
  if (!i) return <div className="pub"><Loading error={le} /></div>;
  const owed = i.total - i.paid;
  return <div className="pub"><Letterhead c={i.company} />{sp.get("paid") && owed > 0 && <p className="note green">Thanks. Your payment is being confirmed and will show here shortly.</p>}<div className="card"><div className="hd"><h2>{i.title}</h2><span className="muted">Invoice #{i.number}</span></div><p>For {i.customer_name}. Due {fmtDay(i.due_on, { month: "long", day: "numeric", year: "numeric" })}</p>{(i.service_at || i.served_by || i.address) && <p className="muted">{[i.service_at && `Service on ${fmtDay(dayIn(i.service_at, i.company.timezone), { month: "long", day: "numeric", year: "numeric" })}`, i.served_by && `by ${i.served_by}`, i.address && `at ${place(i.address)}`].filter(Boolean).join(" ")}</p>}<ItemTable items={i.items} t={i} />
    {i.status === "void" ? <p className="note">This invoice was voided. You don't owe anything on it.</p> : owed <= 0 ? <p className="note green">Paid in full. Thank you!</p> : <dl className="kv sum num">{i.paid > 0 && <><dt>Paid</dt><dd>{money(i.paid)}</dd></>}<dt className="big">Balance due</dt><dd className="big">{money(owed)}</dd></dl>}<Err>{error}</Err>
    <div className="row noprint">{i.can_pay && <button className="btn go" disabled={busy} onClick={() => run(async () => location.assign((await api(`/public/invoices/${token}/checkout`, "POST")).url))}>Pay {money(owed)} by card</button>}<button className="btn" onClick={() => print()}>Print or save PDF</button></div>{!i.can_pay && i.status === "sent" && owed > 0 && <p className="muted">To pay, contact {i.company.name}{i.company.phone && ` at ${i.company.phone}`}.</p>}</div></div>;
}

/** Real openings for one service. The server checks again when the customer books. */
function Openings({ slug, service, days, tz, value, onChange }: { slug: string; service: string; days: number[]; tz: string; value: string; onChange: (day: string, start: string) => void }) {
  const today = dayIn(new Date(), tz), list = Array.from({ length: 28 }, (_, i) => addDays(today, i)).filter((d) => days.includes(new Date(`${d}T00:00:00Z`).getUTCDay())); const [day, setDay] = useState(list[0]);
  const { data, error } = useApi<string[]>(`/public/book/${slug}/slots?day=${day}&catalog_id=${service}`); const [seen, setSeen] = useState<{ d: string; s: string[] } | null>(null); useEffect(() => { if (data) setSeen({ d: day, s: data }); }, [data]);
  return <div className="stack"><div className="daystrip" role="group" aria-label="Day">{list.map((d) => <button type="button" key={d} aria-pressed={d === day} onClick={() => { setDay(d); setSeen(null); onChange(d, ""); }}><span>{fmtDay(d, { weekday: "short" })}</span><b>{fmtDay(d, { day: "numeric" })}</b><span>{fmtDay(d, { month: "short" })}</span></button>)}</div>
    {error ? <Err>{error.message}</Err> : !seen || seen.d !== day ? <p className="muted">Looking for open times…</p> : seen.s.length ? <div className="slots" role="group" aria-label="Open times">{seen.s.map((t) => <button type="button" key={t} aria-pressed={value === t} onClick={() => onChange(day, t)}><b>{fmtTime(t, tz)}</b></button>)}</div> : <p className="note">No open times that day. Try another.</p>}</div>;
}

export function Book() {
  const { slug } = useParams(); const { data, error: le } = useApi<Obj>(`/public/book/${slug}`); const [done, setDone] = useState<{ start_at: string | null } | null>(null); const { busy, error, run } = useAction(); const [pics, setPics] = useState<string[]>([]);
  const [f, setF] = useState<Obj>({ catalog_id: "", preferred_on: "", time_window: "any", start_at: "", name: "", email: "", phone: "", sms_ok: false, street: "", city: "", state: "", zip: "", notes: "" }); const on = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  if (!data) return <div className="pub"><Loading error={le} /></div>; const tz = data.company.timezone, live = data.mode === "instant" && !!f.catalog_id;
  if (done) return <div className="pub">{done.start_at ? <><h1>You're booked</h1><p>{data.company.name} will see you {whenText(done.start_at, data.arrival_minutes, tz)}.{data.company.phone && ` Need to change it? Call ${data.company.phone}.`}</p></> : <><h1>Request sent</h1><p>{data.company.name} will contact you to confirm the time. Your appointment isn't final until they do.</p></>}</div>;
  const send = () => run(async () => { if (live && !f.start_at) throw new Error("Choose a time first."); setDone(await api(`/public/book/${slug}`, "POST", { ...f, catalog_id: f.catalog_id || null, start_at: live ? f.start_at : null, photos: pics })); scrollTo(0, 0); });
  return <div className="pub"><header><h1>{data.mode === "instant" ? "Book" : "Request"} a visit from {data.company.name}</h1>{data.company.phone && <p className="muted">Or call <a href={`tel:${data.company.phone}`}>{data.company.phone}</a></p>}</header><form className="card" onSubmit={onSubmit(send)}>
    <h2>What do you need?</h2><div className="stack">{[...data.services, { id: "", name: "Something else", description: "Tell us about it below." }].map((x: Obj) => <label key={x.id} className={`opt ${f.catalog_id === x.id ? "on" : ""}`}><span className="row"><input type="radio" name="svc" checked={f.catalog_id === x.id} onChange={() => setF({ ...f, catalog_id: x.id, start_at: "" })} /><span className="strong">{x.name}</span>{x.price > 0 && <span className="right num">{money(x.price)}</span>}</span>{x.description && <span className="muted small">{x.description}</span>}</label>)}</div>
    <F label={f.catalog_id ? "Anything we should know? (optional)" : "Describe the work"}><textarea required={!f.catalog_id} value={f.notes} onChange={on("notes")} /></F>
    <div className="row"><PhotoButton multiple label="Add photos (up to 3)" disabled={busy || pics.length >= 3} onPick={(fs) => run(async () => { const next = await Promise.all(fs.slice(0, 3 - pics.length).map((x) => shrink(x, 1200, 480_000))); setPics([...pics, ...next]); })} />{pics.map((p, n) => <button type="button" key={n} className="thumbx" aria-label={`Remove photo ${n + 1}`} onClick={() => setPics(pics.filter((_, i) => i !== n))}><img src={`data:image/jpeg;base64,${p}`} alt="" />✕</button>)}</div>
    <h2>When?</h2>{live ? <Openings key={f.catalog_id} slug={slug!} service={f.catalog_id} days={data.work_days} tz={tz} value={f.start_at} onChange={(d, start_at) => setF({ ...f, preferred_on: d, start_at })} /> : <div className="g2"><F label="Preferred date"><input type="date" required min={dayIn(new Date(), tz)} value={f.preferred_on} onChange={on("preferred_on")} /></F><F label="Time of day"><select value={f.time_window} onChange={on("time_window")}><option value="any">Any time</option><option value="morning">Morning</option><option value="afternoon">Afternoon</option></select></F></div>}
    <h2>Where?</h2><F label="Street address"><input autoComplete="street-address" required value={f.street} onChange={on("street")} /></F><div className="g2"><F label="City"><input required value={f.city} onChange={on("city")} /></F><F label="State"><input required value={f.state} onChange={on("state")} /></F><F label="ZIP"><input autoComplete="postal-code" required value={f.zip} onChange={on("zip")} /></F></div>
    <h2>How do we reach you?</h2><div className="g2"><F label="Name"><input autoComplete="name" required value={f.name} onChange={on("name")} /></F><F label="Phone"><input type="tel" autoComplete="tel" required value={f.phone} onChange={on("phone")} /></F><F label="Email"><input type="email" autoComplete="email" required value={f.email} onChange={on("email")} /></F></div><Check label={`${data.company.name} may text me about my appointments. Message rates may apply.`} checked={f.sms_ok} onChange={(sms_ok) => setF({ ...f, sms_ok })} /><Err>{error}</Err><div><button className="btn go" disabled={busy}>{live ? "Book this time" : "Request visit"}</button></div></form></div>;
}

export function Contact() {
  const { slug } = useParams(); const { data: c, error: le } = useApi<Obj>(`/public/lead/${slug}`); const [done, setDone] = useState(false); const [f, setF] = useState<Obj>({ name: "", email: "", phone: "", sms_ok: false, notes: "" }); const { busy, error, run } = useAction(); const on = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  if (!c) return <div className="pub"><Loading error={le} /></div>;
  if (done) return <div className="pub"><h1>Thanks, we got it</h1><p>{c.name} will be in touch soon.</p></div>;
  return <div className="pub"><header><h1>Contact {c.name}</h1>{c.phone && <p className="muted">Or call <a href={`tel:${c.phone}`}>{c.phone}</a></p>}</header><form className="card" onSubmit={onSubmit(() => run(async () => { await api(`/public/lead/${slug}`, "POST", f); setDone(true); }))}><F label="What do you need help with?"><textarea required value={f.notes} onChange={on("notes")} /></F><div className="g2"><F label="Name"><input autoComplete="name" required value={f.name} onChange={on("name")} /></F><F label="Phone"><input type="tel" autoComplete="tel" value={f.phone} onChange={on("phone")} /></F><F label="Email"><input type="email" autoComplete="email" value={f.email} onChange={on("email")} /></F></div>
    <Check label={`${c.name} may text me about this. Message rates may apply.`} checked={f.sms_ok} onChange={(sms_ok) => setF({ ...f, sms_ok })} /><Err>{error}</Err><div><button className="btn go" disabled={busy}>Send</button></div></form></div>;
}

export function Portal() {
  const { token } = useParams(); const { data: d, error } = useApi<Obj>(`/public/portal/${token}`); if (!d) return <div className="pub"><Loading error={error} /></div>;
  const tz = d.company.timezone, today = dayIn(new Date(), tz), owed = d.invoices.reduce((n: number, i: Obj) => n + i.total - i.paid, 0), next = d.jobs.filter((j: Obj) => j.status !== "completed").reverse(), past = d.jobs.filter((j: Obj) => j.status === "completed"), waiting = d.estimates.filter((e: Obj) => e.status === "sent" && !(e.expires_on && e.expires_on < today));
  return <div className="pub"><Letterhead c={d.company} /><div className="card"><h2>Hello, {d.name}</h2><p>{[owed > 0 ? `You owe ${money(owed)}` : "You're all paid up", waiting.length > 0 && `${waiting.length} ${waiting.length === 1 ? "estimate is" : "estimates are"} waiting for your answer`].filter(Boolean).join(", and ")}.</p>{d.company.slug && <div><Link className="btn go" to={`/book/${d.company.slug}`}>Request a visit</Link></div>}</div>
    {next.length > 0 && <div className="card"><h2>Coming up</h2><ul className="plain log">{next.map((j: Obj) => <li key={j.number} className="feed"><span className="strong">{j.title}</span><span>{j.status === "scheduled" ? whenText(j.start_at, j.arrival_minutes, tz) : j.status === "en_route" ? "On the way now" : "Happening now"}</span></li>)}</ul></div>}
    {d.estimates.length > 0 && <div className="card"><h2>Estimates</h2><ul className="plain log">{d.estimates.map((e: Obj) => <li key={e.number} className="feed"><span><Link className="strong" to={`/e/${e.token}`}>{e.title}</Link> <span className="muted">#{e.number}</span></span><span>{e.status === "sent" ? (waiting.includes(e) ? "Waiting for you" : "Expired") : e.status === "approved" ? `Approved, ${money(e.total)}` : "Declined"}</span></li>)}</ul></div>}
    {d.invoices.length > 0 && <div className="card"><h2>Invoices</h2><ul className="plain log">{d.invoices.map((i: Obj) => { const [l, c] = invState(i, today); return <li key={i.number} className="feed"><span><Link className="strong" to={`/i/${i.token}`}>{i.title}</Link> <span className="muted">#{i.number}</span></span><span className="num">{money(i.total)} <span className={`tag ${c}`}>{l === "Sent" ? `Due ${fmtDay(i.due_on)}` : l}</span></span></li>; })}</ul></div>}
    {past.length > 0 && <div className="card"><h2>Past visits</h2><ul className="plain log">{past.map((j: Obj) => <li key={j.number} className="feed"><span>{j.title}</span><span>{fmtDay(dayIn(j.completed_at, tz), { month: "short", day: "numeric", year: "numeric" })}</span></li>)}</ul></div>}</div>;
}

export function Rate() {
  const { token } = useParams(); const { data, error: le, reload } = useApi<Obj>(`/public/reviews/${token}`); const [rating, setR] = useState(0); const [review, setV] = useState(""); const { busy, error, run } = useAction();
  if (!data) return <div className="pub"><Loading error={le} /></div>;
  if (data.rating) return <div className="pub"><h1>Thanks for the feedback</h1><p>{data.company} can see your rating and comments.</p>{data.review_url && <p><a className="btn" href={data.review_url} rel="noreferrer">Post a public review too</a></p>}</div>;
  return <div className="pub"><h1>How did {data.company} do?</h1><form className="card" onSubmit={onSubmit(() => run(async () => { await api(`/public/reviews/${token}`, "POST", { rating, review }); await reload(); }))}><p>{data.title}</p>
    <div className="row" role="radiogroup" aria-label="Rating">{["Poor", "Fair", "Good", "Very good", "Excellent"].map((l, n) => <label key={l} className={`opt ${rating === n + 1 ? "on" : ""}`}><span className="row"><input type="radio" name="r" required checked={rating === n + 1} onChange={() => setR(n + 1)} />{n + 1}, {l}</span></label>)}</div>
    <F label="Anything to add? (optional)"><textarea value={review} onChange={(e) => setV(e.target.value)} /></F><Err>{error}</Err><div><button className="btn go" disabled={busy}>Send feedback</button></div></form></div>;
}
