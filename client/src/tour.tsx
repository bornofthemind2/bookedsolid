import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { BookedWeek, calm, Count, Mark, NavIcon } from "./motion.tsx";

const at = (s: number, more: CSSProperties = {}) => ({ animationDelay: `${s}s`, ...more });
const Tick = () => <svg className="d-tick" viewBox="0 0 24 24"><path pathLength="1" d="M5 12.5 10 17.5 19 7" /></svg>;

/* Each demo is drawn in its finished state; the .on class plays how it got there. */
const Dispatch = () => <div className="demo d-board">
  <div className="d-hours"><span>9 AM</span><span>11 AM</span><span>1 PM</span><span>3 PM</span></div>
  <div className="d-lane"><b>Dana</b><i style={{ left: "2%", width: "34%", background: "#a9562a" }}>Sewer line</i><i style={{ left: "56%", width: "30%", background: "#a9562a" }}>Tune-up</i></div>
  <div className="d-lane"><b>Luis</b><i style={{ left: "2%", width: "26%", background: "#6b4aa0" }}>Disposal</i><i className="d-dropped" style={{ left: "40%", width: "42%", background: "#6b4aa0" }}>Water heater<svg className="d-hand" viewBox="0 0 24 24"><path d="M5 3l14 8-6 1.6L10 19z" /></svg></i></div>
  <div className="d-lane"><b>Priya</b><i style={{ left: "24%", width: "32%", background: "#1d7a5c" }}>Repair</i></div>
  <p className="d-note a" style={at(1.9)}><Tick />Luis, 11:30 AM. No overlap.</p>
</div>;
const OnTheWay = () => <div className="demo d-chat">
  <div className="d-road"><span className="d-done" /><svg className="d-van" viewBox="0 0 48 28"><path d="M3 20V5h26v15M29 10h9l7 7v3h-4M35 20H19M11 20H3" /><circle cx="15" cy="21" r="4" /><circle cx="38" cy="21" r="4" /></svg><svg className="d-house" viewBox="0 0 24 24"><path d="M3 11 12 4l9 7M6 9.5V20h12V9.5" /></svg></div>
  <p className="d-msg a" style={at(.7)}>Hi Taylor, Luis is on the way to 702 Hawthorne Dr.</p>
  <p className="d-msg mine a" style={at(1.7)}>Great, the side gate is open.</p>
  <p className="d-msg a" style={at(2.7)}>All finished. Thanks for having us!</p>
</div>;
const Estimate = () => <div className="demo d-est">
  <div className="d-opt"><span>Standard gas</span><b>$1,587.30</b></div>
  <div className="d-opt pick"><span>High-efficiency heat pump</span><b>$3,099.53</b></div>
  <div className="d-sign"><svg viewBox="0 0 220 60"><path pathLength="1" d="M8 42c14-34 24-36 22-12s-12 24-6 8 20-22 22-8-2 14 4 6 12-14 14-4 0 10 8 2 10-30 14-34-6 40 2 38 10-20 18-20 0 20 8 18 12-18 20-18-2 18 8 16 18-10 34-14" /></svg></div>
  <span className="d-stamp" style={at(2.4)}><Tick />Approved</span>
</div>;
const Leads = () => <div className="demo d-pipe">
  {[["New", "Drew C.", "$4,200"], ["Quoted", "Bakery", "$960"], ["Won", "Noor H.", "$3,100"]].map(([l, n, v]) => <div key={l}><b>{l}</b><span className="d-card">{n}<em>{v}</em></span></div>)}
  <span className="d-card d-mover">Harper<em>$7,800</em></span>
  <p className="d-note a" style={at(2.7)}><Tick />Won. Turn it into an estimate or a job.</p>
</div>;
const Booking = () => <div className="demo d-book">
  <div className="d-days">{[["Wed", 6], ["Thu", 7], ["Fri", 8], ["Sat", 9], ["Mon", 11]].map(([d, n]) => <span key={d} className={d === "Fri" ? "tap" : ""}>{d}<b>{n}</b></span>)}</div>
  <div className="d-times">{["8:00 AM", "9:30 AM", "11:00 AM", "1:30 PM", "2:00 PM", "3:30 PM"].map((t, i) => <span key={t} className={`a ${i === 1 ? "tap two" : ""}`} style={at(.9 + i * .07)}>{t}</span>)}</div>
  <div className="d-booked"><Tick /><span><b>You're booked</b>Fri, Jan 8 between 9:30 AM and 10:30 AM</span></div>
