import { useEffect, useRef, useState, type DragEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { JobTrack } from "./motion.tsx";
import { addDays, addMonths, ARRIVALS, dayIn, fmtDay, fmtTime, fmtWhen, JOB_STATUSES, RANGES, whenText, JOB_TRANSITIONS, lineTotal, money, timeIn, zoned, type JobStatus } from "../../shared/core.ts";
import { EventForm, ExpenseForm, JobPhotos, TaskForm, TaskList } from "./ops.tsx";
import { api, Check, CustomerPick, Err, F, Foot, hm, InvTag, JOB_LABEL, JobTag, LineEditor, Loading, mapUrl, Modal, onSubmit, place, sentNote, StepsEditor, TagInput, Tags, useAction, useApi, useSession, type Obj, type Step } from "./lib.tsx";

const REPEATS: Record<string, [string, Obj]> = { w1: ["Every week", { unit: "week", every: 1 }], w2: ["Every 2 weeks", { unit: "week", every: 2 }], m1: ["Every month", { unit: "month", every: 1 }], m3: ["Every 3 months", { unit: "month", every: 3 }], m6: ["Every 6 months", { unit: "month", every: 6 }], y1: ["Every year", { unit: "month", every: 12 }] };

/** Suggests times when the chosen crew, or anyone, is free. */
function FindTime({ crew, team, onPick }: { crew: string[]; team: Obj[]; onPick: (s: Obj) => void }) {
  const { s: { company } } = useSession(); const tz = company.timezone; const [q, setQ] = useState({ range: "week", minutes: 120, part: "any" }); const [picked, setPicked] = useState("");
  const { data, error } = useApi<Obj[]>(`/openings?${new URLSearchParams({ range: q.range, minutes: String(q.minutes), part: q.part, crew: crew.join(",") })}`);
  return <div className="find"><div className="g2"><F label="When"><select value={q.range} onChange={(e) => setQ({ ...q, range: e.target.value })}>{Object.entries(RANGES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></F>
    <F label="How long"><select value={q.minutes} onChange={(e) => setQ({ ...q, minutes: Number(e.target.value) })}>{[30, 60, 90, 120, 180, 240, 360, 480].map((m) => <option key={m} value={m}>{m < 60 ? `${m} minutes` : `${m / 60} ${m === 60 ? "hour" : "hours"}`}</option>)}</select></F>
    <F label="Suits the customer"><select value={q.part} onChange={(e) => setQ({ ...q, part: e.target.value })}><option value="any">Any time</option><option value="morning">Mornings</option><option value="afternoon">Afternoons</option></select></F></div>
    {!data ? <p className="muted">{error?.message ?? "Looking…"}</p> : !data.length ? <p className="note">Nothing is free then{crew.length > 0 && " for this crew"}. Try a longer range or a shorter visit.</p> : <div className="slots" role="group" aria-label="Open times">{data.map((x) => <button type="button" key={x.start_at + x.crew} aria-pressed={picked === x.start_at + x.crew} onClick={() => { setPicked(x.start_at + x.crew); onPick(x); }}><b>{fmtDay(dayIn(x.start_at, tz))}</b>{fmtTime(x.start_at, tz)}<span className="muted small">{x.crew.map((id: string) => team.find((t) => t.id === id)?.name.split(" ")[0]).join(", ")}</span></button>)}</div>}
    <p className="muted small">{crew.length ? "Shows times when everyone ticked under Crew is free." : "Tick people under Crew first to match their schedules."}</p></div>;
}

export function JobForm({ job, preset, onClose, onSaved }: { job?: Obj; preset?: Obj; onClose: () => void; onSaved: (id: string) => void }) {
  const { s: { company }, toast } = useSession();
  const tz = company.timezone;
  const { data: team } = useApi<Obj[]>("/team");
  const { busy, error, run } = useAction(); const [finding, setFinding] = useState(false);
  const [j, setJ] = useState<Obj>(() => ({
    customer_id: job?.customer_id ?? preset?.customer_id ?? "", address_id: job?.address_id ?? "", title: job?.title ?? preset?.title ?? "", description: job?.description ?? "",
    day: job?.start_at ? dayIn(job.start_at, tz) : preset?.day ?? "", from: job?.start_at ? timeIn(job.start_at, tz) : "09:00", to: job?.end_at ? timeIn(job.end_at, tz) : "11:00",
    endDay: job?.end_at ? dayIn(job.end_at, tz) : "",
    tech_ids: job?.techs.map((t: Obj) => t.id) ?? [], items: job?.items ?? [], discount: job?.discount ?? 0, checklist: job?.checklist ?? [], notify: false, tags: job?.tags ?? [], arrival_minutes: job?.arrival_minutes ?? company.arrival_minutes, repeat: "", times: 4,
  }));
  const set = (p: Obj) => setJ((x) => ({ ...x, ...p }));
  const save = () => run(async () => {
    const endDay = j.endDay && j.endDay > j.day ? j.endDay : j.day;
    const body = {
      ...j, address_id: j.address_id || null, checklist: j.checklist.filter((c: Obj) => c.text.trim()), repeat: !job && j.day && j.repeat ? { ...REPEATS[j.repeat][1], times: j.times } : null,
      start_at: j.day ? zoned(j.day, j.from, tz).toISOString() : null, end_at: j.day ? zoned(endDay, j.to, tz).toISOString() : null,
    };
    const r = job ? await api(`/jobs/${job.id}`, "PUT", body) : await api("/jobs", "POST", body);
    if (j.notify && j.day) toast(sentNote(r.message));
    onSaved(job?.id ?? r.id);
  });
  return <Modal wide title={job ? `Edit job #${job.number}` : "New job"} onClose={onClose}><form onSubmit={onSubmit(save)}>
    <CustomerPick customerId={j.customer_id} addressId={j.address_id} onChange={(customer_id, address_id) => set({ customer_id, address_id })} />
    <F label="Work to do"><input required value={j.title} placeholder="Replace garbage disposal" onChange={(e) => set({ title: e.target.value })} /></F>
    <F label="Details for the crew"><textarea value={j.description} onChange={(e) => set({ description: e.target.value })} /></F>
    <div className="hd2"><h3>When</h3><button type="button" className="btn sm" aria-expanded={finding} onClick={() => setFinding(!finding)}>{finding ? "Hide open times" : "Find a time"}</button></div>
    {finding && team && <FindTime crew={j.tech_ids} team={team} onPick={(x) => set({ day: dayIn(x.start_at, tz), endDay: "", from: timeIn(x.start_at, tz), to: timeIn(x.end_at, tz), tech_ids: x.crew })} />}
    <div className="g2">
      <F label="Date (optional)"><input type="date" value={j.day} onChange={(e) => set({ day: e.target.value, endDay: "" })} /></F>
      {j.day && <><F label="Start"><input type="time" required value={j.from} onChange={(e) => set({ from: e.target.value })} /></F>
        <F label="End"><input type="time" required value={j.to} onChange={(e) => set({ to: e.target.value })} /></F>
        <F label="End date"><input type="date" min={j.day} value={j.endDay || j.day} onChange={(e) => set({ endDay: e.target.value })} /></F>
        <F label="Arrival window"><select value={j.arrival_minutes} onChange={(e) => set({ arrival_minutes: Number(e.target.value) })}>{ARRIVALS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></F>
        {!job && <F label="Repeat"><select value={j.repeat} onChange={(e) => set({ repeat: e.target.value })}><option value="">Doesn't repeat</option>{Object.entries(REPEATS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select></F>}
        {!job && j.repeat && <F label="Visits in total"><input type="number" min={2} max={26} required value={j.times} onChange={(e) => set({ times: Number(e.target.value) })} /></F>}</>}
    </div>
    {j.day && <p className="muted small">The customer is told: {whenText(zoned(j.day, j.from || "09:00", tz), j.arrival_minutes, tz)}.</p>}
    <fieldset style={{ border: 0, padding: 0, margin: 0 }}><legend className="small strong">Crew</legend><div className="row" style={{ gap: 18 }}>
      {team?.filter((t) => t.active || j.tech_ids.includes(t.id)).map((t) => <Check key={t.id} label={<><i className="dot" style={{ background: t.color }} />{t.name}</>} checked={j.tech_ids.includes(t.id)}
        onChange={(v) => set({ tech_ids: v ? [...j.tech_ids, t.id] : j.tech_ids.filter((x: string) => x !== t.id) })} />)}</div></fieldset>
    <h3>Services and materials</h3>
    <LineEditor items={j.items} discount={j.discount} taxBps={job?.tax_bps ?? company.tax_bps} onItems={(items) => set({ items })} onDiscount={(discount) => set({ discount })} />
    <h3>Checklist</h3><StepsEditor saved steps={j.checklist} onChange={(checklist: Step[]) => set({ checklist })} />
    <TagInput tags={j.tags} onChange={(tags) => set({ tags })} />
    {j.day && <Check label="Send the customer a confirmation" checked={j.notify} onChange={(notify) => set({ notify })} />}
    <Err>{error}</Err><Foot busy={busy} label={job ? "Save job" : "Create job"} onClose={onClose} /></form></Modal>;
}

export function Jobs() {
  const [sp, setSp] = useSearchParams(); const nav = useNavigate();
  const { s: { user, company } } = useSession();
  const status = sp.get("status") ?? ""; const [q, setQ] = useState(""); const [open, setOpen] = useState(false);
  const { data, error } = useApi<Obj[]>(`/jobs?${new URLSearchParams({ ...(status ? { status } : {}), ...(q.trim() ? { q: q.trim() } : {}) })}`);
  return <div className="page"><div className="top"><h1>Jobs</h1><input type="search" aria-label="Search jobs" placeholder="Search by customer, work, number or tag" style={{ width: 290 }} value={q} onChange={(e) => setQ(e.target.value)} />
    {user.role !== "tech" && <button className="btn go" onClick={() => setOpen(true)}>New job</button>}</div>
    <div className="tabs">{["", ...JOB_STATUSES].map((x) => <button key={x} aria-pressed={status === x} onClick={() => setSp(x ? { status: x } : {})}>{x ? JOB_LABEL[x as JobStatus] : "All"}</button>)}</div>
    <div className="card flush">{!data ? <Loading error={error} /> : !data.length ? <div className="empty">{q || status ? "No jobs match." : "No jobs yet. Create one to start filling the schedule."}</div> :
      <div className="scroll"><table><thead><tr><th>Job</th><th>Customer</th><th>When</th><th>Crew</th><th>Status</th><th className="r">Total</th></tr></thead><tbody>
        {data.map((j) => <tr key={j.id}><td><Link to={`/jobs/${j.id}`}>{j.title}</Link><div className="muted small">#{j.number} <Tags tags={j.tags} /></div></td><td>{j.customer_name}</td><td>{j.start_at ? fmtWhen(j.start_at, company.timezone) : "Not scheduled"}</td>
          <td>{j.techs.map((t: Obj) => t.name).join(", ") || "Nobody yet"}</td><td><JobTag status={j.status} /></td><td className="r">{money(j.total)}</td></tr>)}</tbody></table></div>}</div>
    {open && <JobForm onClose={() => setOpen(false)} onSaved={(id) => nav(`/jobs/${id}`)} />}</div>;
}

const STEP: Partial<Record<JobStatus, [JobStatus, string][]>> = {
  scheduled: [["en_route", "On my way"], ["in_progress", "Start job"]], en_route: [["in_progress", "Start job"]], in_progress: [["completed", "Finish job"]],
};

const JOB_ON_TRACK = new Set<JobStatus>(["scheduled", "en_route", "in_progress", "completed"]);

export function JobPage() {
  const { id } = useParams(); const nav = useNavigate();
  const { s: { user, company }, toast } = useSession(); const tz = company.timezone;
  const { data: j, error, reload } = useApi<Obj>(`/jobs/${id}`);
  const [edit, setEdit] = useState(false); const [tell, setTell] = useState(true); const [note, setNote] = useState(""); const [open, setOpen] = useState("");
  const { busy, act } = useAction(); const { s: { clock }, refresh } = useSession();
  if (!j) return <Loading error={error} />;
  const office = user.role !== "tech"; const status = j.status as JobStatus;
  const missing = j.checklist.filter((c: Obj) => c.required && !c.done);
  const move = (to: JobStatus) => {
    const skip = to === "completed" && missing.length > 0;
    if (skip && !office) return toast(`Finish the required steps first: ${missing.map((c: Obj) => c.text).join("; ")}.`);
    if (skip && !confirm(`These required steps aren't done: ${missing.map((c: Obj) => c.text).join("; ")}. Finish the job anyway? It will be noted in the history.`)) return;
    act(async () => {
      const notify = tell && (to === "en_route" || to === "completed" || to === "canceled");
      const r = await api(`/jobs/${id}/status`, "POST", { status: to, notify, skip_required: skip });
      if (notify) toast(sentNote(r.message));
      setOpen(""); await reload();
    });
  };
  const onClock = clock?.job_id === id; const punch = () => act(async () => { await api(onClock ? "/time/out" : "/time/in", "POST", onClock ? {} : { job_id: id }); await Promise.all([refresh(), reload()]); });
  const worked = j.time.reduce((n: number, t: Obj) => n + (t.end_at ? Date.parse(t.end_at) : Date.now()) - Date.parse(t.start_at), 0), spent = j.expenses.reduce((n: number, e: Obj) => n + e.amount, 0);
  const billed = j.invoices.reduce((n: number, i: Obj) => n + i.total, 0);
  const steps = STEP[status] ?? [];
  const cost = j.items.reduce((s: number, i: Obj) => s + Math.round(i.qty * (i.cost ?? 0)), 0); const net = j.subtotal - j.discount;
  return <div className="page">
    <div className="top"><h1>{j.title}</h1><Tags tags={j.tags} /><JobTag status={status} />{office && <button className="btn" onClick={() => setEdit(true)}>Edit job</button>}</div>
    <div className="cols"><div>
      {JOB_ON_TRACK.has(status) && <div className="card"><JobTrack status={status} /></div>}
      {steps.length > 0 && <div className="card"><div className="row steps">{steps.map(([to, label], n) => <button key={to} className={`btn ${n === 0 ? "go" : ""}`} disabled={busy} onClick={() => move(to)}>{label}</button>)}</div>
        <Check label="Message the customer when we're on the way and when the job is finished" checked={tell} onChange={setTell} /></div>}
      {(j.description || j.checklist.length > 0) && <div className="card">{j.description && <p className="pre">{j.description}</p>}
        {j.checklist.length > 0 && <><h2>Checklist: {j.checklist.filter((c: Obj) => c.done).length} of {j.checklist.length} done</h2><div className="meter" aria-hidden="true"><i style={{ transform: `scaleX(${j.checklist.filter((c: Obj) => c.done).length / j.checklist.length})` }} /></div><div className="steps-list">{j.checklist.map((c: Obj, index: number) =>
          <Check key={index} label={<>{c.text}{c.required && <span className="tag amber req">Required</span>}</>} checked={c.done} onChange={(done) => act(async () => { await api(`/jobs/${id}/checklist`, "POST", { index, text: c.text, done }); await reload(); })} />)}</div></>}</div>}
      <JobPhotos job={j} reload={reload} />
      <div className="card flush"><div className="hd"><h2>Services and materials</h2></div>{j.items.length ? <div className="scroll"><table><tbody>
        {j.items.map((i: Obj, n: number) => <tr key={n}><td><span className="strong">{i.name}</span>{i.description && <div className="muted small">{i.description}</div>}</td><td className="r">{i.qty} × {money(i.price)}</td><td className="r">{money(lineTotal(i as any))}</td></tr>)}
        {j.discount > 0 && <tr><td colSpan={2}>Discount</td><td className="r">−{money(j.discount)}</td></tr>}<tr><td colSpan={2}>Tax</td><td className="r">{money(j.tax)}</td></tr><tr><td colSpan={2} className="strong">Total</td><td className="r strong">{money(j.total)}</td></tr>
        {office && <tr><td colSpan={2} className="muted">Margin after your costs{spent > 0 && " and job expenses"}</td><td className="r muted">{money(net - cost - spent)}</td></tr>}</tbody></table></div> : <div className="empty">Nothing added yet.</div>}</div>
      <div className="card"><h2>Notes and history</h2>
        <form onSubmit={onSubmit(() => act(async () => { await api(`/jobs/${id}/notes`, "POST", { body: note }); setNote(""); await reload(); }))}><F label="Add a note for the team"><textarea required value={note} onChange={(e) => setNote(e.target.value)} /></F><div><button className="btn" disabled={busy}>Add note</button></div></form>
        <ul className="plain log">{j.events.map((e: Obj) => <li key={e.id}><div className={e.kind === "note" ? "pre" : ""}>{e.kind === "status" ? `Marked ${JOB_LABEL[e.body as JobStatus].toLowerCase()}` : e.body}</div><div className="muted small">{e.user_name ?? "Automatic"}, {fmtWhen(e.created_at, tz)}</div></li>)}</ul></div>
    </div><div>
      <div className="card"><h2>{office ? <Link to={`/customers/${j.customer_id}`}>{j.customer_name}</Link> : j.customer_name}</h2>
        {j.customer_phone && <a href={`tel:${j.customer_phone}`}>{j.customer_phone}</a>}
        {j.address && <div><a href={mapUrl(j.address)} target="_blank" rel="noreferrer">{place(j.address)}</a>{j.address.access_notes && <p className="small">{j.address.access_notes}</p>}</div>}</div>
      <div className="card"><dl className="kv"><dt>Job</dt><dd>#{j.number}</dd><dt>When</dt><dd>{j.start_at ? <>{fmtDay(dayIn(j.start_at, tz))}<br />{fmtTime(j.start_at, tz)} to {fmtTime(j.end_at, tz)}</> : "Not scheduled"}</dd>
        {j.start_at && j.arrival_minutes !== 0 && <><dt>Customer expects</dt><dd>{j.arrival_minutes < 0 ? "Any time that day" : `${fmtTime(j.start_at, tz)} to ${fmtTime(new Date(Date.parse(j.start_at) + j.arrival_minutes * 60_000), tz)}`}</dd></>}
        <dt>Crew</dt><dd>{j.techs.map((t: Obj) => t.name).join(", ") || "Nobody yet"}</dd>{j.started_at && <><dt>Started</dt><dd>{fmtWhen(j.started_at, tz)}</dd></>}{j.completed_at && <><dt>Finished</dt><dd>{fmtWhen(j.completed_at, tz)}</dd></>}</dl></div>
      {!["canceled", "unscheduled"].includes(status) && <div className="card"><div className="hd"><h2>Time on this job</h2>{worked > 0 && <span className="strong num">{hm(worked)}</span>}</div>
        {j.time.length > 0 && <ul className="plain small">{j.time.map((t: Obj) => <li key={t.id} className="feed"><span>{t.name}, {fmtWhen(t.start_at, tz)}</span><span className="num">{t.end_at ? hm(Date.parse(t.end_at) - Date.parse(t.start_at)) : "now"}</span></li>)}</ul>}
        <div><button className="btn" disabled={busy} onClick={punch}>{onClock ? "Clock out" : clock ? "Switch my clock to this job" : "Clock in to this job"}</button></div></div>}
      {office && <div className="card"><h2>Billing</h2>{j.invoices.map((i: Obj) => <div className="row" key={i.id}><Link to={`/invoices/${i.id}`}>#{i.number}{i.part && ", part"}</Link><InvTag i={i} today={dayIn(new Date(), tz)} /><span className="right num">{money(i.total)}</span></div>)}
        {!j.invoice && <div className="row"><button className={`btn ${status === "completed" ? "go" : ""}`} disabled={busy || status === "canceled"} onClick={() => act(async () => { const i = await api(`/jobs/${id}/invoice`, "POST"); nav(`/invoices/${i.id}`); })}>{j.invoices.length ? `Invoice the rest, ${money(j.total - billed)}` : "Create invoice"}</button>
          <button className="btn" disabled={busy || status === "canceled" || !j.total} onClick={() => setOpen("part")}>Bill a deposit or part</button></div>}
        {j.invoice && billed !== j.total && <p className="note small">The job total has changed since it was invoiced.</p>}</div>}
      <div className="card"><div className="hd"><h2>Expenses</h2>{spent > 0 && <span className="strong num">{money(spent)}</span>}</div>{j.expenses.length > 0 && <ul className="plain small">{j.expenses.map((e: Obj) => <li key={e.id} className="feed"><span>{e.category || "Expense"}{e.note && `, ${e.note}`}</span><span className="num">{money(e.amount)}</span></li>)}</ul>}<div><button className="btn" onClick={() => setOpen("expense")}>Add expense</button></div></div>
      <div className="card"><h2>Tasks</h2>{j.tasks.length > 0 && <TaskList tasks={office ? j.tasks : j.tasks.filter((t: Obj) => t.assignee_name === user.name)} reload={reload} />}<div><button className="btn" onClick={() => setOpen("task")}>Add task</button></div></div>
      {office && <div className="row">{JOB_TRANSITIONS[status].filter((t) => !steps.some(([x]) => x === t) && !(t === "scheduled" && !j.start_at) && !(status === "canceled" && t === "unscheduled" && j.start_at)).map((t) =>
        <button key={t} className={`btn sm ${t === "canceled" ? "bad" : ""}`} disabled={busy} onClick={() => (t === "canceled" ? setOpen("cancel") : move(t))}>{t === "canceled" ? "Cancel job" : status === "canceled" || status === "completed" ? "Reopen job" : `Mark ${JOB_LABEL[t].toLowerCase()}`}</button>)}</div>}
    </div></div>
    {open === "cancel" && <Modal title="Cancel this job?" onClose={() => setOpen("")}><div className="stack"><p>You can reopen it later.</p><Check label={`Tell ${j.customer_name} it's canceled`} checked={tell} onChange={setTell} /><div className="row"><button className="btn bad" disabled={busy} onClick={() => move("canceled")}>Cancel job</button><button className="btn" onClick={() => setOpen("")}>Keep it</button></div></div></Modal>}
    {open === "part" && <PartForm job={j} billed={billed} onClose={() => setOpen("")} />}
    {open === "expense" && <ExpenseForm preset={{ job_id: id }} onClose={() => setOpen("")} onSaved={() => { setOpen(""); reload(); }} />}
    {open === "task" && <TaskForm preset={{ job_id: id, job_title: j.title, customer_id: office ? j.customer_id : "" }} onClose={() => setOpen("")} onSaved={() => { setOpen(""); reload(); }} />}
    {edit && <JobForm job={j} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); reload(); }} />}</div>;
}

function PartForm({ job, billed, onClose }: { job: Obj; billed: number; onClose: () => void }) {
  const nav = useNavigate(); const [percent, setP] = useState(50); const { busy, error, run } = useAction();
  return <Modal title="Bill a deposit or part" onClose={onClose}><form onSubmit={onSubmit(() => run(async () => { const i = await api(`/jobs/${job.id}/invoice`, "POST", { percent }); nav(`/invoices/${i.id}`); }))}>
    <p>Bill a share of the {money(job.total)} job now. The final invoice takes it off automatically.</p><div className="row">{[10, 25, 33, 50].map((n) => <button type="button" key={n} className={`btn ${percent === n ? "go" : ""}`} aria-pressed={percent === n} onClick={() => setP(n)}>{n}%</button>)}</div>
    <F label="Percent of the job"><input type="number" min={1} max={99} required value={percent || ""} onChange={(e) => setP(Number(e.target.value))} /></F><p className="strong">About {money(Math.round((job.total * percent) / 100))}{billed > 0 && <span className="muted">, with {money(billed)} billed already</span>}</p><Err>{error}</Err><Foot busy={busy} label="Create invoice" onClose={onClose} /></form></Modal>;
}

/** Driving directions through a person's stops for the day, opened in Google Maps. */
const routeUrl = (jobs: Obj[]) => {
  const stops = [...new Set(jobs.filter((j) => j.address && j.status !== "completed").map((j) => place(j.address)))].slice(0, 10); if (!stops.length) return null;
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(stops.at(-1)!)}${stops.length > 1 ? `&waypoints=${stops.slice(0, -1).map(encodeURIComponent).join("%7C")}` : ""}`;
};

const SNAP = 15; const ROW = 58;
type Placed = { job: Obj; left: number; width: number; row: number };

/** Stacks overlapping jobs into rows so double bookings are visible instead of hidden. */
function place2(jobs: Obj[], from: number, to: number): { items: Placed[]; rows: number } {
  const ends: number[] = [];
  const items = jobs.map((job) => {
    const a = Math.max(Date.parse(job.start_at), from), b = Math.min(Date.parse(job.end_at), to);
    let row = ends.findIndex((e) => e <= a); if (row < 0) row = ends.length; ends[row] = b;
    return { job, row, left: ((a - from) / (to - from)) * 100, width: ((b - a) / (to - from)) * 100 };
  });
  return { items, rows: Math.max(1, ends.length) };
}

export function Schedule() {
  const { s: { user, company }, toast } = useSession(); const tz = company.timezone; const office = user.role !== "tech"; const nav = useNavigate();
  const today = dayIn(new Date(), tz);
  const [sp, setSp] = useSearchParams(); const day = /^\d{4}-\d\d-\d\d$/.test(sp.get("day") ?? "") ? sp.get("day")! : today; const view = ["day", "week", "month"].includes(sp.get("view") ?? "") ? sp.get("view")! : office ? "day" : "week";
  const who = sp.get("who") ?? ""; const go = (d: string, v = view, w = who) => setSp({ day: d, view: v, ...(w ? { who: w } : {}) });
  const monday = addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
  const month1 = `${day.slice(0, 8)}01`; const grid1 = addDays(month1, -((new Date(`${month1}T00:00:00Z`).getUTCDay() + 6) % 7));
  const first = view === "week" ? monday : view === "month" ? grid1 : day; const span = view === "week" ? 7 : view === "month" ? 42 : 1;
  const step = (n: number) => go(view === "month" ? addMonths(month1, n) : addDays(day, n * span));
  const range = `from=${zoned(first, "00:00", tz).toISOString()}&to=${zoned(addDays(first, span), "00:00", tz).toISOString()}`;
  const { data: all, error, reload } = useApi<Obj[]>(`/jobs?${range}`); const { data: evs, reload: reloadEvs } = useApi<Obj[]>(`/events?${range}`); const [event, setEvent] = useState<Obj | null>(null);
  const { data: tray, reload: reloadTray } = useApi<Obj[]>(office ? "/jobs?status=unscheduled" : null);
  const { data: team } = useApi<Obj[]>("/team");
  const [over, setOver] = useState<{ lane: string; start: number; len: number; clash: boolean } | null>(null); const held = useRef<Obj | null>(null); const [create, setCreate] = useState(false); const { act } = useAction(); const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => { tick((n) => n + 1); if (!document.hidden) { reload(); reloadTray(); reloadEvs(); } }, 60_000); return () => clearInterval(t); }, [reload, reloadTray, reloadEvs]);
  // Events sit on the same board as jobs. An event with nobody ticked is for everyone to see, so it shows as unassigned.
  const jobs = all && evs && [...all.filter((j) => j.status !== "canceled"), ...evs.map((e) => ({ ...e, ev: true, status: "event", customer_name: "" }) as Obj)].filter((j) => view === "day" || !who || j.techs.some((t: Obj) => t.id === who)).sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));

  // Widen the day to fit anything booked outside business hours.
  const hourOf = (iso: string, end: boolean) => { const d = dayIn(iso, tz); if (d !== day) return end ? 24 : 0; const [h, m] = timeIn(iso, tz).split(":").map(Number); return end ? Math.ceil(h + m / 60) : h; };
  const lo = Math.min(company.open_hour, ...(view === "day" ? jobs ?? [] : []).map((j) => hourOf(j.start_at, false))), hi = Math.max(company.close_hour, ...(view === "day" ? jobs ?? [] : []).map((j) => hourOf(j.end_at, true)));
  const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;
  const from = zoned(day, hh(lo), tz).getTime(), to = (hi === 24 ? zoned(addDays(day, 1), "00:00", tz) : zoned(day, hh(hi), tz)).getTime();
  const lanes = [{ id: "", name: "Unassigned", color: "#8a959c" }, ...(team ?? []).filter((t) => (t.active && (t.role !== "office")) || jobs?.some((j) => j.techs.some((x: Obj) => x.id === t.id)))].filter((l) => (office ? !who || l.id === who : l.id === user.id));

  /** Where a held job would land, so the preview and the drop always agree. */
  const aim = (e: DragEvent, j: Obj, lane: string, grab: number) => {
    const box = e.currentTarget.getBoundingClientRect(), step = SNAP * 60_000, len = j.start_at ? Date.parse(j.end_at) - Date.parse(j.start_at) : 2 * 3_600_000;
    const x = e.clientX - (j.start_at ? grab : 0) - box.left, start = from + Math.max(0, Math.round(((x / box.width) * (to - from)) / step) * step);
    const clash = jobs?.find((x) => x.id !== j.id && x.status !== "completed" && lane && x.techs.some((t: Obj) => t.id === lane) && Date.parse(x.start_at) < start + len && Date.parse(x.end_at) > start);
    return { start, len, clash };
  };
  const hover = (e: DragEvent, lane: string) => {
    if (!office || !held.current) return; e.preventDefault();
    const a = aim(e, held.current.job, lane, held.current.grab);
    setOver((o) => (o && o.lane === lane && o.start === a.start ? o : { lane, start: a.start, len: a.len, clash: !!a.clash }));
  };
  const drag = (e: DragEvent, j: Obj, lane: string) => { held.current = { job: j, grab: e.clientX - e.currentTarget.getBoundingClientRect().left }; e.dataTransfer.setData("text/plain", JSON.stringify({ id: j.id, lane, grab: e.clientX - e.currentTarget.getBoundingClientRect().left })); e.dataTransfer.effectAllowed = "move"; };
  const drop = (e: DragEvent, lane: string) => {
    e.preventDefault(); setOver(null);
    let d: Obj; try { d = JSON.parse(e.dataTransfer.getData("text/plain")); } catch { return; }
    const j = [...(jobs ?? []), ...(tray ?? [])].find((x) => x.id === d.id); if (!j) return;
    const { start, len, clash } = aim(e, j, lane, d.grab);
    let ids: string[] = j.techs.map((t: Obj) => t.id);
    if (d.lane !== lane) ids = lane ? [...new Set([...ids.filter((x) => x !== d.lane), lane])] : [];
    act(async () => { await api(`/jobs/${j.id}/schedule`, "POST", { start_at: new Date(start).toISOString(), end_at: new Date(start + len).toISOString(), tech_ids: ids }); if (clash) toast(`Heads up: this overlaps "${clash.title}".`); await Promise.all([reload(), reloadTray()]); });
  };
  const color = (j: Obj, lane?: Obj) => ({ "--c": lane?.color ?? j.techs[0]?.color }) as any;

  return <div className="page" style={{ maxWidth: "none" }}><div className="top"><h1>{view === "month" ? fmtDay(month1, { month: "long", year: "numeric" }) : view === "week" ? `Week of ${fmtDay(monday, { month: "long", day: "numeric" })}` : fmtDay(day, { weekday: "long", month: "long", day: "numeric" })}</h1>
    <div className="tabs">{[["day", "Day"], ["week", "Week"], ["month", "Month"]].map(([v, l]) => <button key={v} aria-pressed={view === v} onClick={() => go(day, v)}>{l}</button>)}</div>
    {office && <select aria-label="Show whose schedule" style={{ width: 160 }} value={who} onChange={(e) => go(day, view, e.target.value)}><option value="">Everyone</option>{team?.filter((t) => t.active).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>}
    <div className="row"><button className="btn" aria-label={`Previous ${view}`} onClick={() => step(-1)}>←</button><button className="btn" onClick={() => go(today)}>Today</button><button className="btn" aria-label={`Next ${view}`} onClick={() => step(1)}>→</button>
      <input type="date" aria-label="Go to date" style={{ width: 160 }} value={day} onChange={(e) => e.target.value && go(e.target.value)} /></div>
    {office && <><button className="btn go" onClick={() => setCreate(true)}>New job</button></>}</div>
    {!jobs || !team ? <Loading error={error} /> : <div className={office ? "board" : ""}>
      {office && <section className="tray" aria-label="Jobs to schedule"><h3>To schedule ({tray?.length ?? 0})</h3>{tray?.length ? tray.map((j) => <Link key={j.id} to={`/jobs/${j.id}`} className="jobcard" draggable onDragEnd={() => { held.current = null; setOver(null); }} onDragStart={(e) => drag(e, j, "")}><b>{j.title}</b>{j.customer_name}</Link>)
        : <p className="muted small">Jobs without a time wait here. Drag them onto the board.</p>}</section>}
      {view === "day" ? <div className="grid"><div className="in">
        <div className="hours"><span /><div className="t">{Array.from({ length: hi - lo }, (_, i) => <span key={i}>{((lo + i + 11) % 12) + 1} {(lo + i) % 24 < 12 ? "AM" : "PM"}</span>)}</div></div>
        {lanes.map((l) => { const { items, rows } = place2(jobs.filter((j) => (l.id ? j.techs.some((t: Obj) => t.id === l.id) : !j.techs.length)), from, to); const now = Date.now(); const route = l.id ? routeUrl(items.map((i) => i.job).filter((j) => !j.ev)) : null;
          return <div className="lane" key={l.id}><div className="nm"><i className="dot" style={{ background: l.color }} />{l.name}{route && <a className="route" href={route} target="_blank" rel="noreferrer">Route</a>}</div>
            <div className={`track ${over?.lane === l.id ? "over" : ""}`} style={{ height: rows * ROW + 8, backgroundSize: `${100 / (hi - lo)}% 100%` }} onDragOver={(e) => hover(e, l.id)} onDragLeave={() => setOver(null)} onDrop={(e) => office && drop(e, l.id)}>
              {items.map(({ job: j, left, width, row }) => j.ev ? <button key={j.id} className="jobcard ev" disabled={!office} onClick={() => setEvent(j)} title={`${j.title}, ${fmtTime(j.start_at, tz)} to ${fmtTime(j.end_at, tz)}`} style={{ ...color(j, l), left: `${left}%`, width: `calc(${width}% - 3px)`, top: row * ROW + 5, height: ROW - 6 }}><b>{j.title}</b><span className="cut">{fmtTime(j.start_at, tz)}</span></button> : <Link key={j.id} to={`/jobs/${j.id}`} draggable={office && j.status === "scheduled"} onDragStart={(e) => drag(e, j, l.id)} className={`jobcard ${j.status === "completed" ? "done" : ["en_route", "in_progress"].includes(j.status) ? "live" : ""}`} onDragEnd={() => { held.current = null; setOver(null); }} title={`${j.title}, ${j.customer_name}, ${fmtTime(j.start_at, tz)} to ${fmtTime(j.end_at, tz)}, ${JOB_LABEL[j.status as JobStatus]}`}
                style={{ ...color(j, l), left: `${left}%`, width: `calc(${width}% - 3px)`, top: row * ROW + 5, height: ROW - 6 }}><b>{j.status === "completed" && "✓ "}{j.title}</b><span className="cut">{fmtTime(j.start_at, tz)} {j.customer_name}</span></Link>)}
              {over && over.lane === l.id && <div className={`drop ${over.clash ? "clash" : ""}`} style={{ left: `${((over.start - from) / (to - from)) * 100}%`, width: `${(Math.min(over.len, to - over.start) / (to - from)) * 100}%`, minWidth: 74, top: 5, height: ROW - 6 }}>{fmtTime(new Date(over.start), tz)}{over.clash && <><br />overlap</>}</div>}
              {now > from && now < to && <div className="now" style={{ left: `${((now - from) / (to - from)) * 100}%` }} />}</div></div>; })}
      </div></div>
        : view === "month" ? <div className="grid"><div className="month">{["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <span key={d} className="mh">{d}</span>)}{Array.from({ length: 42 }, (_, i) => addDays(grid1, i)).filter((_, i, a) => i < 35 || a[35].slice(0, 7) === month1.slice(0, 7)).map((d) => { const a = zoned(d, "00:00", tz).getTime(), b = zoned(addDays(d, 1), "00:00", tz).getTime(), list = jobs.filter((j) => Date.parse(j.start_at) < b && Date.parse(j.end_at) > a);
          return <div key={d} className={`${d === today ? "today" : ""} ${d.slice(0, 7) !== month1.slice(0, 7) ? "off" : ""}`}><button className="btn quiet sm" aria-label={`${fmtDay(d)}, ${list.length} booked`} onClick={() => go(d, "day")}>{Number(d.slice(8))}</button>{list.slice(0, 3).map((j) => j.ev ? <button key={j.id} className="mini ev" disabled={!office} style={color(j)} onClick={() => setEvent(j)}>{j.title}</button> : <Link key={j.id} to={`/jobs/${j.id}`} className={`mini ${j.status === "completed" ? "done" : ""}`} style={color(j)} title={`${fmtTime(j.start_at, tz)} ${j.title}, ${j.customer_name}`}>{fmtTime(j.start_at, tz).replace(":00", "")} {j.title}</Link>)}{list.length > 3 && <button className="linkish small" onClick={() => go(d, "day")}>{list.length - 3} more</button>}</div>; })}</div></div>
        : <div className="grid"><div className="week">{Array.from({ length: 7 }, (_, i) => addDays(monday, i)).map((d) => { const a = zoned(d, "00:00", tz).getTime(), b = zoned(addDays(d, 1), "00:00", tz).getTime(); return <div key={d} className={d === today ? "today" : ""}><button className="btn quiet sm" onClick={() => go(d, "day")}>{fmtDay(d)}</button>
          {jobs.filter((j) => Date.parse(j.start_at) < b && Date.parse(j.end_at) > a).map((j) => j.ev ? <button key={j.id} className="jobcard ev" disabled={!office} style={color(j)} onClick={() => setEvent(j)}><b>{j.title}</b>{fmtTime(j.start_at, tz)}<br />{j.techs.map((t: Obj) => t.name.split(" ")[0]).join(", ") || "Everyone"}</button> : <Link key={j.id} to={`/jobs/${j.id}`} className={`jobcard ${j.status === "completed" ? "done" : ""}`} style={color(j)}><b>{j.status === "completed" && "✓ "}{j.title}</b>{fmtTime(j.start_at, tz)} {j.customer_name}<br />{j.techs.map((t: Obj) => t.name.split(" ")[0]).join(", ") || "Unassigned"}</Link>)}</div>; })}</div></div>}
    </div>}
    {event && <EventForm event={event.id ? event : undefined} preset={{ day }} onClose={() => setEvent(null)} onSaved={() => { setEvent(null); reloadEvs(); }} />}
    {create && <JobForm preset={{ day }} onClose={() => setCreate(false)} onSaved={(id) => nav(`/jobs/${id}`)} />}</div>;
}
