import { useState } from "react";
import { Link } from "react-router-dom";
import { dayIn, fmtDay, fmtTime, money, zoned, addDays } from "../../shared/core.ts";
import { Count } from "./motion.tsx";
import { DateRange, TaskList } from "./ops.tsx";
import { api, Bars, Check, Err, F, Foot, hm, JobTag, Loading, Modal, Money, onSubmit, place, useAction, useApi, useSession, type Obj } from "./lib.tsx";

const monthName = (m: string, long = false) => fmtDay(`${m}-01`, long ? { month: "long", year: "numeric" } : { month: "short" });

export function MonthBars({ data, target = 0, label = "Payments received by month" }: { data: { month: string; amount: number }[]; target?: number; label?: string }) {
  const [hit, setHit] = useState<number | null>(null); const W = 720, H = 200, L = 52, B = 24, T = 10;
  const max = Math.max(...data.map((d) => d.amount), target, 10_000); const mag = 10 ** Math.floor(Math.log10(max)); const top = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((k) => k >= max)!;
  const y = (v: number) => T + (H - T - B) * (1 - v / top); const slot = (W - L) / data.length, w = Math.min(28, slot * 0.6);
  const short = (c: number) => { const d = c / 100; return d >= 1000 ? `$${d / 1000}k` : `$${d}`; };
  return <div className="stack"><div className="chart"><svg viewBox={`0 0 ${W} ${H}`} role="group" aria-label={label}>
    {[0, 0.5, 1].map((k) => <g key={k}><line x1={L} x2={W} y1={y(top * k)} y2={y(top * k)} stroke="var(--line)" /><text x={L - 8} y={y(top * k) + 4} textAnchor="end">{short(top * k)}</text></g>)}
    {target > 0 && <><line x1={L} x2={W} y1={y(target)} y2={y(target)} stroke="var(--ink-2)" strokeDasharray="5 4" /><text x={W} y={y(target) - 5} textAnchor="end">goal {short(Math.round(target / 10_000) * 10_000)}</text></>}
    {data.map((d, i) => { const x = L + slot * i + (slot - w) / 2, h = y(0) - y(d.amount), r = Math.min(4, h); return <g key={d.month} tabIndex={0} role="img" aria-label={`${monthName(d.month, true)}: ${money(d.amount)}`} onMouseEnter={() => setHit(i)} onMouseLeave={() => setHit(null)} onFocus={() => setHit(i)} onBlur={() => setHit(null)}>
      <rect x={L + slot * i} y={T} width={slot} height={H - T - B} fill="transparent" />{h > 0 && <path className="bar" style={{ animationDelay: `${i * 35}ms` }} d={`M${x} ${y(0)}v${-(h - r)}q0 ${-r} ${r} ${-r}h${w - 2 * r}q${r} 0 ${r} ${r}v${h - r}z`} />}<text x={x + w / 2} y={H - 6} textAnchor="middle">{monthName(d.month)}</text></g>; })}</svg>
    {hit !== null && <div className="tip" style={{ left: `${((L + slot * (hit + 0.5)) / W) * 100}%`, top: `${(y(data[hit].amount) / H) * 100}%`, marginTop: -6 }}>{monthName(data[hit].month, true)}: <b>{money(data[hit].amount)}</b></div>}</div>
    <details><summary>Show as table</summary><table><tbody>{data.map((d) => <tr key={d.month}><td>{monthName(d.month, true)}</td><td className="r">{money(d.amount)}</td></tr>)}</tbody></table></details></div>;
}

const SETUP: [string, string, string][] = [["company", "Add your phone and address", "/settings"], ["prices", "Add what you sell to the price book", "/price-book"], ["team", "Invite your team", "/settings"], ["customers", "Import or add customers", "/customers"], ["job", "Create your first job", "/jobs"], ["paid", "Record your first payment", "/invoices"]];
function Setup() {
  const { data } = useApi<Obj>("/setup"); if (!data || SETUP.every(([k]) => data[k])) return null;
  return <div className="card"><h2>Get set up: {SETUP.filter(([k]) => data[k]).length} of {SETUP.length} done</h2><ul className="plain log">{SETUP.map(([k, l, to]) => <li key={k} className="row">{data[k] ? <><span className="tag green">Done</span><span className="muted">{l}</span></> : <><span className="tag">To do</span><Link to={to}>{l}</Link></>}</li>)}</ul></div>;
}

