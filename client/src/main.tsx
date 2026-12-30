import "@fontsource/ibm-plex-sans/400.css"; import "@fontsource/ibm-plex-sans/500.css"; import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/archivo/600.css"; import "@fontsource/archivo/700.css"; import "@fontsource/ibm-plex-mono/500.css"; import "@fontsource/ibm-plex-mono/600.css";
import "./style.css";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { dayIn, fmtWhen } from "../../shared/core.ts";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { api, changed, CustomerForm, Ctx, Loading, Menu, useApi, type ApiError, type CreateKind, type Obj, type Session } from "./lib.tsx";
import { Home, PriceBook, Reports } from "./admin.tsx";
import { JobForm, JobPage, Jobs, Schedule } from "./jobs.tsx";
import { Activity, ClockButton, EventForm, ExpenseForm, LeadForm, Leads, MoneyPage, TaskForm, Tasks, Time } from "./ops.tsx";
import { Settings } from "./settings.tsx";
import { Bookings, CustomerPage, Customers, EstimateEdit, EstimatePage, Estimates, Inbox, InvoicePage, Invoices, Plans, Reviews } from "./sales.tsx";
import { GlideNav, Logo, Mark, NavIcon } from "./motion.tsx";
import { Book, Contact, Invite, Login, Portal, PublicEstimate, PublicInvoice, Rate, Signup } from "./public.tsx";

const CREATE: [CreateKind | "estimate", string][] = [["job", "Job"], ["estimate", "Estimate"], ["customer", "Customer"], ["lead", "Lead"], ["event", "Event"], ["task", "Task"], ["expense", "Expense"]];

/** Finds anything by name or number. "/" jumps to it. */
function Search({ office }: { office: boolean }) {
  const [q, setQ] = useState(""); const [term, setTerm] = useState(""); const [open, setOpen] = useState(false); const [at, setAt] = useState(0); const nav = useNavigate(); const box = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null);
  const { data } = useApi<Obj[]>(term ? `/search?q=${encodeURIComponent(term)}` : null); const hits = term && data ? data : null;
  useEffect(() => { const t = setTimeout(() => { setTerm(q.trim()); setAt(0); }, 180); return () => clearTimeout(t); }, [q]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "/" && !/INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement).tagName) && !document.querySelector("dialog[open]")) { e.preventDefault(); input.current?.focus(); } }, away = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("keydown", key); document.addEventListener("pointerdown", away); return () => { document.removeEventListener("keydown", key); document.removeEventListener("pointerdown", away); };
  }, []);
  const go = (h: Obj) => { setOpen(false); setQ(""); input.current?.blur(); nav(h.link); };
  return <div className="find-all" ref={box}><input ref={input} type="search" role="combobox" aria-expanded={open && !!hits} aria-controls="hits" aria-activedescendant={open && hits?.[at] ? `hit${at}` : undefined} aria-label="Search everything" placeholder={office ? "Search customers, jobs, invoices" : "Search your jobs"} value={q} onFocus={() => setOpen(true)} onChange={(e) => { setQ(e.target.value); setOpen(true); }}
    onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); if (!hits?.length) return; if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setAt((at + (e.key === "ArrowDown" ? 1 : hits.length - 1)) % hits.length); } if (e.key === "Enter") go(hits[at]); }} />
    {open && hits && <div className="pop" id="hits" role="listbox">{hits.length ? hits.map((h, i) => <button key={h.link + i} id={`hit${i}`} role="option" aria-selected={i === at} tabIndex={-1} onMouseEnter={() => setAt(i)} onClick={() => go(h)}><span><b>{h.title}</b><span className="muted small">{h.sub}</span></span><span className="muted small">{h.kind}</span></button>) : <p className="muted">Nothing matches "{term}".</p>}</div>}</div>;
}

