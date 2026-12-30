import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import express, { type ErrorRequestHandler, type Request } from "express";
import { z } from "zod";
import type { Db, Q, Row } from "./db.ts";
import {
  appUrl, bad, cents, checkPassword, clearSession, day, emailOpt, hashPassword, HttpError, id, itemsSchema, logEvent,
  nextNumber, one, parse, priced, rateLimit, req as reqd, requireRole, s, sessionHash, sha, startSession, token, track,
} from "./lib.ts";
import { docNotice, jobNotice, receiveSms, reviewAfterPayment, send, verifyTwilio } from "./messaging.ts";
import { ALERT_FOR_ME, publicRoutes, staffRoutes, tagList } from "./more.ts";
import { checkout, connectLink, handleEvent, refreshAccount, stripeOn, verifySignature } from "./stripe.ts";
import { addDays, addMonths, dayIn, JOB_TRANSITIONS, money, timeIn, zoned, type JobStatus } from "../shared/core.ts";

const timezone = s(60).refine((tz) => {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return tz !== ""; } catch { return false; }
}, "is not a known time zone");
const password = z.string().min(10, "must be at least 10 characters").max(200);
const email = z.email().max(200).toLowerCase();
const COLORS = ["#2f6f9f", "#a8562a", "#6a4fa3", "#1f7a5a", "#a33b5e", "#5d6b1e", "#3d5a8a", "#8a4f7d"];

const addressBody = z.object({ street: reqd(), city: s().default(""), state: s(40).default(""), zip: s(20).default(""), access_notes: s(500).default("") });
const customerBody = z.object({
  name: reqd(), business: s().default(""), email: emailOpt.default(""), phone: s(40).default(""),
  sms_ok: z.boolean().default(false), notes: s(4000).default(""), source: s(100).default(""), tags: tagList.default([]),
});
const jobBody = z.object({
  customer_id: id, address_id: id.nullish(), title: reqd(), description: s(4000).default(""),
  start_at: z.iso.datetime().nullish(), end_at: z.iso.datetime().nullish(),
  tech_ids: z.array(id).max(20).default([]), items: itemsSchema.default([]), discount: cents.default(0),
  checklist: z.array(z.object({ text: reqd(300), done: z.boolean().default(false), required: z.boolean().default(false) })).max(50).default([]),
  tags: tagList.default([]), arrival_minutes: z.number().int().min(-1).max(480).default(0),
  repeat: z.object({ unit: z.enum(["week", "month"]), every: z.number().int().min(1).max(12), times: z.number().int().min(2).max(26) }).nullish(),
  notify: z.boolean().default(false),
});
const estimateBody = z.object({
  customer_id: id, address_id: id.nullish(), title: reqd(), message: s(4000).default(""),
  options: z.array(z.object({ name: reqd(80), description: s(2000).default(""), photo_id: id.nullish(), items: itemsSchema.min(1, "needs at least one line"), discount: cents.default(0) })).min(1).max(4),
  expires_on: day.nullish(),
});
const catalogBody = z.object({
  kind: z.enum(["service", "material"]), name: reqd(), description: s(1000).default(""), category: s(100).default(""),
  price: cents, cost: cents.default(0), taxable: z.boolean().default(true), bookable: z.boolean().default(false), active: z.boolean().default(true), duration_minutes: z.number().int().min(15).max(720).default(120),
});
const planBody = z.object({
  customer_id: id, address_id: id.nullish(), name: reqd(), interval_months: z.number().int().min(1).max(24), interval_unit: z.enum(["week", "month"]).default("month"),
  items: itemsSchema.default([]), next_due: day, active: z.boolean().default(true),
});

const TECHS = `COALESCE((SELECT json_agg(json_build_object('id',u.id,'name',u.name,'color',u.color) ORDER BY u.name)
  FROM job_techs t JOIN users u ON u.id=t.user_id WHERE t.job_id=j.id), '[]') AS techs`;
const ADDR = `CASE WHEN a.id IS NULL THEN NULL ELSE json_build_object('id',a.id,'street',a.street,'city',a.city,'state',a.state,'zip',a.zip,'access_notes',a.access_notes) END AS address`;
const JOB_SELECT = `SELECT j.*, NULL AS review_token, c.name AS customer_name, c.phone AS customer_phone, ${ADDR}, ${TECHS}
  FROM jobs j JOIN customers c ON c.id=j.customer_id LEFT JOIN addresses a ON a.id=j.address_id`;

