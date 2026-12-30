import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { addDays, dayIn, fmtDay, fmtWhen, money } from "../../shared/core.ts";
import { AddressForm, api, Bars, blankLine, Check, CopyLink, CustomerForm, CustomerPick, Err, EstTag, F, Foot, InvTag, invState, ItemTable, JobTag, LineEditor, Loading, mapUrl, Modal, Money, onSubmit, PhotoButton, place, sentNote, shrink, Tags, useAction, useApi, useSession, type Obj } from "./lib.tsx";
import { ImportCustomers } from "./import.tsx";
import { JobForm } from "./jobs.tsx";

export function Customers() {
  const [q, setQ] = useState(""); const [open, setOpen] = useState(false); const [imp, setImp] = useState(false); const nav = useNavigate();
  const { data, error, reload } = useApi<Obj[]>(`/customers?q=${encodeURIComponent(q)}`);
  return <div className="page"><div className="top"><h1>Customers</h1><input type="search" aria-label="Search customers" placeholder="Name, phone, email, street or tag" style={{ width: 280 }} value={q} onChange={(e) => setQ(e.target.value)} /><button className="btn" onClick={() => setImp(true)}>Import</button><button className="btn go" onClick={() => setOpen(true)}>New customer</button></div>
    <div className="card flush">{!data ? <Loading error={error} /> : !data.length ? <div className="empty">{q ? "No customers match." : "No customers yet. Add your first one, or import a list."}</div> : <div className="scroll"><table><thead><tr><th>Name</th><th>Contact</th><th>Address</th><th className="r">Jobs</th><th className="r">Owes</th></tr></thead><tbody>
      {data.map((c) => <tr key={c.id}><td><Link to={`/customers/${c.id}`}>{c.name}</Link>{c.business && <div className="muted small">{c.business}</div>} <Tags tags={c.tags} /></td><td>{c.phone}<div className="muted small">{c.email}</div></td><td>{[c.street, c.city].filter(Boolean).join(", ")}</td><td className="r">{c.job_count}</td><td className="r">{c.balance ? money(c.balance) : ""}</td></tr>)}</tbody></table></div>}</div>
    {imp && <ImportCustomers onClose={() => setImp(false)} onDone={reload} />}
    {open && <CustomerForm onClose={() => setOpen(false)} onSaved={(c) => nav(`/customers/${c.id}`)} />}</div>;
}