</div>;
const Pipe = ({ fixed }: { fixed?: boolean }) => <svg viewBox="0 0 260 150" preserveAspectRatio="xMidYMid slice"><path fill={fixed ? "#dfeaf6" : "#d9d4cb"} d="M0 0h260v150H0z" /><path fill={fixed ? "#c5d7ea" : "#bcb3a4"} d="M0 122h260v28H0z" />
  <g fill="none" strokeWidth="20" stroke={fixed ? "#c67a3c" : "#7d5a41"}><path d="M-5 40h90q22 0 22 22v64" /><path d="M150 40h120" /></g><g fill={fixed ? "#e2a066" : "#5d4230"}><path d="M60 26h18v28H60zM93 76h28v16H93zM165 26h18v28h-18z" /></g><path fill={fixed ? "#2e6db4" : "#8a8f93"} d="M112 27h40v26h-40zM128 10h8v17h-8zM116 6h32v8h-32z" />
  {!fixed && <><path fill="#5f9bd1" d="M40 136q30-10 70-6t60 6q-40 9-70 8t-60-8z" /><g fill="#4d8cc6"><path className="d-drip" d="M107 96q7 10 0 14-7-4 0-14z" /><path className="d-drip two" d="M116 96q7 10 0 14-7-4 0-14z" /></g></>}</svg>;
const OnSite = () => <div className="demo d-site">
  <div className="d-photo"><Pipe /><span className="d-tag">Before</span><div className="d-after"><Pipe fixed /><span className="d-tag">After</span></div><i className="d-wipe" /></div>
  <ul>{["Shut off water", "Replace valve", "Test for leaks"].map((x, i) => <li key={x} style={{ "--t": `${1.2 + i * .55}s` } as CSSProperties}><i><Tick /></i>{x}</li>)}</ul>
  <p className="d-clock"><i />On the clock<b>1h 24m</b></p>
</div>;
const Paid = ({ on }: { on: boolean }) => <div className="demo d-inv">
  {[["Water heater, 50 gal", "$1,150.00"], ["Install labor and permit", "$437.30"], ["50% deposit, paid", "-$793.65"]].map(([l, v], i) => <div className={`d-row a ${i === 2 ? "d-dep" : ""}`} key={l} style={at(.2 + i * .3)}><span>{l}</span><span>{v}</span></div>)}
  <div className="d-row d-total"><b>Left to pay</b><b>{on ? <Count value={79365} /> : "$793.65"}</b></div>
  <div className="d-pay"><span>Pay now</span><span className="d-paid"><Tick />Paid</span></div>
</div>;
const Numbers = ({ on }: { on: boolean }) => <div className="demo d-num">
  <div><span>Finished this year, toward a $260,000 goal</span><b>{on ? <Count value={14820000} /> : "$148,200.00"}</b></div>
  <div className="d-goal"><i /><b /><span>on pace</span></div>
  <div className="d-bars">{[38, 52, 45, 63, 58, 74, 100].map((h, i) => <i key={i} style={at(.5 + i * .09, { height: `${h}%` })} />)}</div>
  <p className="d-note a" style={at(1.7)}><Tick />Ahead of pace. 3 estimates still need a follow-up.</p>
</div>;
const REST: [string, string, string][] = [["/time", "Timesheets", "Hours per person, ready to export"], ["/plans", "Service plans", "Repeat visits that schedule on time"], ["/reviews", "Reviews", "Asked for after every good job"], ["/price-book", "Price book", "One list of prices and costs"], ["/money", "Expenses", "Real margin on each job"], ["/customers", "Customer pages", "Every visit and bill on one link"], ["/tasks", "Tasks", "Follow-ups with a name and date"], ["/inbox", "Your wording", "Edit every automatic message"], ["/schedule", "Open-time finder", "The next slot that fits a crew"]];
const Rest = () => <ul className="d-rest">{REST.map(([to, l, t], i) => <li key={l} className="a" style={at(.15 + i * .08)}><NavIcon to={to} /><b>{l}</b><span>{t}</span></li>)}</ul>;

/* In the order a job really happens, from first contact to the end of the year. `read` marks a scene whose picture is text worth reading out. */
const SCENES: { name: string; title: string; text: string; demo: (on: boolean) => ReactNode; read?: boolean }[] = [
  { name: "Leads", title: "Don't let a lead go cold.", text: "Website inquiries and calls you jot down sit on one board, from first contact to won.", demo: () => <Leads /> },
  { name: "Online booking", title: "Let customers book themselves.", text: "They see times your crew is really free, and can add photos of the problem.", demo: () => <Booking /> },
  { name: "Estimates", title: "Send options. Get a signature.", text: "Customers compare choices with photos, pick one and sign, on their phone or yours.", demo: () => <Estimate /> },
  { name: "Scheduling", title: "Drag a job onto a crew.", text: "See everyone's day, week or month. Overlaps show up before you let go.", demo: () => <Dispatch /> },
  { name: "Customer updates", title: "Nobody waits by the window.", text: "Tap On my way and the customer hears from you by text or email. Text replies land in one inbox.", demo: () => <OnTheWay /> },
  { name: "On the job", title: "Show the work was done right.", text: "Before and after photos, checklists with required steps and a time clock, from any phone.", demo: () => <OnSite /> },
  { name: "Invoices", title: "Take a deposit. Bill the rest.", text: "The final invoice subtracts what's already billed. Take payment by card, cash or check.", demo: (on) => <Paid on={on} /> },
  { name: "Goals and reports", title: "Know if you're on pace.", text: "Set a goal for the year and see what would help most: estimates, leads or overdue bills.", demo: (on) => <Numbers on={on} /> },
  { name: "Everything else", title: "And the rest of the office.", text: "The small jobs that eat your evenings, handled in the same place.", demo: () => <Rest />, read: true },
];
const NAMES = ["Welcome", ...SCENES.map((s) => s.name), "Get started"]; const LAST = NAMES.length - 1; const HOLD = 5000;