export function createApp(db: Db) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", process.env.NODE_ENV === "production" ? 1 : false);
  app.use((_req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "same-origin",
      "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    });
    next();
  });

  // Needs the raw body, so it comes before the JSON parser.
  app.post("/api/stripe/webhook", express.raw({ type: "*/*", limit: "1mb" }), async (req, res) => {
    const secret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!secret || !verifySignature(req.body, req.get("stripe-signature"), secret)) throw bad("Bad signature");
    await handleEvent(db, JSON.parse(req.body.toString("utf8")));
    res.json({ received: true });
  });

  app.post("/api/twilio/sms", express.urlencoded({ extended: false, limit: "50kb" }), async (req, res) => {
    const secret = process.env.TWILIO_AUTH_TOKEN;
    if (!secret || !verifyTwilio(`${appUrl()}/api/twilio/sms`, req.body ?? {}, req.get("x-twilio-signature"), secret)) throw bad("Bad signature");
    await receiveSms(db, req.body);
    res.type("text/xml").send("<Response/>");
  });

  const small = express.json({ limit: "300kb" }), large = express.json({ limit: "2500kb" }); // large where photos arrive
  app.use((req, res, next) => (/^\/api\/(photos|jobs\/[^/]+\/photos|public\/book\/[^/]+)$/.test(req.path) ? large : small)(req, res, next));
  app.use("/api", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    // Cross-site forms can't send JSON without a preflight, which we never grant.
    if (!["GET", "HEAD"].includes(req.method) && !req.is("application/json")) return next(new HttpError(415, "Send JSON."));
    next();
  });

  app.get("/api/health", async (_req, res) => { await db.query("SELECT 1"); res.json({ ok: true }); });

  // ---------- Accounts ----------
  const authLimit = rateLimit(process.env.NODE_ENV === "test" ? 1000 : 20, 15 * 60_000);

  app.post("/api/signup", authLimit, async (req, res) => {
    const b = parse(z.object({ company: reqd(120), trade: s(60).default(""), name: reqd(), email, password, timezone }), req.body);
    const hash = await hashPassword(b.password);
    const base = b.company.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "company";
    await db.tx(async (q) => {
      if ((await q.query("SELECT 1 FROM users WHERE email=$1", [b.email])).length) throw new HttpError(409, "That email already has an account. Log in instead.");
      const taken = (await q.query("SELECT 1 FROM companies WHERE slug=$1", [base])).length;
      const slug = taken ? `${base}-${token().replace(/[^a-z0-9]/gi, "").slice(0, 5).toLowerCase()}` : base;
      const [c] = await q.query("INSERT INTO companies (name, slug, trade, email, timezone) VALUES ($1,$2,$3,$4,$5) RETURNING id",
        [b.company, slug, b.trade, b.email, b.timezone]);
      const [u] = await q.query("INSERT INTO users (company_id, name, email, role, password_hash, color) VALUES ($1,$2,$3,'owner',$4,$5) RETURNING id",
        [c.id, b.name, b.email, hash, COLORS[0]]);
      await startSession(q, res, u.id);
    });
    res.status(201).json({ ok: true });
  });

  app.post("/api/login", authLimit, async (req, res) => {
    const b = parse(z.object({ email, password: z.string().max(200) }), req.body);
    const [u] = await db.query("SELECT id, password_hash FROM users WHERE email=$1 AND active", [b.email]);
    if (!(await checkPassword(b.password, u?.password_hash ?? null))) throw new HttpError(401, "That email and password don't match.");
    await db.query("UPDATE users SET last_login_at=now() WHERE id=$1", [u.id]);
    await startSession(db, res, u.id);
    res.json({ ok: true });
  });

  app.post("/api/logout", async (req, res) => {
    const h = sessionHash(req);
    if (h) await db.query("DELETE FROM sessions WHERE token_hash=$1", [h]);
    clearSession(res);
    res.json({ ok: true });
  });

  app.get("/api/invites/:token", authLimit, async (req, res) => {
    res.json(await one(db, "Invite", `SELECT u.name, u.email, c.name AS company FROM users u JOIN companies c ON c.id=u.company_id
      WHERE invite_hash=$1 AND invite_expires > now() AND active`, [sha(String(req.params.token))]));
  });
  app.post("/api/invites/:token", authLimit, async (req, res) => {
    const b = parse(z.object({ password }), req.body);
    const u = await one(db, "Invite", `UPDATE users SET password_hash=$2, invite_hash=NULL, invite_expires=NULL
      WHERE invite_hash=$1 AND invite_expires > now() AND active RETURNING id`, [sha(String(req.params.token)), await hashPassword(b.password)]);
    await db.query("DELETE FROM sessions WHERE user_id=$1", [u.id]);
    await startSession(db, res, u.id);
    res.json({ ok: true });
  });

  // ---------- Public customer pages ----------
  const publicLimit = rateLimit(process.env.NODE_ENV === "test" ? 1000 : 120, 15 * 60_000);
  const bookLimit = rateLimit(process.env.NODE_ENV === "test" ? 1000 : 8, 60 * 60_000);
  const PUB = `json_build_object('name',co.name,'phone',co.phone,'email',co.email,'address',co.address,'timezone',co.timezone) AS company`;

  // Internal cost never leaves the company.
  const noCost = (items: Row[]) => items.map(({ cost: _c, ...i }) => i);
  const publicPlace = (a: Row | null) => (a ? { street: a.street, city: a.city, state: a.state, zip: a.zip } : null); // gate codes stay private

  publicRoutes(app, db, { publicLimit, bookLimit, createJob: (...a) => createJob(...a), insertCustomer: (...a) => insertCustomer(...a), insertAddress: (...a) => insertAddress(...a) });

  app.get("/api/public/estimates/:token", publicLimit, async (req, res) => {
    const e = await one(db, "Estimate", `SELECT e.number, e.title, e.message, e.status, e.options, e.chosen, e.tax_bps, e.expires_on,
      e.signed_name, e.signature, e.decided_at, e.created_at, c.name AS customer_name, co.doc_options, ${ADDR}, ${PUB} FROM estimates e JOIN customers c ON c.id=e.customer_id JOIN companies co ON co.id=e.company_id LEFT JOIN addresses a ON a.id=e.address_id
      WHERE e.token=$1 AND e.status<>'draft'`, [req.params.token]);
    const { doc_options: show, address, ...rest } = e;
    res.json({ ...rest, layout: show.estimate_layout ?? "stacked", address: show.estimate_address === false ? null : publicPlace(address),
      options: e.options.map(({ photo_id, ...o }: Row) => ({ ...o, photo: photo_id ? `/api/public/estimates/${req.params.token}/photos/${photo_id}` : null, items: noCost(o.items) })), expired: e.status === "sent" && !!e.expires_on && e.expires_on < dayIn(new Date(), e.company.timezone) });
  });
  app.post("/api/public/estimates/:token", publicLimit, async (req, res) => {
    const b = parse(z.discriminatedUnion("decision", [
      z.object({ decision: z.literal("approved"), signed_name: reqd(), option: z.number().int().min(0), total: z.number().int(),
        consent: z.literal(true, "Agree to sign electronically first."), signature: z.string().max(150_000).regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/).nullish() }),
      z.object({ decision: z.literal("declined") }),
    ]), req.body);
    await db.tx(async (q) => {
      const e = await one(q, "Estimate", `SELECT e.*, co.timezone FROM estimates e JOIN companies co ON co.id=e.company_id
        WHERE token=$1 AND status<>'draft' FOR UPDATE OF e`, [req.params.token]);
      if (e.status !== "sent") throw new HttpError(409, `This estimate was already ${e.status}.`);
      if (e.expires_on && e.expires_on < dayIn(new Date(), e.timezone)) throw new HttpError(409, "This estimate has expired. Contact the company for a new one.");
      // The signer agrees to the price they were shown, not one edited since.
      if (b.decision === "declined") {
        await q.query("UPDATE estimates SET status='declined', decided_at=now() WHERE id=$1", [e.id]);
        return void (await track(q, e.company_id, null, `Estimate #${e.number} for ${e.title} was declined`, `/estimates/${e.id}`, { alert: true }));
      }
      const o = e.options[b.option];
      if (o?.total !== b.total) throw new HttpError(409, "This estimate was updated. Reload the page to review the new price.");
      await q.query(`UPDATE estimates SET status='approved', signed_name=$2, decided_at=now(), chosen=$3, items=$4::jsonb, subtotal=$5, discount=$6, tax=$7, total=$8, signature=$9 WHERE id=$1`,
        [e.id, b.signed_name, b.option, JSON.stringify(o.items), o.subtotal, o.discount, o.tax, o.total, b.signature ?? null]);
      await track(q, e.company_id, null, `Estimate #${e.number} approved by ${b.signed_name}: ${money(o.total)}`, `/estimates/${e.id}`, { alert: true });
    });
    res.json({ ok: true });
  });

  app.get("/api/public/invoices/:token", publicLimit, async (req, res) => {
    const i = await one(db, "Invoice", `SELECT i.number, i.title, i.status, i.items, i.tax_bps, i.subtotal, i.discount, i.tax, i.total, i.paid, i.due_on, i.created_at,
      c.name AS customer_name, co.stripe_ready, co.doc_options, j.start_at AS service_at, ${ADDR},
      (SELECT string_agg(split_part(u.name,' ',1), ', ' ORDER BY u.name) FROM job_techs t JOIN users u ON u.id=t.user_id WHERE t.job_id=i.job_id) AS served_by,
      ${PUB} FROM invoices i JOIN customers c ON c.id=i.customer_id JOIN companies co ON co.id=i.company_id LEFT JOIN jobs j ON j.id=i.job_id LEFT JOIN addresses a ON a.id=j.address_id
      WHERE i.token=$1 AND i.status<>'draft'`, [req.params.token]);
    const { stripe_ready, doc_options: show, ...rest } = i;
    res.json({ ...rest, address: show.invoice_address === false ? null : publicPlace(i.address), served_by: show.invoice_tech === false ? null : i.served_by, service_at: show.invoice_date === false ? null : i.service_at, items: noCost(i.items), can_pay: stripeOn() && stripe_ready && i.status === "sent" && i.total - i.paid >= 50 });
  });
  app.post("/api/public/invoices/:token/checkout", publicLimit, async (req, res) => {
    const i = await one(db, "Invoice", "SELECT * FROM invoices WHERE token=$1 AND status='sent'", [req.params.token]);
    const [co] = await db.query("SELECT * FROM companies WHERE id=$1", [i.company_id]);
    const [cu] = await db.query("SELECT email FROM customers WHERE id=$1", [i.customer_id]);
    if (!stripeOn() || !co.stripe_ready) throw bad("Online payment isn't available for this invoice.");
    if (i.total - i.paid < 50) throw bad("There's nothing left to pay online.");
    res.json({ url: await checkout(co, i, cu.email) });
  });

  // The public review link is offered whatever the score; asking only happy customers would be review gating.
  app.get("/api/public/reviews/:token", publicLimit, async (req, res) => {
    res.json(await one(db, "Review page", "SELECT j.title, j.rating, co.name AS company, CASE WHEN j.rating IS NULL THEN '' ELSE co.review_url END AS review_url FROM jobs j JOIN companies co ON co.id=j.company_id WHERE j.review_token=$1", [req.params.token]));
  });
  app.post("/api/public/reviews/:token", publicLimit, async (req, res) => {
    const b = parse(z.object({ rating: z.number().int().min(1).max(5), review: s(2000).default("") }), req.body);
    await one(db, "Open review", "UPDATE jobs SET rating=$2, review=$3, reviewed_at=now() WHERE review_token=$1 AND rating IS NULL RETURNING id, company_id, title", [req.params.token, b.rating, b.review])
      .then((j) => track(db, j.company_id, null, `New ${b.rating}-star review for ${j.title}`, "/reviews", { alert: true }));
    res.json({ ok: true });
  });

  // ---------- Everything below needs a login ----------
  const api = express.Router();
  app.use("/api", api);
  api.use(async (req, _res, next) => {
    const h = sessionHash(req);
    const [u] = h ? await db.query(`SELECT u.id, u.company_id, u.name, u.email, u.role FROM sessions s JOIN users u ON u.id=s.user_id
      WHERE s.token_hash=$1 AND s.expires_at > now() AND u.active`, [h]) : [];
    if (!u) throw new HttpError(401, "Log in to continue.");
    req.me = u as Request["me"];
    next();
  });
  api.param("id", (_req, _res, next, v) => next(id.safeParse(v).success ? undefined : new HttpError(404, "Not found")));

  const office = requireRole("owner", "office");
  const owner = requireRole("owner");
  const company = (r: Request, q: Q = db) => one(q, "Company", "SELECT * FROM companies WHERE id=$1", [r.me.company_id]);

  api.get("/me", async (req, res) => {
    const c = await company(req);
    const { stripe_account_id, goal, ...co } = c;
    res.json({
      user: req.me, company: { ...co, ...(req.me.role === "tech" ? {} : { goal: Number(goal) }), stripe_linked: !!stripe_account_id },
      services: { stripe: stripeOn(), email: !!(process.env.RESEND_API_KEY && process.env.EMAIL_FROM), sms: !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM) },
      app_url: appUrl(),
      unread: req.me.role === "tech" ? 0 : (await db.query("SELECT count(*)::int n FROM messages WHERE company_id=$1 AND inbound AND read_at IS NULL", [c.id]))[0].n,
      alerts: (await db.query(`SELECT count(*)::int n FROM activity a JOIN users u ON u.id=$2 WHERE a.company_id=$1 AND a.created_at>u.seen_at AND ${ALERT_FOR_ME}`, [c.id, req.me.id, req.me.role !== "tech"]))[0].n,
      new_leads: req.me.role === "tech" ? 0 : (await db.query("SELECT count(*)::int n FROM leads WHERE company_id=$1 AND stage='new'", [c.id]))[0].n,
      clock: (await db.query("SELECT t.id, t.start_at, t.job_id, j.title AS job_title FROM time_entries t LEFT JOIN jobs j ON j.id=t.job_id WHERE t.user_id=$1 AND t.end_at IS NULL", [req.me.id]))[0] ?? null,
      new_bookings: req.me.role === "tech" ? 0 : (await db.query("SELECT count(*)::int n FROM bookings WHERE company_id=$1 AND status='new'", [c.id]))[0].n,
    });
  });

  // ---------- Settings and team ----------
  api.patch("/company", owner, async (req, res) => {
    const b = parse(z.object({
      name: reqd(120), trade: s(60), phone: s(40), email: emailOpt, address: s(300), timezone, tax_bps: z.number().int().min(0).max(3000),
      terms_days: z.number().int().min(0).max(120), open_hour: z.number().int().min(0).max(22), close_hour: z.number().int().min(1).max(23),
      booking_enabled: z.boolean(), reminders_enabled: z.boolean(),
      review_url: z.union([z.literal(""), z.url({ protocol: /^https?$/ }).max(500)]),
    }).refine((x) => x.close_hour > x.open_hour, "Closing time must be after opening time."), req.body);
    await db.query(`UPDATE companies SET name=$2,trade=$3,phone=$4,email=$5,address=$6,timezone=$7,tax_bps=$8,terms_days=$9,open_hour=$10,close_hour=$11,
      booking_enabled=$12,reminders_enabled=$13,review_url=$14 WHERE id=$1`,
      [req.me.company_id, b.name, b.trade, b.phone, b.email, b.address, b.timezone, b.tax_bps, b.terms_days, b.open_hour, b.close_hour, b.booking_enabled, b.reminders_enabled, b.review_url]);
    res.json({ ok: true });
  });
  api.post("/stripe/connect", owner, async (req, res) => {
    if (!stripeOn()) throw bad("Stripe isn't set up on this server yet.");
    res.json({ url: await connectLink(db, await company(req)) });
  });
  api.post("/stripe/refresh", owner, async (req, res) => res.json({ ready: await refreshAccount(db, await company(req)) }));

  api.get("/team", async (req, res) => {
    const rows = await db.query(`SELECT id, name, email, phone, role, color, active, last_login_at, password_hash IS NULL AS invited FROM users WHERE company_id=$1 ORDER BY active DESC, name`, [req.me.company_id]);
    res.json(req.me.role === "tech" ? rows.map(({ id, name, color, active }) => ({ id, name, color, active })) : rows);
  });
  const invite = () => { const t = token(); return { hash: sha(t), expires: new Date(Date.now() + 7 * 86_400_000), url: `${appUrl()}/invite/${t}` }; };
  api.post("/team", owner, async (req, res) => {
    const b = parse(z.object({ name: reqd(), email, phone: s(40).default(""), role: z.enum(["owner", "office", "tech"]) }), req.body);
    const n = (await db.query("SELECT count(*)::int n FROM users WHERE company_id=$1", [req.me.company_id]))[0].n;
    const i = invite();
    const [u] = await db.query(`INSERT INTO users (company_id,name,email,phone,role,color,invite_hash,invite_expires) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (email) DO NOTHING RETURNING id`, [req.me.company_id, b.name, b.email, b.phone, b.role, COLORS[n % COLORS.length], i.hash, i.expires]);
    if (!u) throw new HttpError(409, "That email is already in use.");
    res.status(201).json({ id: u.id, invite_url: i.url });
  });
  /** A fresh link also serves as a password reset; the old password works until it is used. */
  api.post("/team/:id/invite", owner, async (req, res) => {
    const i = invite();
    await one(db, "Team member", "UPDATE users SET invite_hash=$3, invite_expires=$4 WHERE id=$1 AND company_id=$2 AND active RETURNING id", [req.params.id, req.me.company_id, i.hash, i.expires]);
    res.json({ invite_url: i.url });
  });
  api.patch("/team/:id", owner, async (req, res) => {
    const b = parse(z.object({ name: reqd(), phone: s(40), role: z.enum(["owner", "office", "tech"]), active: z.boolean(), color: z.string().regex(/^#[0-9a-f]{6}$/i).nullish() }), req.body);
    if (req.params.id === req.me.id && (b.role !== "owner" || !b.active)) throw bad("You can't remove your own owner access.");
    await one(db, "Team member", "UPDATE users SET name=$3, phone=$4, role=$5, active=$6, color=COALESCE($7,color) WHERE id=$1 AND company_id=$2 RETURNING id",
      [req.params.id, req.me.company_id, b.name, b.phone, b.role, b.active, b.color ?? null]);
    if (!b.active) await db.query("DELETE FROM sessions WHERE user_id=$1", [req.params.id]);
    res.json({ ok: true });
  });

  // ---------- Customers ----------
  api.get("/customers", office, async (req, res) => {
    const term = `%${String(req.query.q ?? "").trim().replace(/[\\%_]/g, "\\$&")}%`;
    res.json(await db.query(`SELECT c.*, a.street, a.city,
        (SELECT count(*)::int FROM jobs j WHERE j.customer_id=c.id) AS job_count,
        (SELECT COALESCE(sum(total-paid),0)::float8 FROM invoices i WHERE i.customer_id=c.id AND i.status='sent') AS balance
      FROM customers c LEFT JOIN LATERAL (SELECT street, city FROM addresses WHERE customer_id=c.id ORDER BY id LIMIT 1) a ON true
      WHERE c.company_id=$1 AND NOT c.archived AND (c.name ILIKE $2 OR c.business ILIKE $2 OR c.email ILIKE $2 OR c.phone ILIKE $2 OR a.street ILIKE $2 OR c.tags::text ILIKE $2)
      ORDER BY lower(c.name) LIMIT 500`, [req.me.company_id, term]));
  });
  const insertCustomer = async (q: Q, cid: string, b: Omit<z.infer<typeof customerBody>, "tags"> & { tags?: string[] }) =>
    (await q.query(`INSERT INTO customers (company_id,name,business,email,phone,sms_ok,notes,source,tags) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb) RETURNING *`,
      [cid, b.name, b.business, b.email, b.phone, b.sms_ok, b.notes, b.source, JSON.stringify(b.tags ?? [])]))[0];
  const insertAddress = async (q: Q, cid: string, customerId: string, a: z.infer<typeof addressBody>) =>
    (await q.query("INSERT INTO addresses (company_id,customer_id,street,city,state,zip,access_notes) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *",
      [cid, customerId, a.street, a.city, a.state, a.zip, a.access_notes]))[0];

  api.post("/customers", office, async (req, res) => {
    const b = parse(customerBody.extend({ address: addressBody.nullish() }), req.body);
    const c = await db.tx(async (q) => {
      const c = await insertCustomer(q, req.me.company_id, b);
      if (b.address) await insertAddress(q, req.me.company_id, c.id, b.address);
      await track(q, req.me.company_id, req.me.id, `Added customer ${c.name}`, `/customers/${c.id}`);
      return c;
    });
    res.status(201).json(c);
  });
  api.post("/customers/import", office, async (req, res) => {
    const row = z.object({ name: reqd(), business: s().default(""), email: emailOpt.default(""), phone: s(40).default(""), notes: s(4000).default(""), street: s().default(""), city: s().default(""), state: s(40).default(""), zip: s(20).default("") });
    const b = parse(z.object({ rows: z.array(z.unknown()).min(1).max(100) }), req.body);
    const cid = req.me.company_id;
    const added = await db.tx(async (q) => {
      await q.query("SELECT 1 FROM companies WHERE id=$1 FOR UPDATE", [cid]); // one import at a time
      let n = 0;
      for (const raw of b.rows) {
        const r = row.safeParse(raw);
        if (!r.success) continue;
        const c = r.data; const phone = c.phone.replace(/\D/g, "").slice(-10);
        const [dupe] = await q.query(`SELECT 1 FROM customers WHERE company_id=$1 AND (($2<>'' AND lower(email)=lower($2)) OR ($3<>'' AND right(regexp_replace(phone,'\\D','','g'),10)=$3)
          OR ($2='' AND $3='' AND lower(name)=lower($4))) LIMIT 1`, [cid, c.email, phone, c.name]);
        if (dupe) continue;
        const cu = await insertCustomer(q, cid, { ...c, sms_ok: false, source: "Imported" });
        if (c.street) await insertAddress(q, cid, cu.id, { ...c, access_notes: "" });
        n++;
      }
      return n;
    });
    res.json({ added, skipped: b.rows.length - added });
  });
  api.get("/customers/:id", office, async (req, res) => {
    const p = [req.params.id, req.me.company_id];
    const c = await one(db, "Customer", "SELECT * FROM customers WHERE id=$1 AND company_id=$2", p);
    const list = (sql: string) => db.query(sql, p);
    res.json({
      ...c,
      addresses: await list("SELECT * FROM addresses WHERE customer_id=$1 AND company_id=$2 ORDER BY id"),
      jobs: await list("SELECT id, number, title, status, start_at, total FROM jobs WHERE customer_id=$1 AND company_id=$2 ORDER BY created_at DESC LIMIT 100"),
      estimates: await list("SELECT id, number, title, status, total, created_at FROM estimates WHERE customer_id=$1 AND company_id=$2 ORDER BY number DESC LIMIT 100"),
      invoices: await list("SELECT id, number, title, status, total, paid, due_on FROM invoices WHERE customer_id=$1 AND company_id=$2 ORDER BY number DESC LIMIT 100"),
      messages: await list("SELECT * FROM messages WHERE customer_id=$1 AND company_id=$2 ORDER BY created_at DESC LIMIT 100"),
    });
  });
  api.patch("/customers/:id", office, async (req, res) => {
    const b = parse(customerBody.extend({ archived: z.boolean().default(false) }), req.body);
    res.json(await one(db, "Customer", `UPDATE customers SET name=$3,business=$4,email=$5,phone=$6,sms_ok=$7,notes=$8,source=$9,archived=$10,tags=$11::jsonb
      WHERE id=$1 AND company_id=$2 RETURNING *`, [req.params.id, req.me.company_id, b.name, b.business, b.email, b.phone, b.sms_ok, b.notes, b.source, b.archived, JSON.stringify(b.tags)]));
  });
  api.post("/customers/:id/addresses", office, async (req, res) => {
    const b = parse(addressBody, req.body);
    await one(db, "Customer", "SELECT id FROM customers WHERE id=$1 AND company_id=$2", [req.params.id, req.me.company_id]);
    res.status(201).json(await insertAddress(db, req.me.company_id, String(req.params.id), b));
  });
  api.post("/customers/:id/messages", office, async (req, res) => {
    const b = parse(z.object({ channel: z.enum(["email", "sms"]), subject: s().default(""), body: reqd(1500) }), req.body);
    const customer = await one(db, "Customer", "SELECT * FROM customers WHERE id=$1 AND company_id=$2", [req.params.id, req.me.company_id]);
    const co = await company(req);
    const m = await send(db, { company: co, customer, channel: b.channel, subject: b.subject || `Message from ${co.name}`, body: b.body });
    if (!m) throw bad(b.channel === "sms" ? "This customer has no phone number or hasn't agreed to texts." : "This customer has no email address.");
    res.status(201).json(m);
  });

  api.get("/inbox", office, async (req, res) => {
    res.json(await db.query(`SELECT * FROM (SELECT DISTINCT ON (m.customer_id) m.customer_id, m.channel, m.body, m.status, m.inbound, m.created_at, c.name AS customer_name,
        (SELECT count(*)::int FROM messages x WHERE x.customer_id=m.customer_id AND x.inbound AND x.read_at IS NULL) AS unread
      FROM messages m JOIN customers c ON c.id=m.customer_id WHERE m.company_id=$1 ORDER BY m.customer_id, m.created_at DESC) t ORDER BY unread > 0 DESC, created_at DESC LIMIT 200`, [req.me.company_id]));
  });
  api.post("/customers/:id/read", office, async (req, res) => {
    await db.query("UPDATE messages SET read_at=now() WHERE customer_id=$1 AND company_id=$2 AND inbound AND read_at IS NULL", [req.params.id, req.me.company_id]);
    res.json({ ok: true });
  });
  api.get("/reviews", office, async (req, res) => {
    res.json(await db.query(`SELECT j.id, j.title, j.rating, j.review, j.reviewed_at, c.name AS customer_name, ${TECHS} FROM jobs j JOIN customers c ON c.id=j.customer_id
      WHERE j.company_id=$1 AND j.rating IS NOT NULL ORDER BY j.reviewed_at DESC LIMIT 200`, [req.me.company_id]));
  });

  // ---------- Price book ----------
  api.get("/catalog", async (req, res) => {
    const rows = await db.query("SELECT * FROM catalog WHERE company_id=$1 AND active ORDER BY kind DESC, category, name", [req.me.company_id]);
    res.json(req.me.role === "tech" ? noCost(rows) : rows);
  });
  const catalogVals = (b: z.infer<typeof catalogBody>) => [b.kind, b.name, b.description, b.category, b.price, b.cost, b.taxable, b.bookable, b.active, b.duration_minutes];
  api.post("/catalog", office, async (req, res) => {
    const b = parse(catalogBody, req.body);
    res.status(201).json((await db.query(`INSERT INTO catalog (company_id,kind,name,description,category,price,cost,taxable,bookable,active,duration_minutes)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`, [req.me.company_id, ...catalogVals(b)]))[0]);
  });
  api.patch("/catalog/:id", office, async (req, res) => {
    const b = parse(catalogBody, req.body);
    res.json(await one(db, "Item", `UPDATE catalog SET kind=$3,name=$4,description=$5,category=$6,price=$7,cost=$8,taxable=$9,bookable=$10,active=$11,duration_minutes=$12
      WHERE id=$1 AND company_id=$2 RETURNING *`, [req.params.id, req.me.company_id, ...catalogVals(b)]));
  });

  // ---------- Jobs ----------
  /** Loads a job the caller may see: techs only reach jobs they are assigned to. */
  const getJob = (q: Q, req: Request, lock = false) => one(q, "Job",
    `SELECT j.* FROM jobs j WHERE j.id=$1 AND j.company_id=$2 ${req.me.role === "tech" ? "AND EXISTS (SELECT 1 FROM job_techs t WHERE t.job_id=j.id AND t.user_id=$3)" : ""} ${lock ? "FOR UPDATE OF j" : ""}`,
    req.me.role === "tech" ? [req.params.id, req.me.company_id, req.me.id] : [req.params.id, req.me.company_id]);

  const setTechs = async (q: Q, cid: string, jobId: string, ids: string[], by: string | null) => {
    const uniq = [...new Set(ids)];
    const ok = await q.query("SELECT id FROM users WHERE company_id=$1 AND id = ANY($2::uuid[])", [cid, uniq]);
    if (ok.length !== uniq.length) throw bad("One of those team members doesn't exist.");
    const had = new Set((await q.query("DELETE FROM job_techs WHERE job_id=$1 RETURNING user_id", [jobId])).map((r) => r.user_id));
    const fresh = uniq.filter((u) => !had.has(u) && u !== by);
    if (fresh.length) {
      const [j] = await q.query("SELECT title FROM jobs WHERE id=$1", [jobId]);
      for (const u of fresh) await track(q, cid, by, `You're assigned to ${j.title}`, `/jobs/${jobId}`, { for: u });
    }
    for (const u of uniq) await q.query("INSERT INTO job_techs (company_id, job_id, user_id) VALUES ($1,$2,$3)", [cid, jobId, u]);
  };
  const checkWindow = (a?: string | null, b?: string | null) => {
    if (!a !== !b) throw bad("Give both a start and an end time.");
    if (a && b && Date.parse(b) <= Date.parse(a)) throw bad("The end time must be after the start time.");
  };

  api.get("/jobs", async (req, res) => {
    const f = parse(z.object({ from: z.iso.datetime().optional(), to: z.iso.datetime().optional(), status: s(30).optional(), q: s(100).optional() }), req.query);
    const p: unknown[] = [req.me.company_id];
    const w = ["j.company_id=$1"];
    const add = (sql: string, v: unknown) => { p.push(v); w.push(sql.replaceAll("?", `$${p.length}`)); };
    if (f.from) add("j.end_at > ?", f.from);
    if (f.to) add("j.start_at < ?", f.to);
    if (f.status) add("j.status = ?", f.status);
    if (f.q) add("(j.title ILIKE ? OR c.name ILIKE ? OR j.number::text ILIKE ? OR j.tags::text ILIKE ?)", `%${f.q.replace(/[\\%_]/g, "\\$&")}%`);
    if (req.me.role === "tech") add("EXISTS (SELECT 1 FROM job_techs t WHERE t.job_id=j.id AND t.user_id=?)", req.me.id);
    const rows = await db.query(`${JOB_SELECT} WHERE ${w.join(" AND ")} ORDER BY ${f.from ? "j.start_at" : "j.number DESC"} LIMIT 500`, p);
    res.json(req.me.role === "tech" ? rows.map((r) => ({ ...r, items: noCost(r.items) })) : rows);
  });

  const createJob = async (q: Q, cid: string, userId: string | null, taxBps: number, b: Omit<z.infer<typeof jobBody>, "notify" | "checklist" | "tags" | "arrival_minutes" | "repeat"> & Partial<Pick<z.infer<typeof jobBody>, "checklist" | "tags" | "arrival_minutes">>, extra: { plan_id?: string; note?: string } = {}) => {
    checkWindow(b.start_at, b.end_at);
    const t = priced(b.items as any, b.discount, taxBps);
    const [j] = await q.query(`INSERT INTO jobs (company_id,number,customer_id,address_id,plan_id,title,description,status,start_at,end_at,items,tax_bps,subtotal,discount,tax,total,checklist,tags,arrival_minutes)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16,$17::jsonb,$18::jsonb,$19) RETURNING *`,
      [cid, await nextNumber(q, cid, "job"), b.customer_id, b.address_id ?? null, extra.plan_id ?? null, b.title, b.description,
        b.start_at ? "scheduled" : "unscheduled", b.start_at ?? null, b.end_at ?? null, JSON.stringify(b.items), taxBps, t.subtotal, t.discount, t.tax, t.total, JSON.stringify(b.checklist ?? []), JSON.stringify(b.tags ?? []), b.arrival_minutes ?? 0]);
    await setTechs(q, cid, j.id, b.tech_ids, userId);
    await logEvent(q, cid, j.id, userId, "system", extra.note ?? "Job created");
    await track(q, cid, userId, `Job #${j.number} created: ${b.title}`, `/jobs/${j.id}`);
    return j;
  };

  api.post("/jobs", office, async (req, res) => {
    const b = parse(jobBody, req.body);
    const c = await company(req);
    if (b.repeat && !b.start_at) throw bad("Give the first visit a date before repeating it.");
    const j = await db.tx(async (q) => {
      const first = await createJob(q, c.id, req.me.id, c.tax_bps, b);
      // Repeats keep the same clock time, including across daylight saving changes.
      for (let n = 1; b.repeat && n < b.repeat.times; n++) {
        const shift = (iso: string) => { const d = dayIn(iso, c.timezone); return zoned(b.repeat!.unit === "week" ? addDays(d, 7 * b.repeat!.every * n) : addMonths(d, b.repeat!.every * n), timeIn(iso, c.timezone), c.timezone).toISOString(); };
        await createJob(q, c.id, req.me.id, c.tax_bps, { ...b, start_at: shift(b.start_at!), end_at: shift(b.end_at!) }, { note: `Visit ${n + 1} of ${b.repeat.times}, repeating from job #${first.number}` });
      }
      return first;
    });
    const message = b.notify && j.start_at ? await jobNotice(db, j.id, "scheduled") : null;
    res.status(201).json({ ...j, message });
  });

  api.get("/jobs/:id", async (req, res) => {
    await getJob(db, req);
    const [j] = await db.query(`${JOB_SELECT} WHERE j.id=$1`, [req.params.id]);
    const tech = req.me.role === "tech";
    res.json({
      ...j, items: tech ? noCost(j.items) : j.items,
      events: await db.query(`SELECT e.id, e.kind, e.body, e.created_at, u.name AS user_name FROM job_events e LEFT JOIN users u ON u.id=e.user_id WHERE e.job_id=$1 ORDER BY e.created_at DESC`, [j.id]),
      invoice: tech ? null : (await db.query("SELECT id, number, status, total, paid, due_on FROM invoices WHERE job_id=$1 AND status<>'void' AND NOT part", [j.id]))[0] ?? null,
      invoices: tech ? [] : await db.query("SELECT id, number, status, total, paid, due_on, part, title FROM invoices WHERE job_id=$1 AND status<>'void' ORDER BY number", [j.id]),
      photos: await db.query("SELECT p.id, p.label, p.created_at, u.name AS user_name FROM photos p LEFT JOIN users u ON u.id=p.user_id WHERE p.job_id=$1 ORDER BY p.created_at", [j.id]),
      time: await db.query(`SELECT t.id, t.start_at, t.end_at, u.name FROM time_entries t JOIN users u ON u.id=t.user_id WHERE t.job_id=$1 ${tech ? "AND t.user_id=$2" : ""} ORDER BY t.start_at`, tech ? [j.id, req.me.id] : [j.id]),
      expenses: await db.query(`SELECT e.id, e.amount, e.category, e.note, e.spent_on, u.name FROM expenses e LEFT JOIN users u ON u.id=e.user_id WHERE e.job_id=$1 ${tech ? "AND e.user_id=$2" : ""} ORDER BY e.spent_on, e.created_at`, tech ? [j.id, req.me.id] : [j.id]),
      tasks: await db.query("SELECT t.id, t.title, t.due_on, t.done_at, u.name AS assignee_name FROM tasks t LEFT JOIN users u ON u.id=t.assignee_id WHERE t.job_id=$1 ORDER BY t.done_at NULLS FIRST, t.due_on", [j.id]),
      messages: tech ? [] : await db.query("SELECT * FROM messages WHERE job_id=$1 ORDER BY created_at DESC", [j.id]),
    });
  });

  api.put("/jobs/:id", office, async (req, res) => {
    const b = parse(jobBody, req.body);
    checkWindow(b.start_at, b.end_at);
    await db.tx(async (q) => {
      const old = await getJob(q, req, true);
      if (["en_route", "in_progress", "completed"].includes(old.status) && !b.start_at) throw bad("A job that has started needs a time.");
      const t = priced(b.items as any, b.discount, old.tax_bps);
      const status = ["unscheduled", "scheduled"].includes(old.status) ? (b.start_at ? "scheduled" : "unscheduled") : old.status;
      const moved = (old.start_at?.getTime() ?? 0) !== (b.start_at ? Date.parse(b.start_at) : 0);
      await q.query(`UPDATE jobs SET customer_id=$2,address_id=$3,title=$4,description=$5,start_at=$6,end_at=$7,items=$8::jsonb,subtotal=$9,discount=$10,tax=$11,total=$12,status=$13,
        reminder_sent_at=CASE WHEN $14 THEN NULL ELSE reminder_sent_at END, checklist=$15::jsonb, tags=$16::jsonb, arrival_minutes=$17 WHERE id=$1`,
        [old.id, b.customer_id, b.address_id ?? null, b.title, b.description, b.start_at ?? null, b.end_at ?? null, JSON.stringify(b.items), t.subtotal, t.discount, t.tax, t.total, status, moved, JSON.stringify(b.checklist), JSON.stringify(b.tags), b.arrival_minutes]);
      await setTechs(q, req.me.company_id, old.id, b.tech_ids, req.me.id);
      await logEvent(q, req.me.company_id, old.id, req.me.id, "system", moved ? "Schedule changed" : "Job details edited");
    });
    const message = b.notify && b.start_at ? await jobNotice(db, String(req.params.id), "scheduled") : null;
    res.json({ ok: true, message });
  });

  /** Dispatch board moves: time and crew only. */
  api.post("/jobs/:id/schedule", office, async (req, res) => {
    const b = parse(z.object({ start_at: z.iso.datetime().nullable(), end_at: z.iso.datetime().nullable(), tech_ids: z.array(id).max(20) }), req.body);
    checkWindow(b.start_at, b.end_at);
    await db.tx(async (q) => {
      const j = await getJob(q, req, true);
      if (!["unscheduled", "scheduled"].includes(j.status)) throw new HttpError(409, "Only jobs that haven't started can be moved on the board.");
      await q.query("UPDATE jobs SET start_at=$2, end_at=$3, status=$4, reminder_sent_at=NULL WHERE id=$1", [j.id, b.start_at, b.end_at, b.start_at ? "scheduled" : "unscheduled"]);
      await setTechs(q, req.me.company_id, j.id, b.tech_ids, req.me.id);
      await logEvent(q, req.me.company_id, j.id, req.me.id, "system", b.start_at ? "Rescheduled on the board" : "Taken off the schedule");
    });
    res.json({ ok: true });
  });

  api.post("/jobs/:id/status", async (req, res) => {
    const b = parse(z.object({ status: z.enum(["unscheduled", "scheduled", "en_route", "in_progress", "completed", "canceled"]), notify: z.boolean().default(false), skip_required: z.boolean().default(false) }), req.body);
    await db.tx(async (q) => {
      const j = await getJob(q, req, true);
      if (!JOB_TRANSITIONS[j.status as JobStatus].includes(b.status)) throw new HttpError(409, `A job can't go from ${j.status.replace("_", " ")} to ${b.status.replace("_", " ")}.`);
      if (req.me.role === "tech" && (b.status === "canceled" || j.status === "canceled")) throw new HttpError(403, "Ask the office to cancel or reopen a job.");
      if (b.status === "scheduled" && !j.start_at) throw bad("Give the job a time first.");
      const missing = b.status === "completed" ? j.checklist.filter((c: Row) => c.required && !c.done).map((c: Row) => c.text) : [];
      if (missing.length && !(b.skip_required && req.me.role !== "tech")) throw new HttpError(409, `Finish the required steps first: ${missing.join("; ")}.`);
      await q.query(`UPDATE jobs SET status=$2::text,
        start_at=CASE WHEN $2::text='unscheduled' THEN NULL ELSE start_at END, end_at=CASE WHEN $2::text='unscheduled' THEN NULL ELSE end_at END,
        started_at=CASE WHEN $2::text='in_progress' THEN COALESCE(started_at, now()) ELSE started_at END,
        completed_at=CASE WHEN $2::text='completed' THEN now() ELSE NULL END WHERE id=$1`, [j.id, b.status]);
      await logEvent(q, req.me.company_id, j.id, req.me.id, "status", b.status);
      if (missing.length) await logEvent(q, req.me.company_id, j.id, req.me.id, "system", `Finished without required steps: ${missing.join("; ")}`);
      await track(q, req.me.company_id, req.me.id, `${j.title}: ${({ en_route: "on the way", in_progress: "started", completed: "finished", canceled: "canceled", scheduled: "back on the schedule", unscheduled: "reopened" })[b.status]}`, `/jobs/${j.id}`);
    });
    const kind = b.status === "en_route" || b.status === "completed" || b.status === "canceled" ? b.status : null;
    const message = b.notify && kind ? await jobNotice(db, String(req.params.id), kind) : null;
    res.json({ ok: true, message });
  });

  api.post("/jobs/:id/checklist", async (req, res) => {
    const b = parse(z.object({ index: z.number().int().min(0), text: s(300), done: z.boolean() }), req.body);
    await db.tx(async (q) => {
      const j = await getJob(q, req, true);
      if (j.checklist[b.index]?.text !== b.text) throw new HttpError(409, "The checklist was changed. Reload the job.");
      j.checklist[b.index].done = b.done;
      await q.query("UPDATE jobs SET checklist=$2::jsonb WHERE id=$1", [j.id, JSON.stringify(j.checklist)]);
    });
    res.json({ ok: true });
  });

  api.post("/jobs/:id/notes", async (req, res) => {
    const b = parse(z.object({ body: reqd(4000) }), req.body);
    const j = await getJob(db, req);
    await logEvent(db, req.me.company_id, j.id, req.me.id, "note", b.body);
    res.status(201).json({ ok: true });
  });

  /** Bills a job. With `percent`, bills that share now; the final invoice later takes off what was already billed. */
  api.post("/jobs/:id/invoice", office, async (req, res) => {
    const b = parse(z.object({ percent: z.number().int().min(1).max(99).nullish() }), req.body);
    const c = await company(req);
    const inv = await db.tx(async (q) => {
      const j = await getJob(q, req, true);
      const live = await q.query("SELECT id, number, part, subtotal-discount AS net, tax FROM invoices WHERE job_id=$1 AND status<>'void' ORDER BY number", [j.id]);
      const final = live.find((x) => !x.part);
      if (final) { if (b.percent) throw new HttpError(409, "This job already has its final invoice."); return final; }
      if (j.status === "canceled") throw bad("This job is canceled.");
      if (!j.items.length) throw bad("Add at least one line to the job before invoicing.");
      const net = j.subtotal - j.discount, billed = live.reduce((n, x) => n + x.net, 0), billedTax = live.reduce((n, x) => n + x.tax, 0);
      const row = b.percent
        ? (() => { const share = Math.round((net * b.percent!) / 100), tax = Math.round((j.tax * b.percent!) / 100);
          return { title: `${j.title} (${b.percent}% now)`, items: [{ name: `${b.percent}% of ${j.title}`, description: "Billed now. The rest comes on a later invoice.", qty: 1, price: share, cost: 0, taxable: true }], subtotal: share, discount: 0, tax, total: share + tax }; })()
        : { title: j.title, items: [...j.items, ...live.map((x) => ({ name: `Already billed on invoice #${x.number}`, description: "", qty: 1, price: -x.net, cost: 0, taxable: true }))], subtotal: j.subtotal - billed, discount: j.discount, tax: j.tax - billedTax, total: net + j.tax - billed - billedTax };
      if (row.total <= 0 || (b.percent && billed + row.subtotal > net)) throw bad(b.percent ? "That would bill more than the job total." : "This job is already fully billed.");
      const [i] = await q.query(`INSERT INTO invoices (company_id,number,customer_id,job_id,title,items,tax_bps,subtotal,discount,tax,total,due_on,token,part)
        VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id, number`,
        [c.id, await nextNumber(q, c.id, "invoice"), j.customer_id, j.id, row.title, JSON.stringify(row.items), j.tax_bps, row.subtotal, row.discount, row.tax, row.total,
          addDays(dayIn(new Date(), c.timezone), c.terms_days), token(), !!b.percent]);
      await logEvent(q, c.id, j.id, req.me.id, "system", b.percent ? `Invoiced ${b.percent}% (#${i.number})` : "Invoice created");
      await track(q, c.id, req.me.id, `Invoice #${i.number} created: ${money(row.total)}`, `/invoices/${i.id}`);
      return i;
    });
    res.status(201).json({ id: inv.id });
  });

  // ---------- Estimates ----------
  api.get("/estimates", office, async (req, res) => {
    res.json(await db.query(`SELECT e.*, c.name AS customer_name FROM estimates e JOIN customers c ON c.id=e.customer_id WHERE e.company_id=$1 ORDER BY e.number DESC LIMIT 500`, [req.me.company_id]));
  });
  const checkPhotos = async (q: Q, cid: string, b: z.infer<typeof estimateBody>) => {
    const ids = [...new Set(b.options.flatMap((o) => (o.photo_id ? [o.photo_id] : [])))];
    if (ids.length && (await q.query("SELECT 1 FROM photos WHERE company_id=$1 AND id=ANY($2::uuid[])", [cid, ids])).length !== ids.length) throw bad("One of those photos doesn't exist.");
  };
  const pricedOptions = (b: z.infer<typeof estimateBody>, taxBps: number) => b.options.map((o) => ({ ...o, ...priced(o.items as any, o.discount, taxBps) }));
  api.post("/estimates", office, async (req, res) => {
    const b = parse(estimateBody, req.body);
    const c = await company(req);
    await checkPhotos(db, c.id, b);
    const opts = pricedOptions(b, c.tax_bps), t = opts[0];
    const e = await db.tx(async (q) => (await q.query(`INSERT INTO estimates (company_id,number,customer_id,address_id,title,message,items,tax_bps,subtotal,discount,tax,total,expires_on,token,options)
      VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,$15::jsonb) RETURNING id`,
      [c.id, await nextNumber(q, c.id, "estimate"), b.customer_id, b.address_id ?? null, b.title, b.message, JSON.stringify(t.items), c.tax_bps, t.subtotal, t.discount, t.tax, t.total, b.expires_on ?? null, token(), JSON.stringify(opts)]))[0]);
    await track(db, c.id, req.me.id, `Estimate created: ${b.title}`, `/estimates/${e.id}`);
    res.status(201).json(e);
  });
  const getEstimate = (q: Q, r: Request, lock = "") => one(q, "Estimate",
    `SELECT e.*, c.name AS customer_name, c.email AS customer_email, c.phone AS customer_phone FROM estimates e JOIN customers c ON c.id=e.customer_id WHERE e.id=$1 AND e.company_id=$2 ${lock}`, [r.params.id, r.me.company_id]);
  api.get("/estimates/:id", office, async (req, res) => { const e = await getEstimate(db, req); res.json({ ...e, url: `${appUrl()}/e/${e.token}` }); });
  api.put("/estimates/:id", office, async (req, res) => {
    const b = parse(estimateBody, req.body);
    await db.tx(async (q) => {
      const e = await getEstimate(q, req, "FOR UPDATE OF e");
      if (e.status === "approved") throw new HttpError(409, "An approved estimate can't be changed. Create a new one.");
      await checkPhotos(q, req.me.company_id, b);
      const opts = pricedOptions(b, e.tax_bps), t = opts[0];
      await q.query(`UPDATE estimates SET customer_id=$2,address_id=$3,title=$4,message=$5,items=$6::jsonb,subtotal=$7,discount=$8,tax=$9,total=$10,expires_on=$11,
        status=CASE WHEN status='declined' THEN 'draft' ELSE status END, decided_at=NULL, options=$12::jsonb WHERE id=$1`,
        [e.id, b.customer_id, b.address_id ?? null, b.title, b.message, JSON.stringify(t.items), t.subtotal, t.discount, t.tax, t.total, b.expires_on ?? null, JSON.stringify(opts)]);
    });
    res.json({ ok: true });
  });
  api.post("/estimates/:id/send", office, async (req, res) => {
    const { quiet } = parse(z.object({ quiet: z.boolean().default(false) }), req.body); // quiet opens it for signing in person
    const e = await one(db, "Open estimate", "UPDATE estimates SET status='sent' WHERE id=$1 AND company_id=$2 AND status IN ('draft','sent') RETURNING *", [req.params.id, req.me.company_id]);
    if (!quiet) await track(db, e.company_id, req.me.id, `Estimate #${e.number} sent`, `/estimates/${e.id}`);
    res.json({ message: quiet ? null : await docNotice(db, "estimate", e), url: `/e/${e.token}` });
  });
  /** For answers given by phone or in person. The record says who entered it, never that the customer signed. */
  api.post("/estimates/:id/decide", office, async (req, res) => {
    const b = parse(z.object({ decision: z.enum(["approved", "declined"]), option: z.number().int().min(0).default(0) }), req.body);
    await db.tx(async (q) => {
      const e = await getEstimate(q, req, "FOR UPDATE OF e");
      if (!["draft", "sent"].includes(e.status)) throw new HttpError(409, `This estimate was already ${e.status}.`);
      const o = e.options[b.option]; if (!o) throw bad("Choose one of the options.");
      if (b.decision === "declined") await q.query("UPDATE estimates SET status='declined', decided_at=now() WHERE id=$1", [e.id]);
      else await q.query(`UPDATE estimates SET status='approved', signed_name=$2, decided_at=now(), chosen=$3, items=$4::jsonb, subtotal=$5, discount=$6, tax=$7, total=$8 WHERE id=$1`,
        [e.id, `${e.customer_name} (recorded by ${req.me.name}, not signed)`, b.option, JSON.stringify(o.items), o.subtotal, o.discount, o.tax, o.total]);
      await track(q, req.me.company_id, req.me.id, `Estimate #${e.number} marked ${b.decision}`, `/estimates/${e.id}`);
    });
    res.json({ ok: true });
  });
  api.post("/estimates/:id/job", office, async (req, res) => {
    const j = await db.tx(async (q) => {
      const e = await getEstimate(q, req, "FOR UPDATE OF e");
      if (e.job_id) return { id: e.job_id };
      if (e.status !== "approved") throw new HttpError(409, "The customer hasn't approved this estimate yet.");
      const j = await createJob(q, req.me.company_id, req.me.id, e.tax_bps, { customer_id: e.customer_id, address_id: e.address_id, title: e.title, description: e.message, items: e.items, discount: e.discount, tech_ids: [] },
        { note: `Created from estimate #${e.number}, approved by ${e.signed_name}` });
      await q.query("UPDATE estimates SET job_id=$2 WHERE id=$1", [e.id, j.id]);
      return j;
    });
    res.status(201).json({ id: j.id });
  });

  // ---------- Invoices and payments ----------
  api.get("/invoices", office, async (req, res) => {
    res.json(await db.query(`SELECT i.*, c.name AS customer_name FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.company_id=$1 ORDER BY i.number DESC LIMIT 500`, [req.me.company_id]));
  });
  const getInvoice = (q: Q, r: Request, lock = "") => one(q, "Invoice",
    `SELECT i.*, c.name AS customer_name, c.email AS customer_email FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.id=$1 AND i.company_id=$2 ${lock}`, [r.params.id, r.me.company_id]);
  api.get("/invoices/:id", office, async (req, res) => {
    const i = await getInvoice(db, req);
    res.json({ ...i, url: `${appUrl()}/i/${i.token}`, payments: await db.query("SELECT id, amount, method, reference, received_at FROM payments WHERE invoice_id=$1 ORDER BY received_at", [i.id]) });
  });
  api.post("/invoices/:id/send", office, async (req, res) => {
    const i = await one(db, "Open invoice", "UPDATE invoices SET status='sent' WHERE id=$1 AND company_id=$2 AND status<>'void' RETURNING *", [req.params.id, req.me.company_id]);
    await track(db, i.company_id, req.me.id, `Invoice #${i.number} sent`, `/invoices/${i.id}`);
    res.json({ message: await docNotice(db, "invoice", i) });
  });
  api.post("/invoices/:id/payments", office, async (req, res) => {
    const b = parse(z.object({ amount: cents.min(1), method: z.enum(["cash", "check", "card", "transfer"]), reference: s().default(""), receipt: z.boolean().default(false) }), req.body);
    const inv = await db.tx(async (q) => {
      const i = await getInvoice(q, req, "FOR UPDATE OF i");
      if (i.status === "void") throw bad("This invoice is void.");
      if (b.amount > i.total - i.paid) throw bad(`That's more than the ${money(i.total - i.paid)} still owed.`);
      await q.query("INSERT INTO payments (company_id,invoice_id,amount,method,reference) VALUES ($1,$2,$3,$4,$5)", [i.company_id, i.id, b.amount, b.method, b.reference]);
      await track(q, i.company_id, req.me.id, `Payment of ${money(b.amount)} recorded on invoice #${i.number}`, `/invoices/${i.id}`);
      return (await q.query("UPDATE invoices SET paid=paid+$2, status='sent' WHERE id=$1 RETURNING *", [i.id, b.amount]))[0];
    });
    const message = b.receipt ? await docNotice(db, "receipt", inv, b.amount) : null;
    await reviewAfterPayment(db, inv.id);
    res.status(201).json({ ok: true, message });
  });
  api.post("/invoices/:id/void", owner, async (req, res) => {
    await db.tx(async (q) => {
      const i = await getInvoice(q, req, "FOR UPDATE OF i");
      if (i.paid > 0) throw new HttpError(409, "This invoice has payments recorded, so it can't be voided.");
      await q.query("UPDATE invoices SET status='void' WHERE id=$1", [i.id]);
    });
    res.json({ ok: true });
  });

  // ---------- Service plans ----------
  api.get("/plans", office, async (req, res) => {
    res.json(await db.query(`SELECT p.*, c.name AS customer_name FROM plans p JOIN customers c ON c.id=p.customer_id WHERE p.company_id=$1 ORDER BY p.active DESC, p.next_due`, [req.me.company_id]));
  });
  const planVals = (b: z.infer<typeof planBody>) => [b.customer_id, b.address_id ?? null, b.name, b.interval_months, JSON.stringify(b.items), b.next_due, b.active, b.interval_unit];
  api.post("/plans", office, async (req, res) => {
    const b = parse(planBody, req.body);
    res.status(201).json((await db.query(`INSERT INTO plans (company_id,customer_id,address_id,name,interval_months,items,next_due,active,interval_unit) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9) RETURNING *`, [req.me.company_id, ...planVals(b)]))[0]);
  });
  api.put("/plans/:id", office, async (req, res) => {
    const b = parse(planBody, req.body);
    res.json(await one(db, "Plan", `UPDATE plans SET customer_id=$3,address_id=$4,name=$5,interval_months=$6,items=$7::jsonb,next_due=$8,active=$9,interval_unit=$10 WHERE id=$1 AND company_id=$2 RETURNING *`, [req.params.id, req.me.company_id, ...planVals(b)]));
  });
  /** Turns the due visit into a job. `next_due` must match, so a double click makes one job. */
  api.post("/plans/:id/visit", office, async (req, res) => {
    const b = parse(z.object({ next_due: day }), req.body);
    const c = await company(req);
    const j = await db.tx(async (q) => {
      const p = await one(q, "Plan", "SELECT * FROM plans WHERE id=$1 AND company_id=$2 FOR UPDATE", [req.params.id, c.id]);
      if (!p.active) throw bad("This plan is paused.");
      if (p.next_due !== b.next_due) throw new HttpError(409, "That visit was already created.");
      await q.query("UPDATE plans SET next_due=$2 WHERE id=$1", [p.id, p.interval_unit === "week" ? addDays(p.next_due, 7 * p.interval_months) : addMonths(p.next_due, p.interval_months)]);
      return createJob(q, c.id, req.me.id, c.tax_bps, { customer_id: p.customer_id, address_id: p.address_id, title: p.name, description: `Plan visit due ${p.next_due}`, items: p.items, discount: 0, tech_ids: [] },
        { plan_id: p.id, note: "Created from service plan" });
    });
    res.status(201).json({ id: j.id });
  });

  // ---------- Booking requests ----------
  api.get("/bookings", office, async (req, res) => {
    res.json(await db.query("SELECT b.*, COALESCE((SELECT json_agg(p.id) FROM photos p WHERE p.booking_id=b.id),'[]') AS photos FROM bookings b WHERE company_id=$1 ORDER BY status='new' DESC, created_at DESC LIMIT 200", [req.me.company_id]));
  });
  api.post("/bookings/:id/dismiss", office, async (req, res) => {
    await one(db, "New request", "UPDATE bookings SET status='dismissed' WHERE id=$1 AND company_id=$2 AND status='new' RETURNING id", [req.params.id, req.me.company_id]);
    res.json({ ok: true });
  });
  api.post("/bookings/:id/convert", office, async (req, res) => {
    const c = await company(req);
    const j = await db.tx(async (q) => {
      const b = await one(q, "New request", "SELECT * FROM bookings WHERE id=$1 AND company_id=$2 AND status='new' FOR UPDATE", [req.params.id, c.id]);
      let [cu] = await q.query("SELECT * FROM customers WHERE company_id=$1 AND lower(email)=lower($2) AND NOT archived ORDER BY created_at LIMIT 1", [c.id, b.email]);
      cu ??= await insertCustomer(q, c.id, { name: b.name, business: "", email: b.email, phone: b.phone, sms_ok: b.sms_ok, notes: "", source: "Online booking" });
      let [ad] = await q.query("SELECT * FROM addresses WHERE customer_id=$1 AND lower(street)=lower($2) AND zip=$3", [cu.id, b.street, b.zip]);
      ad ??= await insertAddress(q, c.id, cu.id, { street: b.street, city: b.city, state: b.state, zip: b.zip, access_notes: "" });
      const [svc] = b.catalog_id ? await q.query("SELECT * FROM catalog WHERE id=$1", [b.catalog_id]) : [];
      const [from, to] = b.time_window === "afternoon" ? [13, 15] : [c.open_hour, c.open_hour + 2];
      const hh = (h: number) => `${String(Math.min(h, 23)).padStart(2, "0")}:00`;
      const j = await createJob(q, c.id, req.me.id, c.tax_bps, {
        customer_id: cu.id, address_id: ad.id, title: b.service, description: b.notes, tech_ids: [], discount: 0, arrival_minutes: c.arrival_minutes,
        start_at: zoned(b.preferred_on, hh(from), c.timezone).toISOString(), end_at: zoned(b.preferred_on, hh(to), c.timezone).toISOString(),
        items: svc ? [{ name: svc.name, description: svc.description, qty: 1, price: svc.price, cost: svc.cost, taxable: svc.taxable }] : [],
      }, { note: "Created from an online booking request" });
      await q.query("UPDATE bookings SET status='converted', job_id=$2 WHERE id=$1", [b.id, j.id]);
      await q.query("UPDATE photos SET job_id=$2 WHERE booking_id=$1", [b.id, j.id]);
      return j;
    });
    res.status(201).json({ id: j.id });
  });

  api.get("/setup", owner, async (req, res) => {
    res.json(await one(db, "Company", `SELECT (phone<>'' AND address<>'') AS company, EXISTS (SELECT 1 FROM catalog WHERE company_id=c.id) AS prices,
      (SELECT count(*)>1 FROM users WHERE company_id=c.id) AS team, EXISTS (SELECT 1 FROM customers WHERE company_id=c.id) AS customers,
      EXISTS (SELECT 1 FROM jobs WHERE company_id=c.id) AS job, EXISTS (SELECT 1 FROM payments WHERE company_id=c.id) AS paid FROM companies c WHERE id=$1`, [req.me.company_id]));
  });

  // ---------- Reports ----------
  api.get("/reports", office, async (req, res) => {
    const c = await company(req);
    const today = dayIn(new Date(), c.timezone);
    const month = `${today.slice(0, 8)}01`;
    const start = addMonths(month, -11);
    const f = parse(z.object({ from: day.default(month), to: day.default(today) }), req.query);
    const inRange = (col: string) => `(${col} AT TIME ZONE $2)::date BETWEEN $3::date AND $4::date`;
    const p = [c.id, c.timezone, f.from, f.to];
    const got = await db.query(`SELECT to_char(received_at AT TIME ZONE $2,'YYYY-MM') AS month, sum(amount)::float8 AS amount FROM payments
      WHERE company_id=$1 AND (received_at AT TIME ZONE $2)::date >= $3::date GROUP BY 1`, [c.id, c.timezone, start]);
    const byMonth = new Map(got.map((r) => [r.month, r.amount]));
    const [open] = await db.query(`SELECT COALESCE(sum(total-paid),0)::float8 AS owed, COALESCE(sum(total-paid) FILTER (WHERE due_on < $2::date),0)::float8 AS overdue,
      count(*) FILTER (WHERE due_on < $2::date)::int AS overdue_count FROM invoices WHERE company_id=$1 AND status='sent' AND total>paid`, [c.id, today]);
    const [est] = await db.query(`SELECT count(*) FILTER (WHERE status='approved')::int AS approved, count(*) FILTER (WHERE status='declined')::int AS declined,
      count(*) FILTER (WHERE status='sent')::int AS waiting, COALESCE(sum(total) FILTER (WHERE status='sent'),0)::float8 AS waiting_value FROM estimates WHERE company_id=$1 AND ${inRange("created_at")}`, p);
    const [pay] = await db.query(`SELECT COALESCE(sum(amount),0)::float8 AS collected FROM payments WHERE company_id=$1 AND ${inRange("received_at")}`, p);
    const [jobs] = await db.query(`SELECT count(*)::int AS completed, COALESCE(sum(subtotal-discount),0)::float8 AS revenue,
      COALESCE(sum((SELECT sum((i->>'qty')::numeric*(i->>'cost')::numeric) FROM jsonb_array_elements(items) i)),0)::float8
      + COALESCE(sum((SELECT sum(amount) FROM expenses e WHERE e.job_id=jobs.id)),0)::float8 AS cost
      FROM jobs WHERE company_id=$1 AND status='completed' AND ${inRange("completed_at")}`, p);
    // Shared jobs are split evenly so the team column adds up to the total.
    const team = await db.query(`SELECT u.id, u.name, u.color, count(*)::int AS jobs, sum((j.subtotal-j.discount)::float8/n.n) AS revenue,
      sum(GREATEST(0,extract(epoch FROM j.completed_at-j.started_at)))::float8/3600 AS hours
      FROM jobs j JOIN job_techs t ON t.job_id=j.id JOIN users u ON u.id=t.user_id JOIN LATERAL (SELECT count(*) n FROM job_techs x WHERE x.job_id=j.id) n ON true
      WHERE j.company_id=$1 AND j.status='completed' AND ${inRange("j.completed_at")} GROUP BY u.id ORDER BY revenue DESC`, p);
    const [todo] = await db.query(`SELECT count(*) FILTER (WHERE status='unscheduled')::int AS unscheduled,
      count(*) FILTER (WHERE status='completed' AND total>0 AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.job_id=jobs.id AND i.status<>'void'))::int AS uninvoiced,
      (SELECT count(*)::int FROM estimates e WHERE e.company_id=$1 AND e.status='approved' AND e.job_id IS NULL) AS approved_estimates,
      (SELECT count(*)::int FROM plans p WHERE p.company_id=$1 AND p.active AND p.next_due <= $2::date) AS plans_due,
      (SELECT count(*)::int FROM bookings b WHERE b.company_id=$1 AND b.status='new') AS bookings FROM jobs WHERE company_id=$1`, [c.id, addDays(today, 14)]);
    res.json({
      from: f.from, to: f.to, collected: pay.collected, open, estimates: est, jobs, team, todo,
      months: Array.from({ length: 12 }, (_, i) => { const m = addMonths(start, i).slice(0, 7); return { month: m, amount: byMonth.get(m) ?? 0 }; }),
    });
  });

  staffRoutes(api, db, { office, owner, company, getJob, insertCustomer });

  api.use((_req, _res, next) => next(new HttpError(404, "Not found")));

  // ---------- Built client ----------
  const dist = fileURLToPath(new URL("../dist", import.meta.url));
  if (existsSync(dist)) {
    app.use("/assets", express.static(`${dist}/assets`, { immutable: true, maxAge: "1y" }));
    app.use(express.static(dist));
    app.get("/{*path}", (_req, res) => res.set("Cache-Control", "no-cache").sendFile("index.html", { root: dist }));
  }

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err instanceof HttpError) return void res.status(err.status).json({ error: err.message });
    if (err?.type === "entity.parse.failed" || err?.type === "entity.too.large") return void res.status(err.status).json({ error: "That request couldn't be read." });
    // 23503: a composite foreign key rejected a missing record or one from another company.
    if (err?.code === "23503") return void res.status(400).json({ error: "That refers to a record that doesn't exist." });
    if (err?.code === "23505") return void res.status(409).json({ error: "That already exists." });
    console.error(err);
    res.status(500).json({ error: "Something went wrong on our side. Try again." });
  };
  app.use(onError);
  return app;
}
