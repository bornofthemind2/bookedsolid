// Leads, tasks, events, time tracking, photos, checklists, expenses, activity, search, insights and the customer portal.
import type { Express, Request, RequestHandler, Router } from "express";
import { z } from "zod";
import type { Db, Q, Row } from "./db.ts";
import { appUrl, bad, cents, day, emailOpt, HttpError, id, one, parse, rateLimit, req as reqd, s, token, track } from "./lib.ts";
import { autoReply, jobNotice, testEmail } from "./messaging.ts";
import { addDays, dayIn, goalPace, openSlots, rangeDays, RANGES, TEMPLATE_KEYS, zoned, type Busy } from "../shared/core.ts";

export const tagList = z.array(reqd(40)).max(12).transform((t) => [...new Map(t.map((x) => [x.toLowerCase(), x])).values()]);
/** Which activity rows count as a notification: $2 is the user, $3 whether they work in the office. */
export const ALERT_FOR_ME = "(a.for_user=$2 OR (a.alert AND $3))";

// ---------- Photos ----------
const PHOTO_MAX = 700_000, COMPANY_MAX = 150_000_000;
/** Decodes an upload and works out its type from its first bytes, never from what the sender says. */
function readPhoto(b64: string) {
  const buf = Buffer.from(b64, "base64");
  const mime = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff ? "image/jpeg"
    : buf.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" ? "image/png"
    : buf.subarray(0, 4).toString() === "RIFF" && buf.subarray(8, 12).toString() === "WEBP" ? "image/webp" : null;
  if (!mime) throw bad("That file isn't a photo we can use. Try a JPG or PNG.");
  if (buf.length > PHOTO_MAX) throw bad("That photo is too large.");
  return { mime, data: buf.toString("base64") };
}
const photoData = z.string().min(20).max(1_000_000).regex(/^[A-Za-z0-9+/]+=*$/, "isn't a photo");
async function savePhoto(q: Q, cid: string, b64: string, o: { job_id?: string; booking_id?: string; label?: string; user_id?: string } = {}) {
  const p = readPhoto(b64);
  const [use] = await q.query("SELECT COALESCE(sum(length(data)),0)::float8 AS n FROM photos WHERE company_id=$1", [cid]);
  if (use.n + p.data.length > COMPANY_MAX) throw bad("Your photo storage is full. Delete some older photos first.");
  return (await q.query("INSERT INTO photos (company_id,job_id,booking_id,label,mime,data,user_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
    [cid, o.job_id ?? null, o.booking_id ?? null, o.label ?? "other", p.mime, p.data, o.user_id ?? null]))[0];
}

// ---------- Availability ----------
async function busyTimes(q: Q, cid: string, from: Date, to: Date): Promise<Busy[]> {
  const rows = await q.query(`SELECT t.user_id AS id, j.start_at, j.end_at FROM jobs j JOIN job_techs t ON t.job_id=j.id WHERE j.company_id=$1 AND j.status IN ('scheduled','en_route','in_progress') AND j.end_at>$2 AND j.start_at<$3
    UNION ALL SELECT p.user_id, e.start_at, e.end_at FROM events e JOIN event_people p ON p.event_id=e.id WHERE e.company_id=$1 AND e.end_at>$2 AND e.start_at<$3`, [cid, from, to]);
  return rows.map((r) => ({ id: r.id, from: +new Date(r.start_at), to: +new Date(r.end_at) }));
}
/** Every technician on their own, least busy first. A one-person company books its owner. */
async function soloCrews(q: Q, cid: string, busy: Busy[]) {
  let people = await q.query("SELECT id FROM users WHERE company_id=$1 AND active AND role='tech' ORDER BY name", [cid]);
  if (!people.length) people = await q.query("SELECT id FROM users WHERE company_id=$1 AND active AND role='owner' ORDER BY created_at LIMIT 1", [cid]);
  const load = (u: string) => busy.reduce((n, b) => n + (b.id === u ? b.to - b.from : 0), 0);
  return people.map((p) => p.id as string).sort((a, b) => load(a) - load(b)).map((u) => [u]);
}