function Bell({ s, refresh, close }: { s: Session; refresh: () => void; close: () => void }) {
  const { data } = useApi<Obj>("/activity"); useEffect(() => { if (data) api("/activity/seen", "POST").then(refresh, () => {}); }, [data]);
  return <div className="bell"><h3>Notifications</h3>{!data ? <p className="muted">Loading…</p> : !data.alerts.length ? <p className="muted">New requests, approvals, payments and reviews show up here.</p> : <ul className="plain">{data.alerts.slice(0, 12).map((a: Obj) => <li key={a.id} className={a.created_at > data.seen_at ? "new" : ""}><Link to={a.link || "/activity"} onClick={close}>{a.text}</Link><span className="muted small">{fmtWhen(a.created_at, s.company.timezone)}</span></li>)}</ul>}<Link to="/activity" onClick={close}>See all activity</Link></div>;
}

function Staff() {
  const [s, setS] = useState<Session | null>(null); const [err, setErr] = useState<ApiError | null>(null); const [msg, setMsg] = useState(""); const timer = useRef(0);
  const nav = useNavigate(); const { pathname } = useLocation();
  const refresh = useCallback(async () => { try { setS(await api<Session>("/me")); setErr(null); } catch (e) { const x = e as ApiError; setErr(x); if (x.status === 401) setS(null); } }, []); // A lost connection keeps the page, so nobody loses a half-filled form.
  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => { scrollTo(0, 0); }, [pathname]);
  const toast = useCallback((m: string) => { setMsg(m); clearTimeout(timer.current); timer.current = window.setTimeout(() => setMsg(""), 6000); }, []);
  const [making, setMaking] = useState<{ kind: CreateKind; preset?: Obj } | null>(null); const create = useCallback((kind: CreateKind, preset?: Obj) => setMaking({ kind, preset }), []);
  const signedIn = !!s; useEffect(() => { if (!signedIn) return; const t = setInterval(() => { if (!document.hidden) refresh(); }, 60_000); return () => clearInterval(t); }, [signedIn, refresh]);
  const entered = async () => { await refresh(); nav("/"); };

  if (!s && !err) return <Loading />;
  if (!s && err!.status !== 401) return <div className="empty"><p>{err!.message}</p><button className="btn" onClick={refresh}>Try again</button></div>;
  if (!s) return <Routes><Route path="/signup" element={<Signup onDone={entered} />} /><Route path="*" element={<Login onDone={refresh} />} /></Routes>;

  const office = s.user.role !== "tech";
  type L = [string, string, number?];
  const groups: [string, L[]][] = office
    ? [["", [["/", "Today"], ["/schedule", "Schedule"], ["/jobs", "Jobs"], ["/tasks", "Tasks"], ["/time", "Timesheets"]]], ["Customers", [["/leads", "Leads", s.new_leads], ["/bookings", "Requests", s.new_bookings], ["/inbox", "Inbox", s.unread], ["/customers", "Customers"], ["/reviews", "Reviews"]]],
      ["Billing", [["/estimates", "Estimates"], ["/invoices", "Invoices"], ["/plans", "Service plans"], ["/money", "Money"], ["/price-book", "Price book"]]], ["Company", [["/reports", "Reports"], ["/activity", "Activity"], ...(s.user.role === "owner" ? [["/settings", "Settings"] as L] : [])]]]
    : [["", [["/", "Today"], ["/schedule", "Schedule"], ["/jobs", "My jobs"], ["/tasks", "Tasks"], ["/time", "My time"], ["/activity", "Activity"]]]];
  const made = (to?: string, note?: string) => { setMaking(null); changed(); refresh(); if (note) toast(note); if (to) nav(to); }; const shut = () => setMaking(null); const p = making?.preset;
  return <Ctx.Provider value={{ s, refresh, toast, create }}><div className="shell"><div className="side noprint"><Link className="brand" to="/"><Logo /></Link><GlideNav>{groups.map(([g, links]) => <Fragment key={g}>{g && <span className="grp">{g}</span>}{links.map(([to, l, n]) => <NavLink key={to} to={to} end={to === "/"}><NavIcon to={to} />{l}{!!n && <span className="count">{n}</span>}</NavLink>)}</Fragment>)}</GlideNav>
    <div className="who"><span>{s.user.name}<br />{s.company.name}<br /></span><button onClick={async () => { await api("/logout", "POST").catch(() => {}); setS(null); setErr({ status: 401 } as ApiError); nav("/login"); }}>Log out</button></div></div>
    <main><div className="bar noprint"><Search office={office} /><ClockButton /><Menu className="btn icon" title={s.alerts ? `Notifications, ${s.alerts} new` : "Notifications"} label={<><svg className="ni" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 9a6 6 0 1 0-12 0c0 5-2 6-2 6h16s-2-1-2-6M10.3 19a2 2 0 0 0 3.4 0" /></svg>{s.alerts > 0 && <span className="count">{s.alerts}</span>}</>}>{(close) => <Bell s={s} refresh={refresh} close={close} />}</Menu>
      {office ? <Menu className="btn go" label="+ Create">{(close) => <div className="choices">{CREATE.map(([k, l]) => <button key={k} onClick={() => { close(); k === "estimate" ? nav("/estimates/new") : create(k); }}>{l}</button>)}</div>}</Menu> : <button className="btn go" onClick={() => create("task")}>+ Task</button>}</div>
      {making?.kind === "job" && <JobForm preset={p} onClose={shut} onSaved={(id) => made(`/jobs/${id}`)} />}{making?.kind === "customer" && <CustomerForm onClose={shut} onSaved={(c) => made(`/customers/${c.id}`)} />}{making?.kind === "lead" && <LeadForm onClose={shut} onSaved={() => made(undefined, "Lead added.")} />}
      {making?.kind === "task" && <TaskForm preset={p} onClose={shut} onSaved={() => made(undefined, "Task added.")} />}{making?.kind === "event" && <EventForm preset={p ?? { day: dayIn(new Date(), s.company.timezone) }} onClose={shut} onSaved={() => made(undefined, "Event added.")} />}{making?.kind === "expense" && <ExpenseForm preset={p} onClose={shut} onSaved={() => made(undefined, "Expense added.")} />}
      <Routes><Route path="/" element={<Home />} /><Route path="/schedule" element={<Schedule />} /><Route path="/jobs" element={<Jobs />} /><Route path="/jobs/:id" element={<JobPage key={pathname} />} /><Route path="/tasks" element={<Tasks />} /><Route path="/time" element={<Time />} /><Route path="/activity" element={<Activity />} />
      {office && <><Route path="/leads" element={<Leads />} /><Route path="/money" element={<MoneyPage />} /><Route path="/bookings" element={<Bookings />} /><Route path="/customers" element={<Customers />} /><Route path="/customers/:id" element={<CustomerPage key={pathname} />} /><Route path="/estimates" element={<Estimates />} /><Route path="/estimates/new" element={<EstimateEdit />} /><Route path="/estimates/:id" element={<EstimatePage />} /><Route path="/estimates/:id/edit" element={<EstimateEdit />} /><Route path="/invoices" element={<Invoices />} /><Route path="/invoices/:id" element={<InvoicePage />} /><Route path="/plans" element={<Plans />} /><Route path="/price-book" element={<PriceBook />} /><Route path="/inbox" element={<Inbox />} /><Route path="/reviews" element={<Reviews />} /><Route path="/reports" element={<Reports />} /><Route path="/settings" element={<Settings />} /></>}
      <Route path="*" element={<Navigate to="/" replace />} /></Routes></main></div><div role="status" aria-live="polite">{msg && <div className="toast" key={msg}><Mark size={24} />{msg}</div>}</div></Ctx.Provider>;
}

const enter = () => location.assign("/");
createRoot(document.getElementById("root")!).render(<BrowserRouter><Routes><Route path="/book/:slug" element={<Book />} /><Route path="/contact/:slug" element={<Contact />} /><Route path="/my/:token" element={<Portal />} /><Route path="/e/:token" element={<PublicEstimate />} /><Route path="/i/:token" element={<PublicInvoice />} /><Route path="/r/:token" element={<Rate />} /><Route path="/invite/:token" element={<Invite onDone={enter} />} /><Route path="*" element={<Staff />} /></Routes></BrowserRouter>);
