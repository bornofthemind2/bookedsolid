import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { money } from "../../shared/core.ts";

export const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The BookedSolid mark. The binding notches, header rule and check are cut out of the tile.
 * It draws itself when it appears and again on hover; `loop` keeps drawing while something loads.
 */
export function Mark({ size = 30, loop }: { size?: number; loop?: boolean }) {
  const id = useId();
  return <svg className={`mark ${loop ? "loop" : ""}`} width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
    <defs>
      <linearGradient id={`${id}g`} x1="0" y1="0" x2="1" y2="1"><stop stopColor="var(--logo-a)" offset="0" /><stop stopColor="var(--logo-b)" offset="1" /></linearGradient>
      <mask id={`${id}m`}>
        <rect width="100" height="100" fill="#fff" />
        <rect className="notch" x="29" y="-8" width="10" height="21" rx="5" /><rect className="notch two" x="58" y="-8" width="10" height="21" rx="5" />
        <rect className="rule" x="-6" y="29" width="112" height="7" rx="3.5" />
        <path className="tick" pathLength="1" d="M25 62 L42 79 L94 27" stroke="#000" strokeWidth="13" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </mask>
    </defs>
    <rect width="100" height="100" rx="26" fill={`url(#${id}g)`} mask={`url(#${id}m)`} />
  </svg>;
}
export const Logo = () => <><Mark /><span className="wordmark">Booked<i>Solid</i></span></>;

/** Counts from the previous value to the new one. */
export function Count({ value, format = money }: { value: number; format?: (n: number) => string }) {
  const [shown, setShown] = useState(() => (calm() ? value : 0)); const from = useRef(shown);
  useEffect(() => {
    if (calm()) { setShown(value); from.current = value; return; }
    const a = from.current, t0 = performance.now(); let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, Math.max(0, (t - t0) / 700)), v = k === 1 ? value : Math.round(a + (value - a) * (1 - (1 - k) ** 3));
      from.current = v; setShown(v); if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <><span aria-hidden="true">{format(shown)}</span><span className="sr">{format(value)}</span></>;
}

/** Navigation with a highlight that glides to the current page. */
export function GlideNav({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLElement>(null); const { pathname } = useLocation(); const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const measure = () => { const a = ref.current?.querySelector<HTMLElement>("a.active"); setBox(a ? { x: a.offsetLeft, y: a.offsetTop, w: a.offsetWidth, h: a.offsetHeight } : null); };
    measure();
    const nav = ref.current, a = nav?.querySelector<HTMLElement>("a.active");
    if (nav && a && nav.scrollWidth > nav.clientWidth) nav.scrollTo({ left: a.offsetLeft - 40, behavior: calm() ? "auto" : "smooth" });
    const ro = new ResizeObserver(measure); if (nav) { ro.observe(nav); nav.querySelectorAll("a").forEach((x) => ro.observe(x)); }
    return () => ro.disconnect();
  }, [pathname]);
  return <nav aria-label="Main" ref={ref}>{box && <span className="glide" style={{ transform: `translate(${box.x}px,${box.y}px)`, width: box.w, height: box.h }} />}{children}</nav>;
}

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"], CREW = ["#a9562a", "#6b4aa0", "#1d7a5c"];
const WORK: [string, number][] = [["Drain", 18900], ["Tune-up", 14900], ["Install", 158730], ["Repair", 32400], ["Deep clean", 26000], ["Wiring", 48500], ["Inspect", 8900], ["Mowing", 6500]];
const FILL = [0, 6, 3, 12, 8, 10, 1, 14, 5, 7, 4, 11, 2, 9, 13];