export function CustomerPage() {
  const { id } = useParams(); const nav = useNavigate(); const { s: { company }, toast, refresh, create } = useSession(); const tz = company.timezone; const today = dayIn(new Date(), tz);
  const { data: c, error, reload } = useApi<Obj>(`/customers/${id}`); const [open, setOpen] = useState(""); const { busy, act } = useAction();
  const [m, setM] = useState({ channel: "email", body: "" });
  const unread = !!c?.messages.some((x: Obj) => x.inbound && !x.read_at);
  useEffect(() => { if (unread) api(`/customers/${id}/read`, "POST").then(refresh, () => {}); }, [unread, id]);
  if (!c) return <Loading error={error} />;
  const done = () => { setOpen(""); reload(); };
  return <div className="page"><div className="top"><h1>{c.name}</h1><Tags tags={c.tags} />{c.archived && <span className="tag">Archived</span>}
    <button className="btn" onClick={() => setOpen("edit")}>Edit</button><button className="btn" onClick={() => create("task", { customer_id: c.id })}>New task</button><button className="btn" onClick={() => nav(`/estimates/new?customer=${id}`)}>New estimate</button><button className="btn go" onClick={() => setOpen("job")}>New job</button></div>
    <div className="cols"><div>
      <div className="card flush"><div className="hd"><h2>Jobs</h2></div>{c.jobs.length ? <div className="scroll"><table><tbody>{c.jobs.map((j: Obj) => <tr key={j.id}><td><Link to={`/jobs/${j.id}`}>{j.title}</Link></td><td>{j.start_at ? fmtWhen(j.start_at, tz) : "Not scheduled"}</td><td><JobTag status={j.status} /></td><td className="r">{money(j.total)}</td></tr>)}</tbody></table></div> : <div className="empty">No jobs yet.</div>}</div>
      {c.estimates.length > 0 && <div className="card flush"><div className="hd"><h2>Estimates</h2></div><div className="scroll"><table><tbody>{c.estimates.map((e: Obj) => <tr key={e.id}><td><Link to={`/estimates/${e.id}`}>#{e.number} {e.title}</Link></td><td><EstTag status={e.status} /></td><td className="r">{money(e.total)}</td></tr>)}</tbody></table></div></div>}
      {c.invoices.length > 0 && <div className="card flush"><div className="hd"><h2>Invoices</h2></div><div className="scroll"><table><tbody>{c.invoices.map((i: Obj) => <tr key={i.id}><td><Link to={`/invoices/${i.id}`}>#{i.number} {i.title}</Link></td><td><InvTag i={i} today={today} /></td><td className="r">{money(i.total)}</td></tr>)}</tbody></table></div></div>}
      <div className="card"><h2>Messages</h2><form onSubmit={onSubmit(() => act(async () => { toast(sentNote(await api(`/customers/${id}/messages`, "POST", m))); setM({ ...m, body: "" }); await reload(); }))}>
        <div className="row"><Check label="Email" checked={m.channel === "email"} onChange={() => setM({ ...m, channel: "email" })} /><Check label={c.sms_ok ? "Text" : "Text (customer hasn't agreed)"} checked={m.channel === "sms"} onChange={() => c.sms_ok && setM({ ...m, channel: "sms" })} /></div>
        <F label="Message"><textarea required maxLength={1500} value={m.body} onChange={(e) => setM({ ...m, body: e.target.value })} /></F><div><button className="btn" disabled={busy}>Send message</button></div></form>
        <ul className="plain log">{c.messages.map((x: Obj) => <li key={x.id}><div className="pre">{x.body}</div><div className="muted small">{x.channel === "sms" ? "Text" : "Email"} {x.inbound ? "from" : "to"} {x.recipient}, {fmtWhen(x.created_at, tz)}. {x.inbound ? "Received" : x.status === "sent" ? "Sent" : x.status === "failed" ? <span className="err">Failed: {x.error}</span> : "Not sent: messaging isn't set up"}</div></li>)}</ul></div>
    </div><div>
      <div className="card"><h2>Contact</h2>{c.business && <p>{c.business}</p>}{c.phone && <a href={`tel:${c.phone}`}>{c.phone}</a>}{c.email && <a href={`mailto:${c.email}`}>{c.email}</a>}<p className="muted small">{c.sms_ok ? "Agreed to text messages" : "Hasn't agreed to text messages"}</p>{c.source && <p className="small">Found you through: {c.source}</p>}</div>
      <div className="card"><div className="hd"><h2>Addresses</h2><button className="btn sm" onClick={() => setOpen("address")}>Add</button></div>{c.addresses.map((a: Obj) => <div key={a.id}><a href={mapUrl(a)} target="_blank" rel="noreferrer">{place(a)}</a><p className="small">{a.access_notes}</p></div>)}</div>
      <div className="card"><h2>Customer page</h2><p className="small">One private link where {c.name} can see every estimate, invoice and visit, with no login.</p><div className="row"><button className="btn" disabled={busy} onClick={() => act(async () => { const { url } = await api(`/customers/${id}/portal`, "POST"); await navigator.clipboard.writeText(url).then(() => toast("Link copied."), () => prompt("Copy this link:", url)); })}>Copy link</button><button className="btn" disabled={busy} onClick={() => act(async () => { const { url } = await api(`/customers/${id}/portal`, "POST"); setM({ ...m, body: `See your estimates, invoices and visits with ${company.name} here: ${url}` }); toast("Added to the message box. Review it and press Send."); })}>Put in a message</button></div></div>
      {c.notes && <div className="card"><h2>Private notes</h2><p className="pre">{c.notes}</p></div>}
      <div><button className="btn sm" disabled={busy} onClick={() => act(async () => { await api(`/customers/${id}`, "PATCH", { ...c, archived: !c.archived }); await reload(); })}>{c.archived ? "Restore customer" : "Archive customer"}</button></div>
    </div></div>
    {open === "edit" && <CustomerForm customer={c} onClose={() => setOpen("")} onSaved={done} />}{open === "address" && <AddressForm customerId={c.id} onClose={() => setOpen("")} onSaved={done} />}
    {open === "job" && <JobForm preset={{ customer_id: c.id }} onClose={() => setOpen("")} onSaved={(j) => nav(`/jobs/${j}`)} />}</div>;
}

export function Estimates() {
  const { data: all, error } = useApi<Obj[]>("/estimates"); const { s: { company } } = useSession(); const [tab, setTab] = useState(""); const data = all?.filter((e) => !tab || e.status === tab);
  return <div className="page"><div className="top"><h1>Estimates</h1><Link className="btn go" to="/estimates/new">New estimate</Link></div><div className="tabs">{[["", "All"], ["draft", "Drafts"], ["sent", "Waiting"], ["approved", "Won"], ["declined", "Lost"]].map(([k, l]) => <button key={k} aria-pressed={tab === k} onClick={() => setTab(k)}>{l}</button>)}</div><div className="card flush">{!data ? <Loading error={error} /> : !data.length ? <div className="empty">{tab ? "None right now." : "No estimates yet. Send one with up to four options for the customer to choose from."}</div> :
    <div className="scroll"><table><thead><tr><th>Estimate</th><th>Customer</th><th>Created</th><th>Status</th><th className="r">Total</th></tr></thead><tbody>{data.map((e) => <tr key={e.id}><td><Link to={`/estimates/${e.id}`}>{e.title}</Link><div className="muted small">#{e.number}</div></td><td>{e.customer_name}</td><td>{fmtDay(dayIn(e.created_at, company.timezone))}</td><td><EstTag status={e.status} /></td>
      <td className="r">{e.options.length > 1 && e.chosen === null ? `${money(Math.min(...e.options.map((o: Obj) => o.total)))} to ${money(Math.max(...e.options.map((o: Obj) => o.total)))}` : money(e.total)}</td></tr>)}</tbody></table></div>}</div></div>;
}

export function EstimateEdit() {
  const { id } = useParams(); const { data, error } = useApi<Obj>(id ? `/estimates/${id}` : null);
  return id && !data ? <Loading error={error} /> : <EstimateForm e={data ?? undefined} />;
}
function EstimateForm({ e }: { e?: Obj }) {
  const nav = useNavigate(); const [sp] = useSearchParams(); const { s: { company } } = useSession(); const { busy, error, run } = useAction();
  const [f, setF] = useState<Obj>(e ? { ...e, address_id: e.address_id ?? "" } : { customer_id: sp.get("customer") ?? "", address_id: "", title: "", message: "", expires_on: addDays(dayIn(new Date(), company.timezone), 30), options: [{ name: "Option 1", items: [blankLine()], discount: 0 }] });
  const set = (p: Obj) => setF((x) => ({ ...x, ...p })); const opt = (n: number, p: Obj) => set({ options: f.options.map((o: Obj, i: number) => (i === n ? { ...o, ...p } : o)) });
  return <form className="page" onSubmit={onSubmit(() => run(async () => { const b = { ...f, address_id: f.address_id || null, expires_on: f.expires_on || null }; const r = e ? await api(`/estimates/${e.id}`, "PUT", b) : await api("/estimates", "POST", b); nav(`/estimates/${e?.id ?? r.id}`); }))}>
    <div className="top"><h1>{e ? `Edit estimate #${e.number}` : "New estimate"}</h1></div>
    <div className="card"><CustomerPick customerId={f.customer_id} addressId={f.address_id} onChange={(customer_id, address_id) => set({ customer_id, address_id })} />
      <div className="g2"><F label="Title"><input required value={f.title} onChange={(x) => set({ title: x.target.value })} /></F><F label="Good until"><input type="date" value={f.expires_on ?? ""} onChange={(x) => set({ expires_on: x.target.value })} /></F></div>
      <F label="Message to the customer"><textarea value={f.message} onChange={(x) => set({ message: x.target.value })} /></F></div>
    {f.options.map((o: Obj, n: number) => <div className="card" key={n}><div className="hd"><div style={{ width: 260 }}><F label="Option name"><input required value={o.name} onChange={(x) => opt(n, { name: x.target.value })} /></F></div><div className="row">{o.photo_id ? <><img className="thumb" src={`/api/photos/${o.photo_id}`} alt={`Photo for ${o.name}`} /><button type="button" className="btn sm" onClick={() => opt(n, { photo_id: null })}>Remove photo</button></> : <PhotoButton className="btn sm" label="Add photo" onPick={([file]) => run(async () => opt(n, { photo_id: (await api("/photos", "POST", { data: await shrink(file, 1200) })).id }))} />}</div>{f.options.length > 1 && <button type="button" className="btn sm bad" onClick={() => set({ options: f.options.filter((_: Obj, i: number) => i !== n) })}>Remove option</button>}</div>
      <F label="What this option includes (optional)"><textarea value={o.description ?? ""} placeholder="Why someone would choose this one" onChange={(x) => opt(n, { description: x.target.value })} /></F>
      <LineEditor items={o.items} discount={o.discount} taxBps={e?.tax_bps ?? company.tax_bps} onItems={(items) => opt(n, { items })} onDiscount={(discount) => opt(n, { discount })} /></div>)}
    {f.options.length < 4 && <div><button type="button" className="btn" onClick={() => { const last = f.options.at(-1); set({ options: [...f.options, { name: `Option ${f.options.length + 1}`, description: "", photo_id: null, items: structuredClone(last.items), discount: last.discount }] }); }}>Add another option</button></div>}
    <Err>{error}</Err><Foot busy={busy} label="Save estimate" onClose={() => nav(e ? `/estimates/${e.id}` : "/estimates")} /></form>;
}

export function EstimatePage() {
  const { id } = useParams(); const nav = useNavigate(); const { toast, s: { company } } = useSession(); const { data: e, error, reload } = useApi<Obj>(`/estimates/${id}`); const { busy, act } = useAction(); const [decide, setDecide] = useState(false); const [opt, setOpt] = useState(0);
  if (!e) return <Loading error={error} />;
  return <div className="page"><div className="top"><h1>{e.title}</h1><EstTag status={e.status} />{e.status !== "approved" && <Link className="btn" to={`/estimates/${id}/edit`}>Edit</Link>}{e.status === "sent" && <CopyLink url={e.url} />}
    {["draft", "sent"].includes(e.status) && <><button className="btn" disabled={busy} onClick={() => act(async () => location.assign((await api(`/estimates/${id}/send`, "POST", { quiet: true })).url))}>Present in person</button><button className="btn" onClick={() => setDecide(true)}>Record answer</button></>}
    {["draft", "sent"].includes(e.status) && <button className="btn go" disabled={busy} onClick={() => act(async () => { toast(sentNote((await api(`/estimates/${id}/send`, "POST")).message)); await reload(); })}>{e.status === "sent" ? "Send again" : "Send to customer"}</button>}
    {e.job_id ? <Link className="btn" to={`/jobs/${e.job_id}`}>View job</Link> : e.status === "approved" && <button className="btn go" disabled={busy} onClick={() => act(async () => nav(`/jobs/${(await api(`/estimates/${id}/job`, "POST")).id}`))}>Create job</button>}</div>
    {e.status === "approved" && <p className="note green">Approved{e.signed_name.endsWith("not signed)") ? ":" : " and signed by"} {e.signed_name}, {fmtWhen(e.decided_at, company.timezone)}.</p>}{e.signature && <div className="card"><h2>Signature</h2><img className="sig" src={e.signature} alt={`Signature of ${e.signed_name}`} /></div>}
    <div className="card"><p>Estimate #{e.number} for <Link to={`/customers/${e.customer_id}`}>{e.customer_name}</Link>{e.expires_on && `, good until ${fmtDay(e.expires_on)}`}</p>{e.message && <p className="pre">{e.message}</p>}</div>
    {e.options.map((o: Obj, n: number) => <div className="card" key={n}><div className="hd"><h2>{o.name}</h2>{e.chosen === n && <span className="tag green">Customer's choice</span>}</div>{(o.photo_id || o.description) && <div className="optinfo">{o.photo_id && <img src={`/api/photos/${o.photo_id}`} alt="" />}{o.description && <p className="pre">{o.description}</p>}</div>}<ItemTable items={o.items} t={o} /></div>)}
    {decide && <Modal title="Record the customer's answer" onClose={() => setDecide(false)}><div className="stack"><p>Use this when they told you by phone or in person. It's recorded under your name, not as their signature.</p>{e.options.length > 1 && <F label="Which option"><select value={opt} onChange={(x) => setOpt(Number(x.target.value))}>{e.options.map((o: Obj, n: number) => <option key={n} value={n}>{o.name}, {money(o.total)}</option>)}</select></F>}
      <div className="row"><button className="btn go" disabled={busy} onClick={() => act(async () => { await api(`/estimates/${id}/decide`, "POST", { decision: "approved", option: opt }); setDecide(false); await reload(); })}>They said yes</button><button className="btn" disabled={busy} onClick={() => act(async () => { await api(`/estimates/${id}/decide`, "POST", { decision: "declined" }); setDecide(false); await reload(); })}>They said no</button><button className="btn quiet" onClick={() => setDecide(false)}>Cancel</button></div></div></Modal>}</div>;
}

export function Invoices() {
  const { data, error } = useApi<Obj[]>("/invoices"); const { s: { company } } = useSession(); const today = dayIn(new Date(), company.timezone); const [tab, setTab] = useState("All");
  const rows = data?.filter((i) => tab === "All" || invState(i, today)[0] === tab);
  return <div className="page"><div className="top"><h1>Invoices</h1></div><div className="tabs">{["All", "Draft", "Sent", "Overdue", "Part paid", "Paid"].map((t) => <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>{t}</button>)}</div>
    <div className="card flush">{!rows ? <Loading error={error} /> : !rows.length ? <div className="empty">{tab === "All" ? "No invoices yet. Open a job and choose Create invoice." : "None right now."}</div> : <div className="scroll"><table><thead><tr><th>Invoice</th><th>Customer</th><th>Due</th><th>Status</th><th className="r">Total</th><th className="r">Balance</th></tr></thead><tbody>
      {rows.map((i) => <tr key={i.id}><td><Link to={`/invoices/${i.id}`}>{i.title}</Link><div className="muted small">#{i.number}</div></td><td>{i.customer_name}</td><td>{fmtDay(i.due_on)}</td><td><InvTag i={i} today={today} /></td><td className="r">{money(i.total)}</td><td className="r">{i.status === "void" ? "" : money(i.total - i.paid)}</td></tr>)}</tbody></table></div>}</div></div>;
}

export function InvoicePage() {
  const { id } = useParams(); const { toast, s: { company, user } } = useSession(); const { data: i, error, reload } = useApi<Obj>(`/invoices/${id}`); const { busy, act } = useAction(); const [pay, setPay] = useState(false);
  if (!i) return <Loading error={error} />;
  const owed = i.total - i.paid; const live = i.status !== "void";
  return <div className="page"><div className="top"><h1>Invoice #{i.number}</h1><InvTag i={i} today={dayIn(new Date(), company.timezone)} />{i.status === "sent" && <CopyLink url={i.url} />}
    {live && owed > 0 && <button className="btn" onClick={() => setPay(true)}>Record payment</button>}{live && <button className="btn go" disabled={busy} onClick={() => act(async () => { toast(sentNote((await api(`/invoices/${id}/send`, "POST")).message)); await reload(); })}>{i.status === "sent" ? "Send again" : "Send to customer"}</button>}</div>
    <div className="cols"><div><div className="card"><h2>{i.title}</h2><ItemTable items={i.items} t={i} /></div></div><div>
      <div className="card"><dl className="kv num"><dt>Customer</dt><dd><Link to={`/customers/${i.customer_id}`}>{i.customer_name}</Link></dd>{i.job_id && <><dt>Job</dt><dd><Link to={`/jobs/${i.job_id}`}>View job</Link></dd></>}<dt>Due</dt><dd>{fmtDay(i.due_on)}</dd><dt>Paid</dt><dd>{money(i.paid)}</dd>{live && <><dt className="big">Balance</dt><dd className="big">{money(owed)}</dd></>}</dl></div>
      {i.payments.length > 0 && <div className="card"><h2>Payments</h2><ul className="plain log">{i.payments.map((p: Obj) => <li key={p.id}><span className="strong">{money(p.amount)}</span> by {p.method}{p.reference && ` (${p.reference})`}<div className="muted small">{fmtWhen(p.received_at, company.timezone)}</div></li>)}</ul></div>}
      {user.role === "owner" && live && !i.paid && <div><button className="btn sm bad" disabled={busy} onClick={() => confirm("Void this invoice? The customer's link will show it as void.") && act(async () => { await api(`/invoices/${id}/void`, "POST"); await reload(); })}>Void invoice</button></div>}</div></div>
    {pay && <PayForm id={id!} owed={owed} onClose={() => setPay(false)} onSaved={() => { setPay(false); reload(); }} />}</div>;
}
function PayForm({ id, owed, onClose, onSaved }: { id: string; owed: number; onClose: () => void; onSaved: () => void }) {
  const [p, setP] = useState({ amount: owed, method: "check", reference: "", receipt: false }); const { busy, error, run } = useAction(); const { toast } = useSession();
  return <Modal title="Record payment" onClose={onClose}><form onSubmit={onSubmit(() => run(async () => { const r = await api(`/invoices/${id}/payments`, "POST", p); if (p.receipt) toast(sentNote(r.message)); onSaved(); }))}><p>This records money you've already received. It doesn't charge a card.</p>
    <div className="g2"><F label="Amount"><Money value={p.amount} onChange={(amount) => setP({ ...p, amount })} /></F><F label="Method"><select value={p.method} onChange={(e) => setP({ ...p, method: e.target.value })}><option value="check">Check</option><option value="cash">Cash</option><option value="card">Card</option><option value="transfer">Bank transfer</option></select></F></div>
    <F label="Reference (optional)"><input placeholder="Check number" value={p.reference} onChange={(e) => setP({ ...p, reference: e.target.value })} /></F><Check label="Send the customer a receipt" checked={p.receipt} onChange={(receipt) => setP({ ...p, receipt })} /><Err>{error}</Err><Foot busy={busy} label="Record payment" onClose={onClose} /></form></Modal>;
}

export function Plans() {
  const { data, error, reload } = useApi<Obj[]>("/plans"); const [edit, setEdit] = useState<Obj | null>(null); const nav = useNavigate(); const { busy, act } = useAction(); const { s: { company } } = useSession(); const today = dayIn(new Date(), company.timezone);
  return <div className="page"><div className="top"><h1>Service plans</h1><button className="btn go" onClick={() => setEdit({})}>New plan</button></div><div className="card flush">{!data ? <Loading error={error} /> : !data.length ? <div className="empty">Set up repeat work here, like a tune-up every 6 months, and turn each visit into a job when it comes due.</div> :
    <div className="scroll"><table><thead><tr><th>Plan</th><th>Customer</th><th>Repeats</th><th>Next visit</th><th /></tr></thead><tbody>{data.map((p) => <tr key={p.id}><td><button className="btn quiet sm" onClick={() => setEdit(p)}>{p.name}</button></td><td>{p.customer_name}</td><td>Every {p.interval_months === 1 ? p.interval_unit : `${p.interval_months} ${p.interval_unit}s`}</td><td>{fmtDay(p.next_due, { month: "short", day: "numeric", year: "numeric" })} {!p.active ? <span className="tag">Paused</span> : p.next_due < today && <span className="tag red">Late</span>}</td>
      <td className="r">{p.active && <button className="btn sm" disabled={busy} onClick={() => act(async () => nav(`/jobs/${(await api(`/plans/${p.id}/visit`, "POST", { next_due: p.next_due })).id}`))}>Create visit</button>}</td></tr>)}</tbody></table></div>}</div>
    {edit && <PlanForm p={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}</div>;
}
function PlanForm({ p, onClose, onSaved }: { p: Obj; onClose: () => void; onSaved: () => void }) {
  const { s: { company } } = useSession(); const { busy, error, run } = useAction();
  const [f, setF] = useState<Obj>({ customer_id: "", name: "", interval_months: 6, interval_unit: "month", items: [], next_due: dayIn(new Date(), company.timezone), active: true, ...p, address_id: p.address_id ?? "" }); const set = (x: Obj) => setF((o) => ({ ...o, ...x }));
  return <Modal wide title={p.id ? "Edit plan" : "New plan"} onClose={onClose}><form onSubmit={onSubmit(() => run(async () => { await api(p.id ? `/plans/${p.id}` : "/plans", p.id ? "PUT" : "POST", { ...f, address_id: f.address_id || null }); onSaved(); }))}>
    <CustomerPick customerId={f.customer_id} addressId={f.address_id} onChange={(customer_id, address_id) => set({ customer_id, address_id })} />
    <div className="g2"><F label="Plan name"><input required value={f.name} onChange={(e) => set({ name: e.target.value })} /></F><F label="Repeat every"><div className="row" style={{ flexWrap: "nowrap" }}><input type="number" aria-label="Number" min={1} max={24} required value={f.interval_months || ""} onChange={(e) => set({ interval_months: Number(e.target.value) })} /><select aria-label="Unit" value={f.interval_unit} onChange={(e) => set({ interval_unit: e.target.value })}><option value="week">weeks</option><option value="month">months</option></select></div></F><F label="Next visit due"><input type="date" required value={f.next_due} onChange={(e) => set({ next_due: e.target.value })} /></F></div>
    <h3>Included on each visit</h3><LineEditor items={f.items} discount={0} taxBps={company.tax_bps} onItems={(items) => set({ items })} onDiscount={() => {}} />
    <Check label="Active" checked={f.active} onChange={(active) => set({ active })} /><Err>{error}</Err><Foot busy={busy} label="Save plan" onClose={onClose} /></form></Modal>;
}

export function Bookings() {
  const { data, error, reload } = useApi<Obj[]>("/bookings"); const nav = useNavigate(); const { busy, act } = useAction(); const { s, refresh } = useSession(); const link = `${s.app_url}/book/${s.company.slug}`;
  return <div className="page"><div className="top"><h1>Booking requests</h1><CopyLink url={link} label="Copy booking page link" /><a className="btn" href={`/book/${s.company.slug}`} target="_blank">Preview page</a></div>
    {!s.company.booking_enabled && <p className="note">Online booking is turned off in Settings.</p>}
    <div className="stack">{!data ? <Loading error={error} /> : !data.length ? <div className="card empty">Requests from your booking page land here. Share the link on your website or social profiles.</div> : data.map((b) => <div className="card" key={b.id}><div className="hd"><h2>{b.service}</h2>{b.status !== "new" && <span className="tag">{b.status === "converted" ? "Job created" : "Dismissed"}</span>}</div>
      <p><span className="strong">{b.name}</span>, <a href={`tel:${b.phone}`}>{b.phone}</a>, {b.email}<br />{place(b)}<br />Wants {fmtDay(b.preferred_on)}, {{ morning: "morning", afternoon: "afternoon", any: "any time" }[b.time_window as string]}</p>{b.notes && <p className="pre">{b.notes}</p>}{b.photos.length > 0 && <div className="photos">{b.photos.map((p: string) => <a key={p} href={`/api/photos/${p}`} target="_blank"><img src={`/api/photos/${p}`} alt="Photo from the customer" loading="lazy" /></a>)}</div>}
      {b.status === "new" ? <div className="row"><button className="btn go" disabled={busy} onClick={() => act(async () => { const r = await api(`/bookings/${b.id}/convert`, "POST"); await refresh(); nav(`/jobs/${r.id}`); })}>Create job</button><button className="btn" disabled={busy} onClick={() => act(async () => { await api(`/bookings/${b.id}/dismiss`, "POST"); await Promise.all([reload(), refresh()]); })}>Dismiss</button></div> : b.job_id && <Link to={`/jobs/${b.job_id}`}>View job</Link>}</div>)}</div></div>;
}

export function Inbox() {
  const { data, error } = useApi<Obj[]>("/inbox"); const { s } = useSession();
  return <div className="page"><h1>Inbox</h1>{!s.services.sms && !s.services.email && <p className="note">Email and texting aren't set up on this server, so messages are saved here but not delivered.</p>}
    <div className="card flush">{!data ? <Loading error={error} /> : !data.length ? <div className="empty">Confirmations, reminders and customer replies show up here.</div> : <div className="scroll"><table><tbody>{data.map((m) => <tr key={m.customer_id}><td><Link to={`/customers/${m.customer_id}`}>{m.customer_name}</Link> {m.unread > 0 && <span className="tag vis">{m.unread} new</span>}<div className="small">{m.inbound ? "" : "You: "}{m.body.length > 140 ? `${m.body.slice(0, 140)}…` : m.body}</div></td><td className="r muted small">{fmtWhen(m.created_at, s.company.timezone)}</td></tr>)}</tbody></table></div>}</div></div>;
}

const Stars = ({ n }: { n: number }) => <span className="stars" role="img" aria-label={`${n} of 5`}>{[1, 2, 3, 4, 5].map((i) => <svg key={i} viewBox="0 0 24 24" className={i <= n ? "on" : ""} aria-hidden="true"><path d="M12 2.6l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.5l-5.9 3.1 1.2-6.5L2.5 9.5l6.6-.9z" /></svg>)}</span>;

export function Reviews() {
  const { data, error } = useApi<Obj[]>("/reviews"); const { s: { company } } = useSession(); const avg = data?.length ? data.reduce((n, r) => n + r.rating, 0) / data.length : 0;
  return <div className="page"><h1>Reviews</h1>{!company.review_url && <p className="note">Add your public review page in <Link to="/settings">Settings</Link> and customers will be offered the link after they rate a job.</p>}
    {avg > 0 && <div className="stats"><div><b>{avg.toFixed(1)} of 5</b>average rating</div><div><b>{data!.length}</b>{data!.length === 1 ? "review" : "reviews"}</div></div>}
    {avg > 0 && <div className="card"><Bars empty="" format={String} rows={[5, 4, 3, 2, 1].map((n) => ({ key: String(n), label: `${n} ${n === 1 ? "star" : "stars"}`, value: data!.filter((r) => r.rating === n).length }))} /></div>}
    <div className="card flush">{!data ? <Loading error={error} /> : !data.length ? <div className="empty">When a job is finished, the customer gets a link to rate it. Their feedback lands here.</div> : <div className="scroll"><table><tbody>{data.map((r) => <tr key={r.id}><td style={{ whiteSpace: "nowrap" }}><Stars n={r.rating} /></td><td><Link to={`/jobs/${r.id}`}>{r.title}</Link><div className="muted small">{r.customer_name}{r.techs.length > 0 && `, served by ${r.techs.map((t: Obj) => t.name).join(", ")}`}</div>{r.review && <p className="pre">{r.review}</p>}</td><td className="r muted small">{fmtDay(dayIn(r.reviewed_at, company.timezone))}</td></tr>)}</tbody></table></div>}</div></div>;
}
