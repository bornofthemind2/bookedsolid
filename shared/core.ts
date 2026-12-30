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