/** Sign-in page opener: the week fills itself once each time it comes into view, until someone taps a slot and takes over. */
export function BookedWeek({ live }: { live: boolean }) {
  const N = FILL.length; const [on, setOn] = useState<Set<number>>(() => new Set(calm() ? FILL : [])); const [mine, setMine] = useState(false); const full = on.size === N;
  useEffect(() => {
    if (calm() || !live || mine) return;
    setOn(new Set()); const ts = FILL.map((n, i) => setTimeout(() => setOn((s) => new Set(s).add(n)), 600 + i * 270));
    return () => ts.forEach(clearTimeout);
  }, [live, mine]);
  const booked = [...on].reduce((n, x) => n + WORK[x % WORK.length][1], 0), left = N - on.size;
  return <div className={`week-toy ${full ? "full" : ""}`}>
    <div className="wt-days">{DAYS.map((d) => <span key={d}>{d}</span>)}</div>
    <div className="wt-grid">{FILL.map((_, n) => <button type="button" key={n} aria-pressed={on.has(n)} aria-label={`${DAYS[n % 5]} slot ${Math.floor(n / 5) + 1}`} style={{ "--d": `${(n % 5) * 60 + Math.floor(n / 5) * 40}ms`, "--crew": CREW[Math.floor(n / 5)] } as any}
      onClick={() => { setMine(true); setOn((s) => { const x = new Set(s); x.has(n) ? x.delete(n) : x.add(n); return x; }); }}>{on.has(n) ? <span>{WORK[n % WORK.length][0]}</span> : "+"}</button>)}</div>
    <div className="wt-foot"><p className="wt-say" role={mine ? "status" : undefined}>{full ? <><Mark size={26} /> That week is booked solid. <button type="button" onClick={() => { setMine(true); setOn(new Set()); }}>Clear it</button></> : `${left} open ${left === 1 ? "slot" : "slots"}. Tap to fill the week.`}</p>
      <p className="wt-sum"><b key={booked}>{money(booked)}</b> booked</p></div>
  </div>;
}

const STEPS = [["scheduled", "Scheduled"], ["en_route", "On the way"], ["in_progress", "In progress"], ["completed", "Completed"]];
export function JobTrack({ status }: { status: string }) {
  const at = STEPS.findIndex(([k]) => k === status); if (at < 0) return null;
  return <ol className="jobtrack" style={{ "--at": at / (STEPS.length - 1) } as any}>{STEPS.map(([k, l], i) => <li key={k} className={i < at || status === "completed" ? "done" : i === at ? "at" : ""} aria-current={i === at ? "step" : undefined}><i>{(i < at || status === "completed") && <svg viewBox="0 0 24 24" aria-hidden="true"><path pathLength="1" d="M5 12.5 10 17.5 19 7" /></svg>}</i>{l}</li>)}</ol>;
}

const ICONS: Record<string, string> = {
  "/": "M3 3h7v7H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 14h7v7H3z", "/schedule": "M4 5h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM3 10h18M8 3v4M16 3v4",
  "/jobs": "M9 4h6v3H9zM6 5H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-1M8 12h8M8 16h5", "/bookings": "M18 9a6 6 0 1 0-12 0c0 5-2 6-2 6h16s-2-1-2-6M10.3 19a2 2 0 0 0 3.4 0",
  "/inbox": "M4 5h16v11H9l-5 4zM8 9h8M8 12.5h5", "/customers": "M9 4.8a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4zM3 20a6 6 0 0 1 12 0M16 5.3a3.2 3.2 0 0 1 0 5.4M17.5 20a5.6 5.6 0 0 0-2-4",
  "/estimates": "M14 3H7a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V7zM14 3v4h4M9 13h6M9 17h4", "/invoices": "M5 3h14a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM8 8h8M8 12h8M8 16h4",
  "/plans": "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3.5 2", "/price-book": "M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM8 8h7M8 12h5",
  "/reviews": "M12 3.5 13.9 9l5.6 1.9-5.6 1.9L12 18.3l-1.9-5.5L4.5 10.9 10.1 9z", "/reports": "M4 20V10M10 20V4M16 20v-7M22 20H2",
  "/leads": "M4 5h16l-6 7.5V19l-4 2v-8.5z", "/tasks": "M4 6.5 6 8.5 9.5 5M4 16.5l2 2 3.5-3.5M13 7h7M13 17h7", "/time": "M12 6a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15zM12 10v4l2.5 1.5M9.5 2.5h5",
  "/money": "M3 6h18v12H3zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM6 9v6M18 9v6", "/activity": "M3 12h4l3-8 4 16 3-8h4",
  "/settings": "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9L17 7M7 17l-2.1 2.1",
};
export const NavIcon = ({ to }: { to: string }) => <svg className="ni" viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[to]} /></svg>;
