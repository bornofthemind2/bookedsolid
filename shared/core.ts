// Logic used by both the server and the browser. Money is always integer cents.

export type LineItem = {
  name: string;
  description?: string;
  qty: number;
  price: number; // cents, per unit
  cost: number; // cents, per unit
  taxable: boolean;
};

export type Totals = { subtotal: number; discount: number; tax: number; total: number };

export const lineTotal = (i: Pick<LineItem, "qty" | "price">) => Math.round(i.qty * i.price);

/** Discount is spread proportionally over taxable and non-taxable lines before tax. */
export function calcTotals(items: LineItem[], discount: number, taxBps: number): Totals {
  const subtotal = items.reduce((s, i) => s + lineTotal(i), 0);
  const taxable = items.filter((i) => i.taxable).reduce((s, i) => s + lineTotal(i), 0);
  const d = Math.min(Math.max(0, discount), subtotal);
  const taxBase = subtotal ? taxable - (d * taxable) / subtotal : 0;
  const tax = Math.round((taxBase * taxBps) / 10_000);
  return { subtotal, discount: d, tax, total: subtotal - d + tax };
}

export const money = (cents: number) =>
  (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

export const JOB_STATUSES = ["unscheduled", "scheduled", "en_route", "in_progress", "completed", "canceled"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/** Allowed moves. Completed and canceled jobs can be reopened. */
export const JOB_TRANSITIONS: Record<JobStatus, JobStatus[]> = {
  unscheduled: ["canceled"],
  scheduled: ["en_route", "in_progress", "completed", "canceled"],
  en_route: ["in_progress", "scheduled", "canceled"],
  in_progress: ["completed", "canceled"],
  completed: ["in_progress"],
  canceled: ["unscheduled", "scheduled"],
};

export type Role = "owner" | "office" | "tech";

// ---------- Time zones ----------
// Schedules are stored as instants and always shown in the company's time zone.

function parts(d: Date, tz: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(d).map((x) => [x.type, x.value]),
  );
  return p as Record<"year" | "month" | "day" | "hour" | "minute" | "second", string>;
}

/** "YYYY-MM-DD" of an instant in a zone. */
export function dayIn(d: Date | string, tz: string) {
  const p = parts(new Date(d), tz);
  return `${p.year}-${p.month}-${p.day}`;
}

/** "HH:MM" (24h) of an instant in a zone. */
export function timeIn(d: Date | string, tz: string) {
  const p = parts(new Date(d), tz);
  return `${p.hour}:${p.minute}`;
}

/** Wall-clock date and time in a zone to an instant. */
export function zoned(day: string, time: string, tz: string): Date {
  const want = Date.parse(`${day}T${time}:00Z`);
  let guess = want;
  for (let i = 0; i < 2; i++) {
    const p = parts(new Date(guess), tz);
    const seen = Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`);
    guess += want - seen;
  }
  return new Date(guess);
}

export function addDays(day: string, n: number) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Adds months, clamping to the last day (Jan 31 + 1 month = Feb 28). */
export function addMonths(day: string, n: number) {
  const [y, m, d] = day.split("-").map(Number);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0));
  last.setUTCDate(Math.min(d, last.getUTCDate()));
  return last.toISOString().slice(0, 10);
}

export const fmtDay = (day: string, opts: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" }) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { ...opts, timeZone: "UTC" });

export const fmtTime = (d: Date | string, tz: string) =>
  new Date(d).toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });

export const fmtWhen = (d: Date | string, tz: string) => `${fmtDay(dayIn(d, tz))}, ${fmtTime(d, tz)}`;

/** What the customer is told about timing: an exact time, an arrival window, or just the day (-1). */
export function whenText(start: Date | string, arrival: number, tz: string) {
  const day = fmtDay(dayIn(start, tz));
  if (arrival < 0) return `${day}, any time`;
  return arrival ? `${day} between ${fmtTime(start, tz)} and ${fmtTime(new Date(+new Date(start) + arrival * 60_000), tz)}` : `${day} at ${fmtTime(start, tz)}`;
}
export const ARRIVALS: [number, string][] = [[0, "Exact time"], [15, "15 minutes"], [30, "30 minutes"], [60, "1 hour"], [120, "2 hours"], [180, "3 hours"], [240, "4 hours"], [-1, "Any time that day"]];

// ---------- Customer messages ----------
/** Every message a customer can get. Companies can reword each one or turn it off. */
export const TEMPLATES = {
  scheduled: { label: "Appointment confirmed", subject: "Your appointment is scheduled", text: "{company}: you're on our schedule for {job}, {when}. {call}" },
  reminder: { label: "Day-before reminder", subject: "Reminder: upcoming appointment", text: "{company}: a reminder that we'll see you {when} for {job}. {call}" },
  en_route: { label: "On the way", subject: "We're on our way", text: "{company}: {tech} is heading to you now for {job}. {call}" },
  completed: { label: "Job finished", subject: "Thanks for having us", text: "{company}: {job} is finished. Thank you!" },
  review: { label: "Review request", subject: "How did we do?", text: "How did we do? {link}" },
  canceled: { label: "Appointment canceled", subject: "Your appointment is canceled", text: "{company}: your appointment for {job} is canceled. {call}" },
  estimate: { label: "Estimate sent", subject: "Your estimate from {company}", text: "{company} sent you an estimate for {job}: {total}. Review and approve it here: {link}" },
  invoice: { label: "Invoice sent", subject: "Your invoice from {company}", text: "{company} sent you an invoice for {job}. Balance: {balance}, due {due}. View it here: {link}" },
  receipt: { label: "Payment received", subject: "Payment received", text: "{company} received your payment of {total} for {job}. Balance: {balance}. {link}" },
  auto_reply: { label: "Instant reply to new requests and leads", subject: "We got your request", text: "Hi {customer}, thanks for contacting {company}. We got your request and will be in touch soon. {call}" },
} as const;
export type TemplateKey = keyof typeof TEMPLATES;
export const TEMPLATE_KEYS = Object.keys(TEMPLATES) as TemplateKey[];
export const PLACEHOLDERS: Record<string, string> = {
  customer: "Customer's first name", company: "Your company", phone: "Your phone number", call: "\u201cQuestions? Call\u2026\u201d, when you have a phone number",
  job: "The work", when: "Day and arrival time", tech: "Who's coming", total: "Amount", balance: "Still owed", due: "Due date", link: "Private link",
};
export const fillTemplate = (text: string, v: Record<string, string | undefined>) =>
  text.replace(/\{(\w+)\}/g, (all, k) => (k in PLACEHOLDERS ? v[k] ?? "" : all)).replace(/[ \t]{2,}/g, " ").trim();

// ---------- Finding a time ----------
export type Busy = { id: string; from: number; to: number };
export type Slot = { start: number; end: number; crew: string[] };
export const RANGES: Record<string, string> = { today: "Today", week: "This week", next_week: "Next week", month: "This month", next_month: "Next month" };
export function rangeDays(range: string, today: string): [string, string] {
  const sunday = addDays(today, (7 - new Date(`${today}T00:00:00Z`).getUTCDay()) % 7);
  const month = `${today.slice(0, 8)}01`, next = addMonths(month, 1);
  return ({ today: [today, today], week: [today, sunday], next_week: [addDays(sunday, 1), addDays(sunday, 7)], month: [today, addDays(next, -1)], next_month: [next, addDays(addMonths(next, 1), -1)] } as Record<string, [string, string]>)[range] ?? [today, today];
}
/**
 * Openings inside working hours when a whole crew is free. `crews` lists acceptable crews in order of
 * preference. `advance` is how far to move after a hit: the job's length for spread-out suggestions,
 * or one step to list every start time.
 */
export function openSlots(o: { first: string; last: string; minutes: number; tz: string; open: number; close: number; workDays: number[]; crews: string[][]; busy: Busy[]; after: number; perDay?: number; max?: number; advance?: number; between?: [number, number] }): Slot[] {
  const out: Slot[] = [], len = o.minutes * 60_000, step = 30 * 60_000;
  const [lo, hi] = o.between ?? [o.open, o.close]; const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;
  for (let d = o.first; d <= o.last && out.length < (o.max ?? 15); d = addDays(d, 1)) {
    if (!o.workDays.includes(new Date(`${d}T00:00:00Z`).getUTCDay())) continue;
    const end = zoned(d, hh(Math.min(hi, o.close)), o.tz).getTime(); let n = 0;
    for (let t = zoned(d, hh(Math.max(lo, o.open)), o.tz).getTime(); t + len <= end && n < (o.perDay ?? 3) && out.length < (o.max ?? 15);) {
      const crew = t >= o.after && o.crews.find((c) => !o.busy.some((b) => c.includes(b.id) && b.from < t + len && b.to > t));
      if (crew) { out.push({ start: t, end: t + len, crew }); n++; t += Math.max(step, o.advance ?? len); } else t += step;
    }
  }
  return out;
}

// ---------- Goals ----------
/** Where a yearly goal stands today, assuming work arrives evenly through the year. */
export function goalPace(goal: number, earned: number, today: string) {
  const y = today.slice(0, 4), dayN = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;
  const total = dayN(`${Number(y) + 1}-01-01`) - dayN(`${y}-01-01`), gone = dayN(today) - dayN(`${y}-01-01`) + 1;
  const expected = Math.round((goal * gone) / total), left = Math.max(0, goal - earned), weeksLeft = Math.max(1, (total - gone) / 7);
  return { expected, ahead: earned - expected, left, perWeek: Math.round((goal * 7) / total), perMonth: Math.round(goal / 12), perQuarter: Math.round(goal / 4), neededPerWeek: Math.ceil(left / weeksLeft) };
}
