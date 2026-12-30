import { useEffect, useRef, useState, type DragEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { JobTrack } from "./motion.tsx";
import { addDays, dayIn, fmtDay, fmtTime, fmtWhen, JOB_STATUSES, JOB_TRANSITIONS, lineTotal, money, timeIn, zoned, type JobStatus } from "../../shared/core.ts";
import { api, Check, CustomerPick, Err, F, Foot, InvTag, JOB_LABEL, JobTag, LineEditor, Loading, mapUrl, Modal, onSubmit, place, sentNote, useAction, useApi, useSession, type Obj } from "./lib.tsx";

export function JobForm({ job, preset, onClose, onSaved }: { job?: Obj; preset?: Obj; onClose: () => void; onSaved: (id: string) => void }) {
  const { s: { company }, toast } = useSession();
  const tz = company.timezone;
  const { data: team } = useApi<Obj[]>("/team");
  const { busy, error, run } = useAction();
  const [j, setJ] = useState<Obj>(() => ({
    customer_id: job?.customer_id ?? preset?.customer_id ?? "", address_id: job?.address_id ?? "", title: job?.title ?? "", description: job?.description ?? "",
    day: job?.start_at ? dayIn(job.start_at, tz) : preset?.day ?? "", from: job?.start_at ? timeIn(job.start_at, tz) : "09:00", to: job?.end_at ? timeIn(job.end_at, tz) : "11:00",
    endDay: job?.end_at ? dayIn(job.end_at, tz) : "",
    tech_ids: job?.techs.map((t: Obj) => t.id) ?? [], items: job?.items ?? [], discount: job?.discount ?? 0, checklist: job?.checklist ?? [], notify: false,
  }));
  const set = (p: Obj) => setJ((x) => ({ ...x, ...p }));
  const save = () => run(async () => {
    const endDay = j.endDay && j.endDay > j.day ? j.endDay : j.day;
    const body = {
      ...j, address_id: j.address_id || null, checklist: j.checklist.filter((c: Obj) => c.text.trim()),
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
    <div className="g2">
      <F label="Date (optional)"><input type="date" value={j.day} onChange={(e) => set({ day: e.target.value, endDay: "" })} /></F>
      {j.day && <><F label="Start"><input type="time" required value={j.from} onChange={(e) => set({ from: e.target.value })} /></F>
        <F label="End"><input type="time" required value={j.to} onChange={(e) => set({ to: e.target.value })} /></F>
        <F label="End date"><input type="date" min={j.day} value={j.endDay || j.day} onChange={(e) => set({ endDay: e.target.value })} /></F></>}
    </div>
    <fieldset style={{ border: 0, padding: 0, margin: 0 }}><legend className="small strong">Crew</legend><div className="row" style={{ gap: 18 }}>
      {team?.filter((t) => t.active || j.tech_ids.includes(t.id)).map((t) => <Check key={t.id} label={<><i className="dot" style={{ background: t.color }} />{t.name}</>} checked={j.tech_ids.includes(t.id)}
        onChange={(v) => set({ tech_ids: v ? [...j.tech_ids, t.id] : j.tech_ids.filter((x: string) => x !== t.id) })} />)}</div></fieldset>
    <h3>Services and materials</h3>
    <LineEditor items={j.items} discount={j.discount} taxBps={job?.tax_bps ?? company.tax_bps} onItems={(items) => set({ items })} onDiscount={(discount) => set({ discount })} />
    <F label="Checklist (one step per line)"><textarea value={j.checklist.map((c: Obj) => c.text).join("\n")} onChange={(e) => {
      const done = new Set(j.checklist.filter((c: Obj) => c.done).map((c: Obj) => c.text));
      set({ checklist: e.target.value ? e.target.value.split("\n").map((text) => ({ text, done: done.has(text) })) : [] });
    }} /></F>
    {j.day && <Check label="Send the customer a confirmation" checked={j.notify} onChange={(notify) => set({ notify })} />}
    <Err>{error}</Err><Foot busy={busy} label={job ? "Save job" : "Create job"} onClose={onClose} /></form></Modal>;
}

export function Jobs() {
  const [sp, setSp] = useSearchParams(); const nav = useNavigate();
  const { s: { user, company } } = useSession();
  const status = sp.get("status") ?? ""; const [q, setQ] = useState(""); const [open, setOpen] = useState(false);
  const { data, error } = useApi<Obj[]>(`/jobs?${new URLSearchParams({ ...(status ? { status } : {}), ...(q.trim() ? { q: q.trim() } : {}) })}`);
  return <div className="page"><div className="top"><h1>Jobs</h1><input type="search" aria-label="Search jobs" placeholder="Search by customer, work or number" style={{ width: 290 }} value={q} onChange={(e) => setQ(e.target.value)} />
    {user.role !== "tech" && <button className="btn go" onClick={() => setOpen(true)}>New job</button>}</div>
    <div className="tabs">{["", ...JOB_STATUSES].map((x) => <button key={x} aria-pressed={status === x} onClick={() => setSp(x ? { status: x } : {})}>{x ? JOB_LABEL[x as JobStatus] : "All"}</button>)}</div>
    <div className="card flush">{!data ? <Loading error={error} /> : !data.length ? <div className="empty">{q || status ? "No jobs match." : "No jobs yet. Create one to start filling the schedule."}</div> :
      <div className="scroll"><table><thead><tr><th>Job</th><th>Customer</th><th>When</th><th>Crew</th><th>Status</th><th className="r">Total</th></tr></thead><tbody>
        {data.map((j) => <tr key={j.id}><td><Link to={`/jobs/${j.id}`}>{j.title}</Link><div className="muted small">#{j.number}</div></td><td>{j.customer_name}</td><td>{j.start_at ? fmtWhen(j.start_at, company.timezone) : "Not scheduled"}</td>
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
  const [edit, setEdit] = useState(false); const [tell, setTell] = useState(true); const [note, setNote] = useState("");
  const { busy, act } = useAction();
  if (!j) return <Loading error={error} />;
  const office = user.role !== "tech"; const status = j.status as JobStatus;
  const move = (to: JobStatus) => act(async () => {
    const notify = tell && (to === "en_route" || to === "completed");
    const r = await api(`/jobs/${id}/status`, "POST", { status: to, notify });
    if (notify) toast(sentNote(r.message));
    await reload();
  });
  const steps = STEP[status] ?? [];
  const cost = j.items.reduce((s: number, i: Obj) => s + Math.round(i.qty * (i.cost ?? 0)), 0); const net = j.subtotal - j.discount;
  return <div className="page">
    <div className="top"><h1>{j.title}</h1><JobTag status={status} />{office && <button className="btn" onClick={() => setEdit(true)}>Edit job</button>}</div>
    <div className="cols"><div>
      {JOB_ON_TRACK.has(status) && <div className="card"><JobTrack status={status} /></div>}
      {steps.length > 0 && <div className="card"><div className="row steps">{steps.map(([to, label], n) => <button key={to} className={`btn ${n === 0 ? "go" : ""}`} disabled={busy} onClick={() => move(to)}>{label}</button>)}</div>
        <Check label="Message the customer when we're on the way and when the job is finished" checked={tell} onChange={setTell} /></div>}
      {(j.description || j.checklist.length > 0) && <div className="card">{j.description && <p className="pre">{j.description}</p>}
        {j.checklist.length > 0 && <><h2>Checklist: {j.checklist.filter((c: Obj) => c.done).length} of {j.checklist.length} done</h2><div className="meter" aria-hidden="true"><i style={{ transform: `scaleX(${j.checklist.filter((c: Obj) => c.done).length / j.checklist.length})` }} /></div><div className="steps-list">{j.checklist.map((c: Obj, index: number) =>
          <Check key={index} label={c.text} checked={c.done} onChange={(done) => act(async () => { await api(`/jobs/${id}/checklist`, "POST", { index, text: c.text, done }); await reload(); })} />)}</div></>}</div>}
      <div className="card flush"><div className="hd"><h2>Services and materials</h2></div>{j.items.length ? <div className="scroll"><table><tbody>
        {j.items.map((i: Obj, n: number) => <tr key={n}><td><span className="strong">{i.name}</span>{i.description && <div className="muted small">{i.description}</div>}</td><td className="r">{i.qty} × {money(i.price)}</td><td className="r">{money(lineTotal(i as any))}</td></tr>)}
        {j.discount > 0 && <tr><td colSpan={2}>Discount</td><td className="r">−{money(j.discount)}</td></tr>}<tr><td colSpan={2}>Tax</td><td className="r">{money(j.tax)}</td></tr><tr><td colSpan={2} className="strong">Total</td><td className="r strong">{money(j.total)}</td></tr>
        {office && <tr><td colSpan={2} className="muted">Margin after your costs</td><td className="r muted">{money(net - cost)}</td></tr>}</tbody></table></div> : <div className="empty">Nothing added yet.</div>}</div>
      <div className="card"><h2>Notes and history</h2>
        <form onSubmit={onSubmit(() => act(async () => { await api(`/jobs/${id}/notes`, "POST", { body: note }); setNote(""); await reload(); }))}><F label="Add a note for the team"><textarea required value={note} onChange={(e) => setNote(e.target.value)} /></F><div><button className="btn" disabled={busy}>Add note</button></div></form>
        <ul className="plain log">{j.events.map((e: Obj) => <li key={e.id}><div className={e.kind === "note" ? "pre" : ""}>{e.kind === "status" ? `Marked ${JOB_LABEL[e.body as JobStatus].toLowerCase()}` : e.body}</div><div className="muted small">{e.user_name ?? "Automatic"}, {fmtWhen(e.created_at, tz)}</div></li>)}</ul></div>
    </div><div>
      <div className="card"><h2>{office ? <Link to={`/customers/${j.customer_id}`}>{j.customer_name}</Link> : j.customer_name}</h2>
        {j.customer_phone && <a href={`tel:${j.customer_phone}`}>{j.customer_phone}</a>}
        {j.address && <div><a href={mapUrl(j.address)} target="_blank" rel="noreferrer">{place(j.address)}</a>{j.address.access_notes && <p className="small">{j.address.access_notes}</p>}</div>}</div>
      <div className="card"><dl className="kv"><dt>Job</dt><dd>#{j.number}</dd><dt>When</dt><dd>{j.start_at ? <>{fmtDay(dayIn(j.start_at, tz))}<br />{fmtTime(j.start_at, tz)} to {fmtTime(j.end_at, tz)}</> : "Not scheduled"}</dd>
        <dt>Crew</dt><dd>{j.techs.map((t: Obj) => t.name).join(", ") || "Nobody yet"}</dd>{j.started_at && <><dt>Started</dt><dd>{fmtWhen(j.started_at, tz)}</dd></>}{j.completed_at && <><dt>Finished</dt><dd>{fmtWhen(j.completed_at, tz)}</dd></>}</dl></div>
      {office && <div className="card"><h2>Billing</h2>{j.invoice ? <div className="row"><Link to={`/invoices/${j.invoice.id}`}>Invoice #{j.invoice.number}</Link><InvTag i={j.invoice} today={dayIn(new Date(), tz)} /></div>
        : <button className={`btn ${status === "completed" ? "go" : ""}`} disabled={busy || status === "canceled"} onClick={() => act(async () => { const i = await api(`/jobs/${id}/invoice`, "POST"); nav(`/invoices/${i.id}`); })}>Create invoice</button>}
        {j.invoice && j.invoice.total !== j.total && <p className="note small">The job total has changed since this invoice was created.</p>}</div>}
      {office && <div className="row">{JOB_TRANSITIONS[status].filter((t) => !steps.some(([x]) => x === t) && !(t === "scheduled" && !j.start_at) && !(status === "canceled" && t === "unscheduled" && j.start_at)).map((t) =>
        <button key={t} className={`btn sm ${t === "canceled" ? "bad" : ""}`} disabled={busy} onClick={() => (t !== "canceled" || confirm("Cancel this job?")) && move(t)}>{t === "canceled" ? "Cancel job" : status === "canceled" || status === "completed" ? "Reopen job" : `Mark ${JOB_LABEL[t].toLowerCase()}`}</button>)}</div>}
    </div></div>
    {edit && <JobForm job={j} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); reload(); }} />}</div>;
}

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
  const [sp, setSp] = useSearchParams(); const day = /^\d{4}-\d\d-\d\d$/.test(sp.get("day") ?? "") ? sp.get("day")! : today; const view = sp.get("view") ?? (office ? "day" : "week");
  const go = (d: string, v = view) => setSp({ day: d, view: v });
  const monday = addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
  const first = view === "week" ? monday : day; const span = view === "week" ? 7 : 1;
  const range = `/jobs?from=${zoned(first, "00:00", tz).toISOString()}&to=${zoned(addDays(first, span), "00:00", tz).toISOString()}`;
  const { data: all, error, reload } = useApi<Obj[]>(range);
  const { data: tray, reload: reloadTray } = useApi<Obj[]>(office ? "/jobs?status=unscheduled" : null);
  const { data: team } = useApi<Obj[]>("/team");
  const [over, setOver] = useState<{ lane: string; start: number; len: number; clash: boolean } | null>(null); const held = useRef<Obj | null>(null); const [create, setCreate] = useState(false); const { act } = useAction(); const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => { tick((n) => n + 1); if (!document.hidden) { reload(); reloadTray(); } }, 60_000); return () => clearInterval(t); }, [reload, reloadTray]);
  const jobs = all?.filter((j) => j.status !== "canceled");

  // Widen the day to fit anything booked outside business hours.
  const hourOf = (iso: string, end: boolean) => { const d = dayIn(iso, tz); if (d !== day) return end ? 24 : 0; const [h, m] = timeIn(iso, tz).split(":").map(Number); return end ? Math.ceil(h + m / 60) : h; };
  const lo = Math.min(company.open_hour, ...(view === "day" ? jobs ?? [] : []).map((j) => hourOf(j.start_at, false))), hi = Math.max(company.close_hour, ...(view === "day" ? jobs ?? [] : []).map((j) => hourOf(j.end_at, true)));
  const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;
  const from = zoned(day, hh(lo), tz).getTime(), to = (hi === 24 ? zoned(addDays(day, 1), "00:00", tz) : zoned(day, hh(hi), tz)).getTime();
  const lanes = [{ id: "", name: "Unassigned", color: "#8a959c" }, ...(team ?? []).filter((t) => (t.active && (t.role !== "office")) || jobs?.some((j) => j.techs.some((x: Obj) => x.id === t.id)))].filter((l) => office || l.id === user.id);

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

  return <div className="page" style={{ maxWidth: "none" }}><div className="top"><h1>{view === "week" ? `Week of ${fmtDay(monday, { month: "long", day: "numeric" })}` : fmtDay(day, { weekday: "long", month: "long", day: "numeric" })}</h1>
    <div className="tabs">{["day", "week"].map((v) => <button key={v} aria-pressed={view === v} onClick={() => go(day, v)}>{v === "day" ? "Day" : "Week"}</button>)}</div>
    <div className="row"><button className="btn" aria-label={`Previous ${view}`} onClick={() => go(addDays(day, -span))}>←</button><button className="btn" onClick={() => go(today)}>Today</button><button className="btn" aria-label={`Next ${view}`} onClick={() => go(addDays(day, span))}>→</button>
      <input type="date" aria-label="Go to date" style={{ width: 160 }} value={day} onChange={(e) => e.target.value && go(e.target.value)} /></div>
    {office && <button className="btn go" onClick={() => setCreate(true)}>New job</button>}</div>
    {!jobs || !team ? <Loading error={error} /> : <div className={office ? "board" : ""}>
      {office && <section className="tray" aria-label="Jobs to schedule"><h3>To schedule ({tray?.length ?? 0})</h3>{tray?.length ? tray.map((j) => <Link key={j.id} to={`/jobs/${j.id}`} className="jobcard" draggable onDragEnd={() => { held.current = null; setOver(null); }} onDragStart={(e) => drag(e, j, "")}><b>{j.title}</b>{j.customer_name}</Link>)
        : <p className="muted small">Jobs without a time wait here. Drag them onto the board.</p>}</section>}
      {view === "day" ? <div className="grid"><div className="in">
        <div className="hours"><span /><div className="t">{Array.from({ length: hi - lo }, (_, i) => <span key={i}>{((lo + i + 11) % 12) + 1} {(lo + i) % 24 < 12 ? "AM" : "PM"}</span>)}</div></div>
        {lanes.map((l) => { const { items, rows } = place2(jobs.filter((j) => (l.id ? j.techs.some((t: Obj) => t.id === l.id) : !j.techs.length)), from, to); const now = Date.now();
          return <div className="lane" key={l.id}><div className="nm"><i className="dot" style={{ background: l.color }} />{l.name}</div>
            <div className={`track ${over?.lane === l.id ? "over" : ""}`} style={{ height: rows * ROW + 8, backgroundSize: `${100 / (hi - lo)}% 100%` }} onDragOver={(e) => hover(e, l.id)} onDragLeave={() => setOver(null)} onDrop={(e) => office && drop(e, l.id)}>
              {items.map(({ job: j, left, width, row }) => <Link key={j.id} to={`/jobs/${j.id}`} draggable={office && j.status === "scheduled"} onDragStart={(e) => drag(e, j, l.id)} className={`jobcard ${j.status === "completed" ? "done" : ["en_route", "in_progress"].includes(j.status) ? "live" : ""}`} onDragEnd={() => { held.current = null; setOver(null); }} title={`${j.title}, ${j.customer_name}, ${fmtTime(j.start_at, tz)} to ${fmtTime(j.end_at, tz)}, ${JOB_LABEL[j.status as JobStatus]}`}
                style={{ ...color(j, l), left: `${left}%`, width: `calc(${width}% - 3px)`, top: row * ROW + 5, height: ROW - 6 }}><b>{j.status === "completed" && "✓ "}{j.title}</b><span className="cut">{fmtTime(j.start_at, tz)} {j.customer_name}</span></Link>)}
              {over && over.lane === l.id && <div className={`drop ${over.clash ? "clash" : ""}`} style={{ left: `${((over.start - from) / (to - from)) * 100}%`, width: `${(Math.min(over.len, to - over.start) / (to - from)) * 100}%`, minWidth: 74, top: 5, height: ROW - 6 }}>{fmtTime(new Date(over.start), tz)}{over.clash && <><br />overlap</>}</div>}
              {now > from && now < to && <div className="now" style={{ left: `${((now - from) / (to - from)) * 100}%` }} />}</div></div>; })}
      </div></div>
        : <div className="grid"><div className="week">{Array.from({ length: 7 }, (_, i) => addDays(monday, i)).map((d) => { const a = zoned(d, "00:00", tz).getTime(), b = zoned(addDays(d, 1), "00:00", tz).getTime(); return <div key={d} className={d === today ? "today" : ""}><button className="btn quiet sm" onClick={() => go(d, "day")}>{fmtDay(d)}</button>
          {jobs.filter((j) => Date.parse(j.start_at) < b && Date.parse(j.end_at) > a).map((j) => <Link key={j.id} to={`/jobs/${j.id}`} className={`jobcard ${j.status === "completed" ? "done" : ""}`} style={color(j)}><b>{j.status === "completed" && "✓ "}{j.title}</b>{fmtTime(j.start_at, tz)} {j.customer_name}<br />{j.techs.map((t: Obj) => t.name.split(" ")[0]).join(", ") || "Unassigned"}</Link>)}</div>; })}</div></div>}
    </div>}
    {create && <JobForm preset={{ day }} onClose={() => setCreate(false)} onSaved={(id) => nav(`/jobs/${id}`)} />}</div>;
}