// ---------- Public ----------
type PublicHelpers = {
  publicLimit: RequestHandler; bookLimit: RequestHandler;
  createJob: (q: Q, cid: string, userId: string | null, taxBps: number, b: any, extra?: any) => Promise<Row>;
  insertCustomer: (q: Q, cid: string, b: any) => Promise<Row>; insertAddress: (q: Q, cid: string, customerId: string, a: any) => Promise<Row>;
};
export function publicRoutes(app: Express, db: Db, h: PublicHelpers) {
  const bookCompany = (q: Q, slug: unknown, lock = "") => one(q, "Booking page", `SELECT * FROM companies WHERE slug=$1 AND booking_enabled ${lock}`, [slug]);
  const daySlots = async (q: Q, c: Row, d: string, minutes: number) => {
    const today = dayIn(new Date(), c.timezone);
    if (d < today || d > addDays(today, 90)) return [];
    const busy = await busyTimes(q, c.id, zoned(d, "00:00", c.timezone), zoned(addDays(d, 1), "00:00", c.timezone));
    return openSlots({ first: d, last: d, minutes, tz: c.timezone, open: c.open_hour, close: c.close_hour, workDays: c.work_days, crews: await soloCrews(q, c.id, busy), busy, after: Date.now() + 2 * 3_600_000, perDay: 48, max: 48, advance: 30 * 60_000 });
  };

  app.get("/api/public/book/:slug", h.publicLimit, async (req, res) => {
    const c = await bookCompany(db, req.params.slug);
    res.json({
      company: { name: c.name, phone: c.phone, trade: c.trade, timezone: c.timezone }, mode: c.booking_mode, work_days: c.work_days, arrival_minutes: c.arrival_minutes,
      services: await db.query("SELECT id, name, description, price, duration_minutes FROM catalog WHERE company_id=$1 AND bookable AND active ORDER BY name", [c.id]),
    });
  });
  app.get("/api/public/book/:slug/slots", h.publicLimit, async (req, res) => {
    const f = parse(z.object({ day, catalog_id: id }), req.query);
    const c = await bookCompany(db, req.params.slug);
    const svc = await one(db, "Service", "SELECT duration_minutes FROM catalog WHERE id=$1 AND company_id=$2 AND bookable AND active", [f.catalog_id, c.id]);
    res.json(c.booking_mode === "instant" ? (await daySlots(db, c, f.day, svc.duration_minutes)).map((x) => new Date(x.start).toISOString()) : []);
  });
  app.post("/api/public/book/:slug", h.bookLimit, async (req, res) => {
    const b = parse(z.object({
      name: reqd(), email: z.email().max(200), phone: reqd(40), sms_ok: z.boolean().default(false),
      street: reqd(), city: reqd(), state: reqd(40), zip: reqd(20),
      catalog_id: id.nullish(), preferred_on: day, time_window: z.enum(["morning", "afternoon", "any"]).default("any"), notes: s(2000).default(""),
      start_at: z.iso.datetime().nullish(), photos: z.array(photoData).max(3).default([]),
    }), req.body);
    const out = await db.tx(async (q) => {
      const c = await bookCompany(q, req.params.slug, "FOR UPDATE"); // one booking at a time, so two people can't take the same opening
      if (b.preferred_on < dayIn(new Date(), c.timezone)) throw bad("Choose a date that hasn't passed.");
      const svc = b.catalog_id ? await one(q, "Service", "SELECT * FROM catalog WHERE id=$1 AND company_id=$2 AND bookable AND active", [b.catalog_id, c.id]) : null;
      const [k] = await q.query(`INSERT INTO bookings (company_id,name,email,phone,sms_ok,street,city,state,zip,catalog_id,service,preferred_on,time_window,notes)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
        [c.id, b.name, b.email, b.phone, b.sms_ok, b.street, b.city, b.state, b.zip, svc?.id ?? null, svc?.name ?? "Something else", b.preferred_on, b.time_window, b.notes]);
      let job: Row | null = null;
      if (b.start_at && svc && c.booking_mode === "instant") {
        const start = Date.parse(b.start_at), slot = (await daySlots(q, c, dayIn(b.start_at, c.timezone), svc.duration_minutes)).find((x) => x.start === start);
        if (!slot) throw new HttpError(409, "Someone just took that time. Choose another.");
        // A new customer record every time: matching on a typed email would let a stranger attach work to someone else's account.
        const cu = await h.insertCustomer(q, c.id, { name: b.name, business: "", email: b.email, phone: b.phone, sms_ok: b.sms_ok, notes: "", source: "Online booking" });
        const ad = await h.insertAddress(q, c.id, cu.id, { street: b.street, city: b.city, state: b.state, zip: b.zip, access_notes: "" });
        job = await h.createJob(q, c.id, null, c.tax_bps, {
          customer_id: cu.id, address_id: ad.id, title: svc.name, description: b.notes, tech_ids: slot.crew, discount: 0, arrival_minutes: c.arrival_minutes,
          start_at: new Date(slot.start).toISOString(), end_at: new Date(slot.end).toISOString(),
          items: [{ name: svc.name, description: svc.description, qty: 1, price: svc.price, cost: svc.cost, taxable: svc.taxable }],
        }, { note: "Booked online by the customer" });
        await q.query("UPDATE bookings SET status='converted', job_id=$2 WHERE id=$1", [k.id, job.id]);
      }
      for (const p of b.photos) await savePhoto(q, c.id, p, { booking_id: k.id, job_id: job?.id });
      await track(q, c.id, null, job ? `${b.name} booked ${svc!.name} online` : `${b.name} asked for a visit: ${svc?.name ?? "something else"}`, job ? `/jobs/${job.id}` : "/bookings", { alert: true });
      return { id: k.id, company_id: c.id, job };
    });
    res.status(201).json({ ok: true, start_at: out.job?.start_at ?? null });
    // Answered after the page has its confirmation, so a slow email provider never holds it up.
    if (out.job) await jobNotice(db, out.job.id, "scheduled").catch((e) => console.error("Booking confirmation failed:", e));
    else await autoReply(db, out.company_id, b).then((r) => db.query("UPDATE bookings SET reply_status=$2 WHERE id=$1", [out.id, r])).catch((e) => console.error("Auto reply failed:", e));
  });

  app.get("/api/public/lead/:slug", h.publicLimit, async (req, res) => {
    res.json(await one(db, "Contact page", "SELECT name, phone, trade FROM companies WHERE slug=$1 AND booking_enabled", [req.params.slug]));
  });
  app.post("/api/public/lead/:slug", h.bookLimit, async (req, res) => {
    const b = parse(z.object({ name: reqd(), email: emailOpt.default(""), phone: s(40).default(""), sms_ok: z.boolean().default(false), notes: reqd(2000) })
      .refine((x) => x.email || x.phone, "Leave an email or a phone number so we can reach you."), req.body);
    const c = await one(db, "Contact page", "SELECT id FROM companies WHERE slug=$1 AND booking_enabled", [req.params.slug]);
    const [l] = await db.query("INSERT INTO leads (company_id,name,email,phone,sms_ok,source,notes) VALUES ($1,$2,$3,$4,$5,'Website form',$6) RETURNING id", [c.id, b.name, b.email, b.phone, b.sms_ok, b.notes]);
    await track(db, c.id, null, `New lead: ${b.name}`, "/leads", { alert: true });
    res.status(201).json({ ok: true });
    await autoReply(db, c.id, b).then((r) => db.query("UPDATE leads SET reply_status=$2 WHERE id=$1", [l.id, r])).catch((e) => console.error("Auto reply failed:", e));
  });

  app.get("/api/public/estimates/:token/photos/:photo", h.publicLimit, async (req, res) => {
    if (!id.safeParse(req.params.photo).success) throw new HttpError(404, "Not found");
    sendPhoto(res, await one(db, "Photo", `SELECT p.mime, p.data FROM estimates e JOIN photos p ON p.company_id=e.company_id AND p.id=$2
      WHERE e.token=$1 AND e.status<>'draft' AND EXISTS (SELECT 1 FROM jsonb_array_elements(e.options) o WHERE o->>'photo_id'=p.id::text)`, [req.params.token, req.params.photo]));
  });

  /** One private link with everything the company has sent this customer. */
  app.get("/api/public/portal/:token", h.publicLimit, async (req, res) => {
    const c = await one(db, "Page", `SELECT c.id, c.company_id, c.name, co.name AS company_name, co.phone, co.email, co.timezone, co.slug, co.booking_enabled, co.address FROM customers c JOIN companies co ON co.id=c.company_id
      WHERE c.portal_token=$1`, [req.params.token]);
    const list = (sql: string) => db.query(sql, [c.id]);
    res.json({
      name: c.name, company: { name: c.company_name, phone: c.phone, email: c.email, address: c.address, timezone: c.timezone, slug: c.booking_enabled ? c.slug : null },
      invoices: await list("SELECT token, number, title, total, paid, due_on, status FROM invoices WHERE customer_id=$1 AND status='sent' ORDER BY number DESC LIMIT 100"),
      estimates: await list("SELECT token, number, title, status, total, expires_on, chosen, jsonb_array_length(options) AS options FROM estimates WHERE customer_id=$1 AND status<>'draft' ORDER BY number DESC LIMIT 100"),
      jobs: await list("SELECT number, title, status, start_at, arrival_minutes, completed_at FROM jobs WHERE customer_id=$1 AND status NOT IN ('canceled','unscheduled') ORDER BY start_at DESC LIMIT 100"),
    });
  });
}
const sendPhoto = (res: any, p: Row) => res.set({ "Content-Type": p.mime, "Cache-Control": "private, max-age=31536000, immutable" }).send(Buffer.from(p.data, "base64"));

// ---------- Staff ----------
type StaffHelpers = {
  office: RequestHandler; owner: RequestHandler; company: (r: Request, q?: Q) => Promise<Row>;
  getJob: (q: Q, req: Request, lock?: boolean) => Promise<Row>; insertCustomer: (q: Q, cid: string, b: any) => Promise<Row>;
};
export function staffRoutes(api: Router, db: Db, h: StaffHelpers) {
  const { office, owner, company } = h;
  const isOffice = (r: Request) => r.me.role !== "tech";
  const range = z.object({ from: z.iso.datetime(), to: z.iso.datetime() });
  const days = z.object({ from: day, to: day }).refine((x) => x.to >= x.from, "The end date is before the start date.");

  // ---------- Company settings that owners edit on their own tabs ----------
  api.post("/company/test-email", owner, rateLimit(8, 60 * 60_000), async (req, res) => {
    const r = await testEmail(await one(db, "Company", "SELECT * FROM companies WHERE id=$1", [req.me.company_id]), req.me.email);
    if (r.status === "not_configured") throw new HttpError(409, "Email isn't set up on this server yet.");
    if (r.status !== "sent") throw new HttpError(502, `The test email didn't go out. ${r.error}`);
    res.json({ to: req.me.email });
  });

  api.patch("/company/options", owner, async (req, res) => {
    const b = parse(z.object({
      goal: z.number().int().min(0).max(100_000_000_000), arrival_minutes: z.number().int().min(-1).max(480), work_days: z.array(z.number().int().min(0).max(6)).min(1, "needs at least one day").max(7),
      booking_mode: z.enum(["request", "instant"]), review_when: z.enum(["finished", "paid", "off"]), review_skip_tag: s(40), recap_enabled: z.boolean(),
      templates: z.partialRecord(z.enum(TEMPLATE_KEYS), z.object({ on: z.boolean().default(true), text: s(1000).default("") })),
      doc_options: z.object({ estimate_layout: z.enum(["stacked", "side"]).default("stacked"), estimate_address: z.boolean().default(true), invoice_tech: z.boolean().default(true), invoice_date: z.boolean().default(true), invoice_address: z.boolean().default(true) }),
    }).partial(), req.body);
    const json = new Set(["work_days", "templates", "doc_options"]), keys = Object.keys(b) as (keyof typeof b)[]; // names come from the schema above
    if (keys.length) await db.query(`UPDATE companies SET ${keys.map((k, i) => `${k}=$${i + 2}${json.has(k) ? "::jsonb" : ""}`).join(",")} WHERE id=$1`, [req.me.company_id, ...keys.map((k) => (json.has(k) ? JSON.stringify(b[k]) : b[k]))]);
    res.json({ ok: true });
  });

  // ---------- Search ----------
  api.get("/search", async (req, res) => {
    const { q } = parse(z.object({ q: reqd(100) }), req.query);
    const like = `%${q.replace(/^#/, "").replace(/[\\%_]/g, "\\$&")}%`, p = [req.me.company_id, like];
    const jobs = await db.query(`SELECT j.id, j.number, j.title, c.name AS sub FROM jobs j JOIN customers c ON c.id=j.customer_id WHERE j.company_id=$1 AND (j.title ILIKE $2 OR c.name ILIKE $2 OR j.number::text ILIKE $2)
      ${isOffice(req) ? "" : "AND EXISTS (SELECT 1 FROM job_techs t WHERE t.job_id=j.id AND t.user_id=$3)"} ORDER BY j.number DESC LIMIT 6`, isOffice(req) ? p : [...p, req.me.id]);
    const out = jobs.map((j) => ({ kind: "Job", title: `${j.title} #${j.number}`, sub: j.sub, link: `/jobs/${j.id}` }));
    if (!isOffice(req)) return void res.json(out);
    const doc = (table: "estimates" | "invoices") => db.query(`SELECT d.id, d.number, d.title, c.name AS sub FROM ${table} d JOIN customers c ON c.id=d.customer_id WHERE d.company_id=$1 AND (d.title ILIKE $2 OR c.name ILIKE $2 OR d.number::text ILIKE $2) ORDER BY d.number DESC LIMIT 5`, p);
    const people = await db.query(`SELECT c.id, c.name, COALESCE(NULLIF(c.phone,''), c.email) AS sub FROM customers c WHERE c.company_id=$1 AND NOT c.archived AND (c.name ILIKE $2 OR c.business ILIKE $2 OR c.email ILIKE $2 OR c.phone ILIKE $2
      OR EXISTS (SELECT 1 FROM addresses a WHERE a.customer_id=c.id AND a.street ILIKE $2)) ORDER BY lower(c.name) LIMIT 6`, p);
    const leads = await db.query("SELECT name, COALESCE(NULLIF(phone,''), email) AS sub FROM leads WHERE company_id=$1 AND stage NOT IN ('won','lost') AND (name ILIKE $2 OR phone ILIKE $2 OR email ILIKE $2) ORDER BY created_at DESC LIMIT 4", p);
    res.json([...people.map((c) => ({ kind: "Customer", title: c.name, sub: c.sub, link: `/customers/${c.id}` })), ...out,
      ...(await doc("estimates")).map((d) => ({ kind: "Estimate", title: `${d.title} #${d.number}`, sub: d.sub, link: `/estimates/${d.id}` })),
      ...(await doc("invoices")).map((d) => ({ kind: "Invoice", title: `${d.title} #${d.number}`, sub: d.sub, link: `/invoices/${d.id}` })),
      ...leads.map((l) => ({ kind: "Lead", title: l.name, sub: l.sub, link: "/leads" }))]);
  });

  // ---------- Activity and notifications ----------
  api.get("/activity", async (req, res) => {
    const p = [req.me.company_id, req.me.id, isOffice(req)];
    const [me] = await db.query("SELECT seen_at FROM users WHERE id=$1", [req.me.id]);
    const cols = "SELECT a.id, a.text, a.link, a.created_at, u.name AS user_name FROM activity a LEFT JOIN users u ON u.id=a.user_id";
    res.json({
      seen_at: me.seen_at, alerts: await db.query(`${cols} WHERE a.company_id=$1 AND ${ALERT_FOR_ME} ORDER BY a.created_at DESC LIMIT 40`, p),
      feed: isOffice(req) ? await db.query(`${cols} WHERE a.company_id=$1 AND a.for_user IS NULL ORDER BY a.created_at DESC LIMIT 200`, [req.me.company_id]) : [],
    });
  });
  api.post("/activity/seen", async (req, res) => { await db.query("UPDATE users SET seen_at=now() WHERE id=$1", [req.me.id]); res.json({ ok: true }); });

  // ---------- Leads ----------
  const leadBody = z.object({ name: reqd(), email: emailOpt.default(""), phone: s(40).default(""), sms_ok: z.boolean().default(false), source: s(100).default(""), notes: s(4000).default(""), value: cents.default(0), stage: z.enum(["new", "contacted", "quoted", "won", "lost"]).default("new") });
  const leadVals = (b: z.infer<typeof leadBody>) => [b.name, b.email, b.phone, b.sms_ok, b.source, b.notes, b.value, b.stage];
  api.get("/leads", office, async (req, res) => { res.json(await db.query("SELECT * FROM leads WHERE company_id=$1 ORDER BY created_at DESC LIMIT 500", [req.me.company_id])); });
  api.post("/leads", office, async (req, res) => {
    const b = parse(leadBody, req.body);
    const [l] = await db.query("INSERT INTO leads (company_id,name,email,phone,sms_ok,source,notes,value,stage) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *", [req.me.company_id, ...leadVals(b)]);
    await track(db, req.me.company_id, req.me.id, `Added lead ${b.name}`, "/leads");
    res.status(201).json(l);
  });
  api.put("/leads/:id", office, async (req, res) => {
    const b = parse(leadBody, req.body);
    res.json(await one(db, "Lead", "UPDATE leads SET name=$3,email=$4,phone=$5,sms_ok=$6,source=$7,notes=$8,value=$9,stage=$10 WHERE id=$1 AND company_id=$2 RETURNING *", [req.params.id, req.me.company_id, ...leadVals(b)]));
  });
  api.post("/leads/:id/stage", office, async (req, res) => {
    const b = parse(z.object({ stage: leadBody.shape.stage }), req.body);
    const l = await one(db, "Lead", "UPDATE leads SET stage=$3 WHERE id=$1 AND company_id=$2 RETURNING name", [req.params.id, req.me.company_id, b.stage]);
    await track(db, req.me.company_id, req.me.id, `${l.name} moved to ${b.stage}`, "/leads");
    res.json({ ok: true });
  });
  /** Makes the lead a customer once; asking again returns the same customer. */
  api.post("/leads/:id/customer", office, async (req, res) => {
    const customer = await db.tx(async (q) => {
      const l = await one(q, "Lead", "SELECT * FROM leads WHERE id=$1 AND company_id=$2 FOR UPDATE", [req.params.id, req.me.company_id]);
      if (l.customer_id) return l.customer_id;
      const c = await h.insertCustomer(q, req.me.company_id, { name: l.name, business: "", email: l.email, phone: l.phone, sms_ok: l.sms_ok, notes: l.notes, source: l.source });
      await q.query("UPDATE leads SET customer_id=$2, stage=CASE WHEN stage IN ('new','lost') THEN 'contacted' ELSE stage END WHERE id=$1", [l.id, c.id]);
      return c.id;
    });
    res.json({ id: customer });
  });

  // ---------- Customer portal ----------
  api.post("/customers/:id/portal", office, async (req, res) => {
    const c = await one(db, "Customer", "UPDATE customers SET portal_token=COALESCE(portal_token,$3) WHERE id=$1 AND company_id=$2 RETURNING portal_token", [req.params.id, req.me.company_id, token()]);
    res.json({ url: `${appUrl()}/my/${c.portal_token}` });
  });
  api.get("/tags", office, async (req, res) => {
    res.json((await db.query(`SELECT DISTINCT t FROM (SELECT jsonb_array_elements_text(tags) t FROM customers WHERE company_id=$1 UNION SELECT jsonb_array_elements_text(tags) FROM jobs WHERE company_id=$1) x ORDER BY t`, [req.me.company_id])).map((r) => r.t));
  });

  // ---------- Tasks ----------
  const taskBody = z.object({ title: reqd(), notes: s(4000).default(""), due_on: day.nullish(), assignee_id: id.nullish(), customer_id: id.nullish(), job_id: id.nullish() });
  const mineOnly = (r: Request) => (isOffice(r) ? "" : "AND (t.assignee_id=$2 OR t.created_by=$2)");
  api.get("/tasks", async (req, res) => {
    res.json(await db.query(`SELECT t.*, u.name AS assignee_name, u.color, c.name AS customer_name, j.title AS job_title FROM tasks t LEFT JOIN users u ON u.id=t.assignee_id LEFT JOIN customers c ON c.id=t.customer_id LEFT JOIN jobs j ON j.id=t.job_id
      WHERE t.company_id=$1 AND (t.done_at IS NULL OR t.done_at > now()-interval '30 days') ${mineOnly(req)} ORDER BY t.done_at DESC NULLS FIRST, t.due_on NULLS LAST, t.created_at LIMIT 500`, isOffice(req) ? [req.me.company_id] : [req.me.company_id, req.me.id]));
  });
  const taskVals = (req: Request, b: z.infer<typeof taskBody>) => [b.title, b.notes, b.due_on ?? null, isOffice(req) ? b.assignee_id ?? null : req.me.id, isOffice(req) ? b.customer_id ?? null : null, b.job_id ?? null];
  const checkTaskJob = async (req: Request, b: z.infer<typeof taskBody>) => { // a technician can only point at their own jobs
    if (b.job_id && !isOffice(req)) await one(db, "Job", "SELECT 1 FROM job_techs WHERE job_id=$1 AND user_id=$2", [b.job_id, req.me.id]);
  };
  const tellAssignee = (req: Request, b: z.infer<typeof taskBody>) => isOffice(req) && b.assignee_id && b.assignee_id !== req.me.id
    ? track(db, req.me.company_id, req.me.id, `New task for you: ${b.title}`, "/tasks", { for: b.assignee_id }) : null;
  api.post("/tasks", async (req, res) => {
    const b = parse(taskBody, req.body); await checkTaskJob(req, b);
    const [t] = await db.query("INSERT INTO tasks (company_id,created_by,title,notes,due_on,assignee_id,customer_id,job_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *", [req.me.company_id, req.me.id, ...taskVals(req, b)]);
    await tellAssignee(req, b);
    res.status(201).json(t);
  });
  api.put("/tasks/:id", async (req, res) => {
    const b = parse(taskBody, req.body); await checkTaskJob(req, b);
    const old = await one(db, "Task", `SELECT t.assignee_id FROM tasks t WHERE t.id=$3 AND t.company_id=$1 AND ($2::uuid IS NOT NULL) ${mineOnly(req)}`, [req.me.company_id, req.me.id, req.params.id]);
    const v = taskVals(req, b);
    const t = isOffice(req) ? await one(db, "Task", "UPDATE tasks SET title=$3,notes=$4,due_on=$5,assignee_id=$6,customer_id=$7,job_id=$8 WHERE id=$1 AND company_id=$2 RETURNING *", [req.params.id, req.me.company_id, ...v])
      : await one(db, "Task", "UPDATE tasks SET title=$3,notes=$4,due_on=$5 WHERE id=$1 AND company_id=$2 RETURNING *", [req.params.id, req.me.company_id, ...v.slice(0, 3)]);
    if (b.assignee_id !== old.assignee_id) await tellAssignee(req, b);
    res.json(t);
  });
  api.post("/tasks/:id/done", async (req, res) => {
    const b = parse(z.object({ done: z.boolean() }), req.body);
    await one(db, "Task", `UPDATE tasks t SET done_at=CASE WHEN $4 THEN COALESCE(done_at, now()) END WHERE id=$3 AND company_id=$1 AND ($2::uuid IS NOT NULL) ${mineOnly(req)} RETURNING id`, [req.me.company_id, req.me.id, req.params.id, b.done]);
    res.json({ ok: true });
  });
  api.delete("/tasks/:id", async (req, res) => {
    await one(db, "Task", `DELETE FROM tasks t WHERE t.id=$3 AND t.company_id=$1 AND ($2::uuid IS NOT NULL) ${isOffice(req) ? "" : "AND t.created_by=$2"} RETURNING id`, [req.me.company_id, req.me.id, req.params.id]);
    res.json({ ok: true });
  });

  // ---------- Calendar events and openings ----------
  const eventBody = z.object({ title: reqd(), notes: s(2000).default(""), start_at: z.iso.datetime(), end_at: z.iso.datetime(), user_ids: z.array(id).max(50) }).refine((x) => x.end_at > x.start_at, "The end time must be after the start time.");
  api.get("/events", async (req, res) => {
    const f = parse(range, req.query);
    res.json(await db.query(`SELECT e.*, COALESCE((SELECT json_agg(json_build_object('id',u.id,'name',u.name,'color',u.color) ORDER BY u.name) FROM event_people p JOIN users u ON u.id=p.user_id WHERE p.event_id=e.id),'[]') AS techs
      FROM events e WHERE e.company_id=$1 AND e.end_at>$2 AND e.start_at<$3 ${isOffice(req) ? "" : "AND EXISTS (SELECT 1 FROM event_people p WHERE p.event_id=e.id AND p.user_id=$4)"} ORDER BY e.start_at LIMIT 500`, [req.me.company_id, f.from, f.to, ...(isOffice(req) ? [] : [req.me.id])]));
  });
  const savePeople = async (q: Q, req: Request, eventId: string, ids: string[]) => {
    await q.query("DELETE FROM event_people WHERE event_id=$1", [eventId]);
    for (const u of new Set(ids)) await q.query("INSERT INTO event_people (company_id,event_id,user_id) VALUES ($1,$2,$3)", [req.me.company_id, eventId, u]);
  };
  api.post("/events", office, async (req, res) => {
    const b = parse(eventBody, req.body);
    res.status(201).json(await db.tx(async (q) => {
      const [e] = await q.query("INSERT INTO events (company_id,title,notes,start_at,end_at) VALUES ($1,$2,$3,$4,$5) RETURNING *", [req.me.company_id, b.title, b.notes, b.start_at, b.end_at]);
      await savePeople(q, req, e.id, b.user_ids); return e;
    }));
  });
  api.put("/events/:id", office, async (req, res) => {
    const b = parse(eventBody, req.body);
    await db.tx(async (q) => {
      const e = await one(q, "Event", "UPDATE events SET title=$3,notes=$4,start_at=$5,end_at=$6 WHERE id=$1 AND company_id=$2 RETURNING id", [req.params.id, req.me.company_id, b.title, b.notes, b.start_at, b.end_at]);
      await savePeople(q, req, e.id, b.user_ids);
    });
    res.json({ ok: true });
  });
  api.delete("/events/:id", office, async (req, res) => { await one(db, "Event", "DELETE FROM events WHERE id=$1 AND company_id=$2 RETURNING id", [req.params.id, req.me.company_id]); res.json({ ok: true }); });

  api.get("/openings", office, async (req, res) => {
    const f = parse(z.object({ range: z.enum(Object.keys(RANGES) as [string, ...string[]]), minutes: z.coerce.number().int().min(15).max(720), part: z.enum(["any", "morning", "afternoon"]).default("any"), crew: s(800).default("") }), req.query);
    const crew = parse(z.array(id), f.crew ? f.crew.split(",") : []);
    const c = await company(req), today = dayIn(new Date(), c.timezone), [first, last] = rangeDays(f.range, today);
    const busy = await busyTimes(db, c.id, zoned(first, "00:00", c.timezone), zoned(addDays(last, 1), "00:00", c.timezone));
    const slots = openSlots({ first, last, minutes: f.minutes, tz: c.timezone, open: c.open_hour, close: c.close_hour, workDays: c.work_days, crews: crew.length ? [crew] : await soloCrews(db, c.id, busy), busy, after: Date.now(), between: f.part === "morning" ? [0, 12] : f.part === "afternoon" ? [12, 24] : undefined });
    res.json(slots.map((x) => ({ start_at: new Date(x.start), end_at: new Date(x.end), crew: x.crew })));
  });

  // ---------- Time tracking ----------
  api.get("/time", async (req, res) => {
    const f = parse(range, req.query);
    res.json(await db.query(`SELECT t.id, t.user_id, t.job_id, t.start_at, t.end_at, t.edited_by IS NOT NULL AS edited, u.name, u.color, j.title AS job_title FROM time_entries t JOIN users u ON u.id=t.user_id LEFT JOIN jobs j ON j.id=t.job_id
      WHERE t.company_id=$1 AND t.start_at<$3 AND COALESCE(t.end_at, now())>$2 ${isOffice(req) ? "" : "AND t.user_id=$4"} ORDER BY t.start_at DESC LIMIT 2000`, [req.me.company_id, f.from, f.to, ...(isOffice(req) ? [] : [req.me.id])]));
  });
  api.post("/time/in", async (req, res) => {
    const b = parse(z.object({ job_id: id.nullish() }), req.body);
    if (b.job_id) await one(db, "Job", `SELECT 1 FROM jobs j WHERE j.id=$1 AND j.company_id=$2 ${isOffice(req) ? "" : "AND EXISTS (SELECT 1 FROM job_techs t WHERE t.job_id=j.id AND t.user_id=$3)"}`, [b.job_id, req.me.company_id, ...(isOffice(req) ? [] : [req.me.id])]);
    await db.tx(async (q) => {
      await q.query("SELECT 1 FROM users WHERE id=$1 FOR UPDATE", [req.me.id]);
      const [open] = await q.query("SELECT id, job_id FROM time_entries WHERE user_id=$1 AND end_at IS NULL", [req.me.id]);
      if (open && open.job_id === (b.job_id ?? null)) return; // already on it
      const [{ t }] = await q.query("SELECT clock_timestamp() AS t"); // the switch leaves no gap and no overlap
      if (open) await q.query("UPDATE time_entries SET end_at=GREATEST($2::timestamptz, start_at+interval '1 millisecond') WHERE id=$1", [open.id, t]);
      await q.query("INSERT INTO time_entries (company_id,user_id,job_id,start_at) VALUES ($1,$2,$3,$4)", [req.me.company_id, req.me.id, b.job_id ?? null, t]);
    });
    res.json({ ok: true });
  });
  api.post("/time/out", async (req, res) => {
    await db.query("UPDATE time_entries SET end_at=GREATEST(clock_timestamp(), start_at+interval '1 millisecond') WHERE user_id=$1 AND end_at IS NULL", [req.me.id]);
    res.json({ ok: true });
  });
  const entryBody = z.object({ user_id: id, job_id: id.nullish(), start_at: z.iso.datetime(), end_at: z.iso.datetime() }).refine((x) => x.end_at > x.start_at && Date.parse(x.end_at) - Date.parse(x.start_at) <= 86_400_000, "The end time must be after the start, within a day.").refine((x) => Date.parse(x.end_at) <= Date.now() + 60_000, "Time can't be in the future.");
  const saveEntry = (req: Request, entry: string | null) => db.tx(async (q) => {
    const b = parse(entryBody, req.body);
    await one(q, "Team member", "SELECT 1 FROM users WHERE id=$1 AND company_id=$2 FOR UPDATE", [b.user_id, req.me.company_id]);
    if (entry) await one(q, "Entry", "SELECT 1 FROM time_entries WHERE id=$1 AND company_id=$2", [entry, req.me.company_id]);
    if ((await q.query("SELECT 1 FROM time_entries WHERE user_id=$1 AND id IS DISTINCT FROM $4::uuid AND start_at<$3 AND COALESCE(end_at, now())>$2", [b.user_id, b.start_at, b.end_at, entry])).length) throw new HttpError(409, "That overlaps other time for this person.");
    if (entry) await q.query("UPDATE time_entries SET user_id=$2,job_id=$3,start_at=$4,end_at=$5,edited_by=$6 WHERE id=$1", [entry, b.user_id, b.job_id ?? null, b.start_at, b.end_at, req.me.id]);
    else await q.query("INSERT INTO time_entries (company_id,user_id,job_id,start_at,end_at,edited_by) VALUES ($1,$2,$3,$4,$5,$6)", [req.me.company_id, b.user_id, b.job_id ?? null, b.start_at, b.end_at, req.me.id]);
  });
  api.post("/time", office, async (req, res) => { await saveEntry(req, null); res.status(201).json({ ok: true }); });
  api.put("/time/:id", office, async (req, res) => { await saveEntry(req, String(req.params.id)); res.json({ ok: true }); });
  api.delete("/time/:id", office, async (req, res) => { await one(db, "Entry", "DELETE FROM time_entries WHERE id=$1 AND company_id=$2 RETURNING id", [req.params.id, req.me.company_id]); res.json({ ok: true }); });
  api.get("/team/now", office, async (req, res) => {
    res.json(await db.query(`SELECT u.id, u.name, u.color, u.phone, t.start_at AS clocked_in, j.id AS job_id, j.title AS job_title, j.status AS job_status FROM users u
      LEFT JOIN time_entries t ON t.user_id=u.id AND t.end_at IS NULL
      LEFT JOIN LATERAL (SELECT j.id, j.title, j.status FROM jobs j JOIN job_techs x ON x.job_id=j.id AND x.user_id=u.id WHERE j.status IN ('in_progress','en_route') ORDER BY j.status DESC, j.start_at DESC LIMIT 1) j ON true
      WHERE u.company_id=$1 AND u.active AND (u.role='tech' OR t.id IS NOT NULL OR j.id IS NOT NULL) ORDER BY u.name`, [req.me.company_id]));
  });

  // ---------- Photos ----------
  api.post("/photos", office, async (req, res) => {
    const b = parse(z.object({ data: photoData }), req.body);
    res.status(201).json(await savePhoto(db, req.me.company_id, b.data, { user_id: req.me.id }));
  });
  api.post("/jobs/:id/photos", async (req, res) => {
    const b = parse(z.object({ data: photoData, label: z.enum(["before", "after", "other"]).default("other") }), req.body);
    const j = await h.getJob(db, req);
    if ((await db.query("SELECT count(*)::int n FROM photos WHERE job_id=$1", [j.id]))[0].n >= 40) throw bad("A job can have up to 40 photos.");
    res.status(201).json(await savePhoto(db, req.me.company_id, b.data, { job_id: j.id, label: b.label, user_id: req.me.id }));
  });
  const onMyJob = (r: Request) => (isOffice(r) ? "" : "AND EXISTS (SELECT 1 FROM job_techs t WHERE t.job_id=p.job_id AND t.user_id=$3)");
  const photoParams = (r: Request) => [r.params.id, r.me.company_id, ...(isOffice(r) ? [] : [r.me.id])];
  api.get("/photos/:id", async (req, res) => { sendPhoto(res, await one(db, "Photo", `SELECT p.mime, p.data FROM photos p WHERE p.id=$1 AND p.company_id=$2 ${onMyJob(req)}`, photoParams(req))); });
  api.delete("/photos/:id", async (req, res) => {
    await one(db, "Photo", `DELETE FROM photos p WHERE p.id=$1 AND p.company_id=$2 ${isOffice(req) ? "" : "AND p.user_id=$3"} RETURNING id`, photoParams(req));
    res.json({ ok: true });
  });

  // ---------- Saved checklists ----------
  const listBody = z.object({ name: reqd(), steps: z.array(z.object({ text: reqd(300), required: z.boolean().default(false) })).min(1, "needs at least one step").max(50) });
  api.get("/checklists", async (req, res) => { res.json(await db.query("SELECT id, name, steps FROM checklists WHERE company_id=$1 ORDER BY lower(name)", [req.me.company_id])); });
  api.post("/checklists", office, async (req, res) => {
    const b = parse(listBody, req.body);
    res.status(201).json((await db.query("INSERT INTO checklists (company_id,name,steps) VALUES ($1,$2,$3::jsonb) RETURNING id", [req.me.company_id, b.name, JSON.stringify(b.steps)]))[0]);
  });
  api.put("/checklists/:id", office, async (req, res) => {
    const b = parse(listBody, req.body);
    res.json(await one(db, "Checklist", "UPDATE checklists SET name=$3, steps=$4::jsonb WHERE id=$1 AND company_id=$2 RETURNING id", [req.params.id, req.me.company_id, b.name, JSON.stringify(b.steps)]));
  });
  api.delete("/checklists/:id", office, async (req, res) => { await one(db, "Checklist", "DELETE FROM checklists WHERE id=$1 AND company_id=$2 RETURNING id", [req.params.id, req.me.company_id]); res.json({ ok: true }); });

  // ---------- Expenses and money ----------
  api.post("/expenses", async (req, res) => {
    const b = parse(z.object({ amount: cents.min(1), category: s(60).default(""), note: s(500).default(""), spent_on: day, job_id: id.nullish() }), req.body);
    if (!isOffice(req)) await one(db, "Job", "SELECT 1 FROM job_techs WHERE job_id=$1 AND user_id=$2", [b.job_id ?? null, req.me.id]);
    res.status(201).json((await db.query("INSERT INTO expenses (company_id,user_id,job_id,amount,category,note,spent_on) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *", [req.me.company_id, req.me.id, b.job_id ?? null, b.amount, b.category, b.note, b.spent_on]))[0]);
  });
  api.delete("/expenses/:id", async (req, res) => {
    await one(db, "Expense", `DELETE FROM expenses WHERE id=$1 AND company_id=$2 ${isOffice(req) ? "" : "AND user_id=$3"} RETURNING id`, photoParams(req));
    res.json({ ok: true });
  });
  api.get("/money", office, async (req, res) => {
    const f = parse(days, req.query), c = await company(req), today = dayIn(new Date(), c.timezone);
    const payments = await db.query(`SELECT p.id, p.amount, p.method, p.reference, p.received_at, i.id AS invoice_id, i.number, cu.name AS customer_name FROM payments p JOIN invoices i ON i.id=p.invoice_id JOIN customers cu ON cu.id=i.customer_id
      WHERE p.company_id=$1 AND (p.received_at AT TIME ZONE $2)::date BETWEEN $3::date AND $4::date ORDER BY p.received_at DESC LIMIT 1000`, [c.id, c.timezone, f.from, f.to]);
    const expenses = await db.query("SELECT e.*, u.name AS user_name, j.title AS job_title FROM expenses e LEFT JOIN users u ON u.id=e.user_id LEFT JOIN jobs j ON j.id=e.job_id WHERE e.company_id=$1 AND e.spent_on BETWEEN $2::date AND $3::date ORDER BY e.spent_on DESC, e.created_at DESC LIMIT 1000", [c.id, f.from, f.to]);
    const [sum] = await db.query(`SELECT (SELECT COALESCE(sum(amount),0)::float8 FROM payments WHERE company_id=$1 AND (received_at AT TIME ZONE $2)::date BETWEEN $3::date AND $4::date) AS received,
      (SELECT COALESCE(sum(amount),0)::float8 FROM expenses WHERE company_id=$1 AND spent_on BETWEEN $3::date AND $4::date) AS spent`, [c.id, c.timezone, f.from, f.to]);
    const [aging] = await db.query(`SELECT COALESCE(sum(total-paid) FILTER (WHERE due_on>=$2::date),0)::float8 AS current, COALESCE(sum(total-paid) FILTER (WHERE due_on<$2::date AND due_on>=$2::date-30),0)::float8 AS d30,
      COALESCE(sum(total-paid) FILTER (WHERE due_on<$2::date-30 AND due_on>=$2::date-60),0)::float8 AS d60, COALESCE(sum(total-paid) FILTER (WHERE due_on<$2::date-60),0)::float8 AS older FROM invoices WHERE company_id=$1 AND status='sent' AND total>paid`, [c.id, today]);
    res.json({ payments, expenses, ...sum, aging });
  });

  // ---------- Goal and insights ----------
  api.get("/insights", office, async (req, res) => {
    const f = parse(days, req.query), c = await company(req), today = dayIn(new Date(), c.timezone), year = today.slice(0, 4), goal = Number(c.goal);
    const done = (alias = "") => `${alias}status='completed' AND (${alias}completed_at AT TIME ZONE $2)::date BETWEEN $3::date AND $4::date`;
    const p = [c.id, c.timezone, f.from, f.to], yearP = [c.id, c.timezone, `${year}-01-01`, today];
    const months = await db.query(`SELECT to_char(completed_at AT TIME ZONE $2,'MM') AS m, sum(subtotal-discount)::float8 AS amount, count(*)::int AS jobs FROM jobs WHERE company_id=$1 AND ${done()} GROUP BY 1`, yearP);
    const earned = months.reduce((n, m) => n + m.amount, 0), count = months.reduce((n, m) => n + m.jobs, 0);
    const [ahead] = await db.query(`SELECT COALESCE(sum(subtotal-discount),0)::float8 AS amount, count(*)::int AS jobs FROM jobs WHERE company_id=$1 AND status IN ('scheduled','en_route','in_progress') AND (start_at AT TIME ZONE $2)::date BETWEEN $3::date AND $4::date`, [c.id, c.timezone, `${year}-01-01`, `${year}-12-31`]);
    const [open] = await db.query(`SELECT (SELECT count(*)::int FROM estimates WHERE company_id=$1 AND status='sent') AS waiting, (SELECT COALESCE(sum(total),0)::float8 FROM estimates WHERE company_id=$1 AND status='sent') AS waiting_value,
      (SELECT count(*)::int FROM leads WHERE company_id=$1 AND stage='new' AND created_at<now()-interval '1 day') AS cold_leads,
      (SELECT COALESCE(sum(total-paid),0)::float8 FROM invoices WHERE company_id=$1 AND status='sent' AND due_on<$2::date) AS overdue,
      (SELECT count(*)::int FROM customers cu WHERE cu.company_id=$1 AND NOT cu.archived AND EXISTS (SELECT 1 FROM jobs j WHERE j.customer_id=cu.id AND j.status='completed') AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.customer_id=cu.id AND (j.status NOT IN ('completed','canceled') OR j.completed_at>now()-interval '6 months'))) AS lapsed`, [c.id, today]);
    res.json({
      goal, earned, jobs: count, average: count ? Math.round(earned / count) : 0, ahead, pace: goalPace(goal, earned, today), open,
      months: Array.from({ length: 12 }, (_, i) => { const m = String(i + 1).padStart(2, "0"); return { month: `${year}-${m}`, amount: months.find((x) => x.m === m)?.amount ?? 0 }; }),
      weekdays: await db.query(`SELECT extract(dow FROM completed_at AT TIME ZONE $2)::int AS day, sum(subtotal-discount)::float8 AS amount, count(*)::int AS jobs FROM jobs WHERE company_id=$1 AND ${done()} GROUP BY 1 ORDER BY 1`, p),
      customers: await db.query(`SELECT cu.id, cu.name, sum(j.subtotal-j.discount)::float8 AS amount, count(*)::int AS jobs FROM jobs j JOIN customers cu ON cu.id=j.customer_id WHERE j.company_id=$1 AND ${done("j.")} GROUP BY cu.id ORDER BY amount DESC LIMIT 8`, p),
      services: await db.query(`SELECT i->>'name' AS name, sum(round((i->>'qty')::numeric*(i->>'price')::numeric))::float8 AS amount, count(DISTINCT j.id)::int AS jobs FROM jobs j, jsonb_array_elements(j.items) i WHERE j.company_id=$1 AND ${done("j.")} GROUP BY 1 ORDER BY amount DESC LIMIT 8`, p),
      sources: await db.query("SELECT COALESCE(NULLIF(source,''),'Not recorded') AS name, count(*)::int AS leads, count(*) FILTER (WHERE stage='won')::int AS won FROM leads WHERE company_id=$1 AND (created_at AT TIME ZONE $2)::date BETWEEN $3::date AND $4::date GROUP BY 1 ORDER BY leads DESC LIMIT 8", p),
      ratings: (await db.query("SELECT avg(rating)::float8 AS average, count(rating)::int AS count FROM jobs WHERE company_id=$1 AND rating IS NOT NULL AND (reviewed_at AT TIME ZONE $2)::date BETWEEN $3::date AND $4::date", p))[0],
    });
  });
}
