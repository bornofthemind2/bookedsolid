import "@fontsource/ibm-plex-sans/400.css"; import "@fontsource/ibm-plex-sans/500.css"; import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/archivo/600.css"; import "@fontsource/archivo/700.css"; import "@fontsource/ibm-plex-mono/500.css"; import "@fontsource/ibm-plex-mono/600.css";
import "./style.css";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { api, Ctx, Loading, type ApiError, type Session } from "./lib.tsx";
import { Home, PriceBook, Reports, Settings } from "./admin.tsx";
import { JobPage, Jobs, Schedule } from "./jobs.tsx";
import { Bookings, CustomerPage, Customers, EstimateEdit, EstimatePage, Estimates, Inbox, InvoicePage, Invoices, Plans, Reviews } from "./sales.tsx";
import { GlideNav, Logo, Mark, NavIcon } from "./motion.tsx";
import { Book, Invite, Login, PublicEstimate, PublicInvoice, Rate, Signup } from "./public.tsx";

function Staff() {
  const [s, setS] = useState<Session | null>(null); const [err, setErr] = useState<ApiError | null>(null); const [msg, setMsg] = useState(""); const timer = useRef(0);
  const nav = useNavigate(); const { pathname } = useLocation();
  const refresh = useCallback(async () => { try { setS(await api<Session>("/me")); setErr(null); } catch (e) { setS(null); setErr(e as ApiError); } }, []);
  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => { scrollTo(0, 0); }, [pathname]);
  const toast = useCallback((m: string) => { setMsg(m); clearTimeout(timer.current); timer.current = window.setTimeout(() => setMsg(""), 6000); }, []);
  const entered = async () => { await refresh(); nav("/"); };

  if (!s && !err) return <Loading />;
  if (!s && err!.status !== 401) return <div className="empty"><p>{err!.message}</p><button className="btn" onClick={refresh}>Try again</button></div>;
  if (!s) return <Routes><Route path="/signup" element={<Signup onDone={entered} />} /><Route path="*" element={<Login onDone={refresh} />} /></Routes>;

  const office = s.user.role !== "tech";
  const links: [string, string, number?][] = office
    ? [["/", "Today"], ["/schedule", "Schedule"], ["/jobs", "Jobs"], ["/bookings", "Requests", s.new_bookings], ["/inbox", "Inbox", s.unread], ["/customers", "Customers"], ["/estimates", "Estimates"], ["/invoices", "Invoices"], ["/plans", "Service plans"], ["/price-book", "Price book"], ["/reviews", "Reviews"], ["/reports", "Reports"], ...(s.user.role === "owner" ? [["/settings", "Settings"] as [string, string]] : [])]
    : [["/", "Today"], ["/schedule", "Schedule"], ["/jobs", "My jobs"]];
  return <Ctx.Provider value={{ s, refresh, toast }}><div className="shell"><div className="side noprint"><Link className="brand" to="/"><Logo /></Link><GlideNav>{links.map(([to, l, n]) => <NavLink key={to} to={to} end={to === "/"}><NavIcon to={to} />{l}{!!n && <span className="count">{n}</span>}</NavLink>)}</GlideNav>
    <div className="who"><span>{s.user.name}<br />{s.company.name}<br /></span><button onClick={async () => { await api("/logout", "POST").catch(() => {}); setS(null); setErr({ status: 401 } as ApiError); nav("/login"); }}>Log out</button></div></div>
    <main><Routes><Route path="/" element={<Home />} /><Route path="/schedule" element={<Schedule />} /><Route path="/jobs" element={<Jobs />} /><Route path="/jobs/:id" element={<JobPage key={pathname} />} />
      {office && <><Route path="/bookings" element={<Bookings />} /><Route path="/customers" element={<Customers />} /><Route path="/customers/:id" element={<CustomerPage key={pathname} />} /><Route path="/estimates" element={<Estimates />} /><Route path="/estimates/new" element={<EstimateEdit />} /><Route path="/estimates/:id" element={<EstimatePage />} /><Route path="/estimates/:id/edit" element={<EstimateEdit />} /><Route path="/invoices" element={<Invoices />} /><Route path="/invoices/:id" element={<InvoicePage />} /><Route path="/plans" element={<Plans />} /><Route path="/price-book" element={<PriceBook />} /><Route path="/inbox" element={<Inbox />} /><Route path="/reviews" element={<Reviews />} /><Route path="/reports" element={<Reports />} /><Route path="/settings" element={<Settings />} /></>}
      <Route path="*" element={<Navigate to="/" replace />} /></Routes></main></div><div role="status" aria-live="polite">{msg && <div className="toast" key={msg}><Mark size={24} />{msg}</div>}</div></Ctx.Provider>;
}

const enter = () => location.assign("/");
createRoot(document.getElementById("root")!).render(<BrowserRouter><Routes><Route path="/book/:slug" element={<Book />} /><Route path="/e/:token" element={<PublicEstimate />} /><Route path="/i/:token" element={<PublicInvoice />} /><Route path="/r/:token" element={<Rate />} /><Route path="/invite/:token" element={<Invite onDone={enter} />} /><Route path="*" element={<Staff />} /></Routes></BrowserRouter>);