/** Sign-in side panel: scroll it, or press play, to watch each feature act itself out. */
export function Tour() {
  const reel = useRef<HTMLDivElement>(null); const { pathname } = useLocation();
  const [now, setNow] = useState(0); const [seen, setSeen] = useState<Set<number>>(() => new Set([0])); const [playing, setPlaying] = useState(false);
  useEffect(() => {
    const io = new IntersectionObserver((es) => es.forEach((e) => {
      const n = Number((e.target as HTMLElement).dataset.n);
      if (e.intersectionRatio >= .5) { setNow(n); setSeen((s) => (s.has(n) ? s : new Set(s).add(n))); }
      else if (!e.isIntersecting) setSeen((s) => { if (!s.has(n)) return s; const x = new Set(s); x.delete(n); return x; });
    }), { threshold: [0, .5] });
    reel.current?.querySelectorAll(".scene").forEach((s) => io.observe(s));
    return () => io.disconnect();
  }, []);
  const go = useCallback((n: number) => {
    const el = reel.current?.querySelector<HTMLElement>(`[data-n="${n}"]`);
    if (el) reel.current!.scrollTo({ top: el.offsetTop, behavior: calm() ? "auto" : "smooth" });
  }, []);
  useEffect(() => {
    if (!playing) return;
    const t = setTimeout(() => (now === LAST ? setPlaying(false) : go(now + 1)), now === 0 ? 700 : HOLD);
    return () => clearTimeout(t);
  }, [playing, now, go]);
  const stop = () => setPlaying(false); const cls = (n: number) => `scene ${seen.has(n) ? "on" : ""}`;
  return <>
    <div className="reel" ref={reel} tabIndex={0} role="region" aria-label="Product tour" onWheel={stop} onTouchStart={stop} onPointerDown={stop} onKeyDown={stop}>
      <section className={`${cls(0)} hero`} data-n={0}><div><h1>Keep every crew booked and every job paid.</h1><p>From the first call to the final payment, for plumbing, HVAC, electrical, cleaning and other home service companies.</p></div><BookedWeek live={seen.has(0)} /></section>
      {SCENES.map((s, i) => <section className={cls(i + 1)} data-n={i + 1} key={s.name}><div><h2 className="a">{s.title}</h2><p className="a" style={at(.1)}>{s.text}</p></div><div className="stage" aria-hidden={!s.read}>{s.demo(seen.has(i + 1))}</div></section>)}
      <section className={`${cls(LAST)} finale`} data-n={LAST}><Mark key={String(seen.has(LAST))} size={112} /><h2 className="a" style={at(.3)}>Get your week booked solid.</h2>
        {pathname === "/signup" ? <button type="button" className="btn a" style={at(.45)} onClick={() => document.querySelector<HTMLElement>(".gate .panel input")?.focus()}>Start with your company name</button>
          : !pathname.startsWith("/invite") && <Link className="btn a" style={at(.45)} to="/signup">Create your company</Link>}</section>
    </div>
    <div className="reelbar">
      <button type="button" className="playbtn" onClick={() => { if (!playing && now === LAST) go(0); setPlaying(!playing); }}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={playing ? "M7 5h4v14H7zM13 5h4v14h-4z" : "M8 5v14l11-7z"} /></svg>{playing ? "Pause" : now === LAST ? "Watch again" : "Watch the tour"}</button>
      <div className="dots">{NAMES.map((n, i) => <button type="button" key={n} aria-label={n} title={n} aria-current={i === now ? "step" : undefined} className={i < now ? "past" : ""} onClick={() => { stop(); go(i); }}><i><b key={`${now}${playing}`} className={playing && i === now ? "run" : ""} /></i></button>)}</div>
      <span className={`hint ${now ? "gone" : ""}`} aria-hidden="true">Scroll<svg viewBox="0 0 24 24"><path d="M12 5v14M6 13l6 6 6-6" /></svg></span>
    </div>
  </>;
}