export function Home() {
  const { s: { user, company } } = useSession(); const tz = company.timezone; const today = dayIn(new Date(), tz); const office = user.role !== "tech";
  const { data: jobs, error } = useApi<Obj[]>(`/jobs?from=${zoned(today, "00:00", tz).toISOString()}&to=${zoned(addDays(today, 1), "00:00", tz).toISOString()}`); const { data: r } = useApi<Obj>(office ? "/reports" : null);
  const { data: team } = useApi<Obj[]>(office ? "/team/now" : null); const { data: tasks, reload: reloadTasks } = useApi<Obj[]>("/tasks"); const { data: g } = useApi<Obj>(office && company.goal ? `/insights?from=${today}&to=${today}` : null);
  const mine = tasks?.filter((x) => !x.done_at && x.assignee_id === user.id && (!x.due_on || x.due_on <= addDays(today, 7))).slice(0, 6); const { s: { new_leads } } = useSession();
  const list = jobs?.filter((j) => j.status !== "canceled"); const t = r?.todo;
  const todo: [number, string, string][] = t ? [[new_leads, "new leads to call", "/leads"], [t.bookings, "booking requests to answer", "/bookings"], [t.unscheduled, "jobs to schedule", "/schedule?view=day"], [t.uninvoiced, "finished jobs to invoice", "/jobs?status=completed"], [t.approved_estimates, "approved estimates to turn into jobs", "/estimates"], [r!.open.overdue_count, "invoices overdue", "/invoices"], [t.plans_due, "plan visits due in 2 weeks", "/plans"]] : [];
  return <div className="page"><div className="top"><h1>{fmtDay(today, { weekday: "long", month: "long", day: "numeric" })}</h1></div>
    {todo.some(([n]) => n) && <nav className="todo" aria-label="Needs attention">{todo.filter(([n]) => n).map(([n, l, to]) => <Link key={l} to={to}><b>{n}</b>{n === 1 ? l.replace(/(lead|request|estimate|invoice|visit|job)s/, "$1") : l}</Link>)}</nav>}
    {user.role === "owner" && <Setup />}
    <div className="card flush"><div className="hd"><h2>{office ? "Today's jobs" : "Your jobs today"}</h2><Link to="/schedule">Open schedule</Link></div>{!list ? <Loading error={error} /> : !list.length ? <div className="empty">Nothing scheduled today.</div> : <div className="scroll"><table className="fold"><tbody>{list.map((j) => <tr key={j.id}><td className="num" style={{ whiteSpace: "nowrap" }}>{fmtTime(j.start_at, tz)}</td><td><Link to={`/jobs/${j.id}`}>{j.title}</Link><div className="muted small">{[j.customer_name, place(j.address)].filter(Boolean).join(", ")}</div></td><td>{j.techs.map((x: Obj) => x.name).join(", ") || <span className="tag amber">Unassigned</span>}</td><td className="r"><JobTag status={j.status} /></td></tr>)}</tbody></table></div>}</div>
    {(!!team?.length || !!mine?.length) && <div className="halves">{!!team?.length && <div className="card"><h2>Team right now</h2><ul className="plain log">{team.map((x) => <li key={x.id} className="feed"><span><i className="dot" style={{ background: x.color }} /><span className="strong">{x.name}</span><span className="muted small">{x.clocked_in ? `, clocked in ${hm(Date.now() - Date.parse(x.clocked_in))}` : ", not clocked in"}</span>{x.job_id && <><br /><Link to={`/jobs/${x.job_id}`}>{x.job_title}</Link></>}</span>{x.job_id ? <JobTag status={x.job_status} /> : <span className="tag">Free</span>}</li>)}</ul></div>}
      {!!mine?.length && <div className="card"><div className="hd"><h2>Your tasks</h2><Link to="/tasks">All tasks</Link></div><TaskList tasks={mine} reload={reloadTasks} /></div>}</div>}
    {g && <div className="card"><div className="hd"><h2>Goal for the year: {money(g.goal)}</h2><Link to="/reports">Details</Link></div><GoalBar g={g} /></div>}
    {r && <><div className="stats"><div><b><Count value={r.collected} /></b>collected this month</div><div><b><Count value={r.open.owed} /></b>owed to you</div><div><b className={r.open.overdue ? "err" : ""}><Count value={r.open.overdue} /></b>overdue</div><div><b><Count value={r.estimates.waiting_value} /></b>in this month's open estimates</div></div>
      <div className="card"><h2>Payments received</h2><MonthBars data={r.months} /></div></>}</div>;
}

