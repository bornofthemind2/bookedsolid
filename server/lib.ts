import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import type { Q, Row } from "./db.ts";
import { calcTotals, type LineItem, type Role } from "../shared/core.ts";

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export const bad = (m: string) => new HttpError(400, m);
export const notFound = (what: string) => new HttpError(404, `${what} not found`);

const scrypt = promisify(scryptCb) as (p: string, s: Buffer, n: number) => Promise<Buffer>;
export const token = () => randomBytes(24).toString("base64url");
export const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export async function hashPassword(p: string) {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${(await scrypt(p, salt, 64)).toString("hex")}`;
}
export async function checkPassword(p: string, stored: string | null) {
  // Do the same work for unknown accounts so timing doesn't reveal which emails exist.
  const [salt, hash] = (stored ?? `${"0".repeat(32)}:${"0".repeat(128)}`).split(":");
  const got = await scrypt(p, Buffer.from(salt, "hex"), 64);
  return timingSafeEqual(got, Buffer.from(hash, "hex")) && stored !== null;
}

export type Me = { id: string; company_id: string; name: string; email: string; role: Role };
declare global {
  namespace Express { interface Request { me: Me } }
}

const COOKIE = "bs_session";
const WEEK2 = 14 * 86_400_000;
export async function startSession(q: Q, res: Response, userId: string) {
  const t = token();
  await q.query("INSERT INTO sessions VALUES ($1,$2,$3)", [sha(t), userId, new Date(Date.now() + WEEK2)]);
  res.cookie(COOKIE, t, {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: WEEK2, path: "/",
  });
}
export const sessionHash = (req: Request) => {
  const m = /(?:^|;\s*)bs_session=([^;]+)/.exec(req.headers.cookie ?? "");
  return m ? sha(m[1]) : null;
};
export const clearSession = (res: Response) => res.clearCookie(COOKIE, { path: "/" });

export const requireRole = (...roles: Role[]) => (req: Request, _res: Response, next: NextFunction) =>
  next(roles.includes(req.me.role) ? undefined : new HttpError(403, "Your role doesn't have access to this."));

/** Fixed-window limiter. Per process, so it is a speed bump rather than a hard quota. */
export function rateLimit(max: number, windowMs: number) {
  const hits = new Map<string, { n: number; until: number }>();
  return (req: Request, _res: Response, next: NextFunction) => {
    const now = Date.now();
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.until < now) hits.delete(k);
    const k = req.ip ?? "";
    const h = hits.get(k);
    if (!h || h.until < now) hits.set(k, { n: 1, until: now + windowMs });
    else if (++h.n > max) return next(new HttpError(429, "Too many attempts. Wait a few minutes and try again."));
    next();
  };
}

// ---------- Validation ----------
export const s = (max = 200) => z.string().trim().max(max);
export const req = (max = 200) => s(max).min(1, "is required");
export const id = z.uuid();
export const day = z.iso.date();
export const emailOpt = z.union([z.literal(""), z.email().max(200)]);
export const cents = z.number().int().min(0).max(100_000_000);
export const itemsSchema = z.array(z.object({
  name: req(), description: s(1000).default(""),
  qty: z.number().min(0.01).max(10_000), price: cents, cost: cents.default(0), taxable: z.boolean().default(true),
})).max(100);

export function priced(items: LineItem[], discount: number, taxBps: number) {
  const t = calcTotals(items, discount, taxBps);
  if (t.total > 2_000_000_000) throw bad("That total is too large.");
  return t;
}

export function parse<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const r = schema.safeParse(body ?? {});
  if (r.success) return r.data;
  const i = r.error.issues[0];
  throw bad(`${i.path.join(" ").replaceAll("_", " ") || "Request"}: ${i.message}`);
}

export const one = async (q: Q, what: string, sql: string, params: unknown[]): Promise<Row> => {
  const [r] = await q.query(sql, params);
  if (!r) throw notFound(what);
  return r;
};

export async function nextNumber(q: Q, companyId: string, kind: "job" | "estimate" | "invoice"): Promise<number> {
  const [r] = await q.query(
    `UPDATE companies SET next_${kind} = next_${kind} + 1 WHERE id=$1 RETURNING next_${kind} - 1 AS n`, [companyId]);
  return r.n;
}

export const logEvent = (q: Q, companyId: string, jobId: string, userId: string | null, kind: string, body: string) =>
  q.query("INSERT INTO job_events (company_id, job_id, user_id, kind, body) VALUES ($1,$2,$3,$4,$5)",
    [companyId, jobId, userId, kind, body]);

/** Adds to the company's activity feed. `alert` also notifies the office; `for` notifies one person instead. */
export const track = (q: Q, companyId: string, userId: string | null, text: string, link = "", o: { alert?: boolean; for?: string } = {}) =>
  q.query("INSERT INTO activity (company_id, user_id, text, link, alert, for_user) VALUES ($1,$2,$3,$4,$5,$6)", [companyId, userId, text.slice(0, 300), link, !!o.alert, o.for ?? null]);

export const appUrl = () => (process.env.APP_URL ?? process.env.RENDER_EXTERNAL_URL ?? "http://localhost:5173").replace(/\/$/, "");