/** Plain advice from the company's own numbers. Each line only appears when it applies. */
function nextMoves(g: Obj): [string, string, string][] {
  const p = g.pace, out: [string, string, string][] = [];
  if (g.open.waiting) out.push([`Follow up on ${g.open.waiting} open ${g.open.waiting === 1 ? "estimate" : "estimates"} worth ${money(g.open.waiting_value)}`, "/estimates", "Open estimates"]);
  if (g.open.cold_leads) out.push([`Call ${g.open.cold_leads} ${g.open.cold_leads === 1 ? "lead" : "leads"} waiting more than a day`, "/leads", "Open leads"]);
  if (g.open.overdue) out.push([`Collect ${money(g.open.overdue)} in overdue invoices`, "/invoices", "Open invoices"]);
  if (g.open.lapsed) out.push([`Reach out to ${g.open.lapsed} past ${g.open.lapsed === 1 ? "customer" : "customers"} with no work in 6 months`, "/customers", "Open customers"]);
  if (g.goal && p.left > g.ahead.amount && g.average) out.push([`Book about ${Math.ceil((p.left - g.ahead.amount) / g.average)} more jobs at your ${money(g.average)} average to reach the goal`, "/schedule", "Open schedule"]);
  return out;
}
export function GoalBar({ g }: { g: Obj }) {
  const p = g.pace, pct = (n: number) => `${Math.min(100, (n / g.goal) * 100)}%`;
  return <div className="goal"><div className="goalbar" role="img" aria-label={`${money(g.earned)} of ${money(g.goal)} earned. On pace would be ${money(p.expected)} today.`}><i style={{ width: pct(g.earned + g.ahead.amount) }} className="soft" /><i style={{ width: pct(g.earned) }} /><b style={{ left: pct(p.expected) }} /></div>
    <div className="row legend small"><span><i className="k" />Finished {money(g.earned)}</span><span><i className="k soft" />Booked ahead {money(g.ahead.amount)}</span><span><i className="k line" />Where you'd be on pace {money(p.expected)}</span></div></div>;
}
function Goal({ g, reload }: { g: Obj; reload: () => void }) {
  const { s: { user }, refresh } = useSession(); const [edit, setEdit] = useState(false); const [goal, setGoal] = useState(g.goal); const { busy, error, run } = useAction(); const p = g.pace, moves = nextMoves(g);
  return <div className="card"><div className="hd"><h2>{g.goal ? `This year's goal: ${money(g.goal)}` : "Set a goal for this year"}</h2>{user.role === "owner" && <button className={`btn ${g.goal ? "" : "go"}`} onClick={() => setEdit(true)}>{g.goal ? "Change goal" : "Set goal"}</button>}</div>
    {g.goal ? <><p><span className={`tag ${p.ahead >= 0 ? "green" : "amber"}`}>{p.ahead >= 0 ? "Ahead" : "Behind"} by {money(Math.abs(p.ahead))}</span> {p.left > 0 ? `${money(p.left)} to go, about ${money(p.neededPerWeek)} a week from here.` : "You've reached it."}</p><GoalBar g={g} />
      <div className="aging"><div><b>{money(p.perWeek)}</b><span className="muted small">goal per week</span></div><div><b>{money(p.perMonth)}</b><span className="muted small">goal per month</span></div><div><b>{money(p.perQuarter)}</b><span className="muted small">goal per quarter</span></div><div><b>{g.jobs}</b><span className="muted small">jobs finished, {money(g.average)} average</span></div></div>
      <MonthBars data={g.months} target={p.perMonth} label="Finished work by month" /></> : <p>You've finished {money(g.earned)} of work so far this year. Pick a number and this page shows whether you're on pace, week by week.</p>}
    {moves.length > 0 && <><h3>What would help most</h3><ul className="plain log">{moves.map(([t, to, l]) => <li key={t} className="feed"><span>{t}</span><Link to={to}>{l}</Link></li>)}</ul></>}
    {edit && <Modal title="Goal for the year" onClose={() => setEdit(false)}><form onSubmit={onSubmit(() => run(async () => { await api("/company/options", "PATCH", { goal }); setEdit(false); await Promise.all([reload(), refresh()]); }))}><F label="Finished work before tax"><Money value={goal} onChange={setGoal} /></F>{goal > 0 && <p className="muted">That's {money(Math.round(goal / 12))} a month, or {money(Math.round(goal / 52))} a week.</p>}<Err>{error}</Err><Foot busy={busy} label="Save goal" onClose={() => setEdit(false)} /></form></Modal>}</div>;
}
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function Reports() {
  const { s: { company } } = useSession(); const today = dayIn(new Date(), company.timezone); const [f, setF] = useState({ from: `${today.slice(0, 8)}01`, to: today }); const { data: r, error } = useApi<Obj>(`/reports?from=${f.from}&to=${f.to}`); const { data: g, reload } = useApi<Obj>(`/insights?from=${f.from}&to=${f.to}`);
  const decided = r ? r.estimates.approved + r.estimates.declined : 0; const margin = r ? r.jobs.revenue - r.jobs.cost : 0; const jobs = (n: number) => `${n} ${n === 1 ? "job" : "jobs"}`;
  const presets: [string, string, string][] = [["This month", `${today.slice(0, 8)}01`, today], ["Last 90 days", addDays(today, -89), today], ["This year", `${today.slice(0, 4)}-01-01`, today]];
  return <div className="page"><div className="top"><h1>Reports</h1></div>{g && <Goal key={g.goal} g={g} reload={reload} />}
    <div className="top"><div className="tabs" style={{ marginRight: "auto" }}>{presets.map(([l, a, b]) => <button key={l} aria-pressed={f.from === a && f.to === b} onClick={() => setF({ from: a, to: b })}>{l}</button>)}</div><DateRange f={f} setF={setF} /></div>
    {!r || !g ? <Loading error={error} /> : <><div className="stats"><div><b><Count value={r.collected} /></b>collected</div><div><b><Count value={r.jobs.completed} format={String} /></b>jobs finished</div><div><b>{money(r.jobs.completed ? Math.round(r.jobs.revenue / r.jobs.completed) : 0)}</b>average job, before tax</div><div><b><Count value={margin} /></b>job margin{r.jobs.revenue > 0 && `, ${Math.round((margin / r.jobs.revenue) * 100)}%`}</div><div><b>{decided ? `${Math.round((r.estimates.approved / decided) * 100)}%` : "None yet"}</b>estimates won</div><div><b>{g.ratings.count ? `${g.ratings.average.toFixed(1)} of 5` : "None yet"}</b>{g.ratings.count ? `from ${g.ratings.count} ${g.ratings.count === 1 ? "review" : "reviews"}` : "reviews"}</div></div>
      <div className="card"><h2>Finished work by team member</h2><Bars empty="No finished jobs in these dates." rows={r.team.map((t: Obj) => ({ key: t.id, label: <><i className="dot" style={{ background: t.color }} />{t.name}</>, value: Math.round(t.revenue), note: `${jobs(t.jobs)}, ${(t.hours ?? 0).toFixed(1)} hours on site` }))} /></div>
      <div className="halves"><div className="card"><h2>Best customers</h2><Bars empty="No finished jobs in these dates." rows={g.customers.map((c: Obj) => ({ key: c.id, label: <Link to={`/customers/${c.id}`}>{c.name}</Link>, value: c.amount, note: jobs(c.jobs) }))} /></div>
        <div className="card"><h2>What sells</h2><Bars empty="No finished jobs in these dates." rows={g.services.map((c: Obj) => ({ key: c.name, label: c.name, value: c.amount, note: jobs(c.jobs) }))} /></div>
        <div className="card"><h2>Busiest days</h2><Bars empty="No finished jobs in these dates." rows={g.weekdays.map((d: Obj) => ({ key: d.day, label: WEEKDAYS[d.day], value: d.amount, note: jobs(d.jobs) }))} /></div>
        <div className="card"><h2>Where leads come from</h2><Bars empty="No leads in these dates." format={(n) => `${n} ${n === 1 ? "lead" : "leads"}`} rows={g.sources.map((x: Obj) => ({ key: x.name, label: x.name, value: x.leads, note: `${x.won} won` }))} /></div></div>
      <div className="card"><h2>Payments received, last 12 months</h2><MonthBars data={r.months} /></div><p className="muted small">Revenue is before tax and after discounts, and is split evenly when a crew shares a job. Margin takes off item costs and job expenses.</p></>}</div>;
}

export function PriceBook() {
  const { data, error, reload } = useApi<Obj[]>("/catalog"); const [e, setE] = useState<Obj | null>(null); const { busy, error: err, run } = useAction(); const set = (p: Obj) => setE((x) => ({ ...x, ...p }));
  const save = (x: Obj) => run(async () => { await api(x.id ? `/catalog/${x.id}` : "/catalog", x.id ? "PATCH" : "POST", x); setE(null); await reload(); });
  return <div className="page"><div className="top"><h1>Price book</h1><button className="btn go" onClick={() => setE({ kind: "service", name: "", description: "", category: "", price: 0, cost: 0, taxable: true, bookable: false, duration_minutes: 120 })}>New item</button></div>
    <div className="card flush">{!data ? <Loading error={error} /> : !data.length ? <div className="empty">Add the services and materials you sell, so estimates and jobs take seconds to price.</div> : <div className="scroll"><table><thead><tr><th>Item</th><th>Type</th><th>Category</th><th className="r">Price</th><th className="r">Your cost</th><th /></tr></thead><tbody>{data.map((c) => <tr key={c.id}><td><span className="strong">{c.name}</span>{c.bookable && <> <span className="tag green">Online booking</span></>}<div className="muted small">{c.description}</div></td><td>{c.kind === "service" ? "Service" : "Material"}</td><td>{c.category}</td><td className="r">{money(c.price)}</td><td className="r">{money(c.cost)}</td><td className="r"><button className="btn sm" aria-label={`Edit ${c.name}`} onClick={() => setE(c)}>Edit</button></td></tr>)}</tbody></table></div>}</div>
    {e && <Modal title={e.id ? "Edit item" : "New item"} onClose={() => setE(null)}><form onSubmit={onSubmit(() => save(e))}><F label="Name"><input required autoFocus value={e.name} onChange={(x) => set({ name: x.target.value })} /></F><F label="Description"><textarea value={e.description} onChange={(x) => set({ description: x.target.value })} /></F>
      <div className="g2"><F label="Type"><select value={e.kind} onChange={(x) => set({ kind: x.target.value, bookable: false })}><option value="service">Service</option><option value="material">Material</option></select></F><F label="Category"><input value={e.category} onChange={(x) => set({ category: x.target.value })} /></F><F label="Price"><Money value={e.price} onChange={(price) => set({ price })} /></F><F label="Your cost"><Money value={e.cost} onChange={(cost) => set({ cost })} /></F></div>
      <Check label="Taxable" checked={e.taxable} onChange={(taxable) => set({ taxable })} />{e.kind === "service" && <Check label="Customers can request this on the booking page (shows the price)" checked={e.bookable} onChange={(bookable) => set({ bookable })} />}{e.bookable && <F label="Time to set aside"><select style={{ maxWidth: 200 }} value={e.duration_minutes} onChange={(x) => set({ duration_minutes: Number(x.target.value) })}>{[...new Set([30, 60, 90, 120, 180, 240, 360, 480, e.duration_minutes])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{m < 60 ? `${m} minutes` : `${m / 60} ${m === 60 ? "hour" : "hours"}`}</option>)}</select></F>}<Err>{err}</Err><Foot busy={busy} label="Save item" onClose={() => setE(null)} />{e.id && <div><button type="button" className="btn sm bad" onClick={() => save({ ...e, active: false })}>Remove from price book</button></div>}</form></Modal>}</div>;
}
