import { createHmac, timingSafeEqual } from "node:crypto";
import type { Db, Row } from "./db.ts";
import { appUrl, sha, token, track } from "./lib.ts";
import { addDays, dayIn, fillTemplate, fmtDay, money, TEMPLATES, timeIn, whenText, zoned, type TemplateKey } from "../shared/core.ts";

/**
 * Customer messages. Everything is written to `messages` first, then delivered through
 * Resend (email) or Twilio (SMS). With no provider keys the row is kept as
 * "not_configured" so the app never claims to have sent something it didn't.
 */
type Outgoing = { company: Row; customer: Row; jobId?: string | null; channel: "email" | "sms"; subject?: string; body: string };

/** US numbers get +1; anything already international is left alone. */
const e164 = (p: string) => { const d = p.replace(/\D/g, ""); return p.trim().startsWith("+") ? `+${d}` : d.length === 10 ? `+1${d}` : `+${d}`; };

async function deliver(m: Outgoing, to: string, key: string): Promise<{ status: string; error?: string }> {
  const env = process.env;
  let r: globalThis.Response;
  if (m.channel === "email") {
    if (!env.RESEND_API_KEY || !env.EMAIL_FROM) return { status: "not_configured" };
    r = await fetch("https://api.resend.com/emails", {
      method: "POST", signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify({
        from: `${m.company.name.replace(/["<>\r\n]/g, "")} <${env.EMAIL_FROM}>`, to: [to],
        reply_to: m.company.email || undefined, subject: m.subject, text: m.body,
      }),
    });
  } else {
    if (!env.TWILIO_ACCOUNT_SID || !env.TWILIO_AUTH_TOKEN || !env.TWILIO_FROM) return { status: "not_configured" };
    r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages.json`, {
      method: "POST", signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Basic ${Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString("base64")}` },
      body: new URLSearchParams({ To: e164(to), From: env.TWILIO_FROM, Body: m.body }),
    });
  }
  if (r.ok) return { status: "sent" };
  const why = await r.json().then((b: any) => String(b?.message ?? "").slice(0, 300), () => "");
  return { status: "failed", error: `Provider returned ${r.status}${why && `: ${why}`}` };
}

/** Sends an owner a message to prove email works. */
export const testEmail = (company: Row, to: string) =>
  deliver({ company, customer: {}, channel: "email", subject: "Your BookedSolid email works", body: `This is a test from ${company.name}. Customers will now get your estimates, invoices and appointment messages by email.` }, to, token())
    .catch((e): { status: string; error?: string } => ({ status: "failed", error: String(e.message) }));

export async function send(db: Db, m: Outgoing): Promise<Row | null> {
  const to = m.channel === "email" ? m.customer.email : m.customer.phone;
  if (!to || (m.channel === "sms" && !m.customer.sms_ok)) return null;
  const [row] = await db.query(
    `INSERT INTO messages (company_id, customer_id, job_id, channel, recipient, subject, body, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'pending') RETURNING id`,
    [m.company.id, m.customer.id, m.jobId ?? null, m.channel, to, m.subject ?? "", m.body]);
  const out: { status: string; error?: string } =
    await deliver(m, to, sha(row.id)).catch((e) => ({ status: "failed", error: String(e.message) }));
  const [saved] = await db.query("UPDATE messages SET status=$2, error=$3 WHERE id=$1 RETURNING *", [row.id, out.status, out.error ?? null]);
  return saved;
}

/** Text when the customer opted in, otherwise email. */
export const notify = (db: Db, m: Omit<Outgoing, "channel">) =>
  send(db, { ...m, channel: m.customer.sms_ok && m.customer.phone ? "sms" : "email" });

const firstName = (n: string) => n.trim().split(/\s+/)[0] ?? "";
/** The company's wording for a message, or null when they turned it off. */
function template(company: Row, key: TemplateKey, v: Record<string, string>) {
  const own = company.templates?.[key] ?? {};
  if (own.on === false) return null;
  const all = { company: company.name, phone: company.phone, call: company.phone ? `Questions? Call ${company.phone}.` : "", ...v };
  return { subject: fillTemplate(TEMPLATES[key].subject, all), body: fillTemplate(own.text || TEMPLATES[key].text, all) };
}
const OFF: Row = { status: "off" };

const reviewLink = async (db: Db, jobId: string) =>
  `${appUrl()}/r/${(await db.query("UPDATE jobs SET review_token=COALESCE(review_token,$2) WHERE id=$1 RETURNING review_token", [jobId, token()]))[0].review_token}`;
const wantsReview = (company: Row, customer: Row) => !customer.tags.some((t: string) => t.toLowerCase() === company.review_skip_tag.trim().toLowerCase());

export async function jobNotice(db: Db, jobId: string, kind: "scheduled" | "en_route" | "reminder" | "completed" | "canceled" | "review") {
  const [j] = await db.query("SELECT * FROM jobs WHERE id=$1", [jobId]);
  if (!j) return null;
  const [company] = await db.query("SELECT * FROM companies WHERE id=$1", [j.company_id]);
  const [customer] = await db.query("SELECT * FROM customers WHERE id=$1", [j.customer_id]);
  const techs = await db.query("SELECT u.name FROM job_techs t JOIN users u ON u.id=t.user_id WHERE t.job_id=$1 ORDER BY u.name", [jobId]);
  const v: Record<string, string> = {
    customer: firstName(customer.name), job: j.title, tech: techs.map((t) => firstName(t.name)).join(" and ") || "Our technician",
    when: j.start_at ? whenText(j.start_at, j.arrival_minutes, company.timezone) : "",
  };
  let m = template(company, kind, kind === "review" ? { ...v, link: await reviewLink(db, jobId) } : v);
  if (kind === "completed" && company.review_when === "finished" && wantsReview(company, customer)) {
    const ask = template(company, "review", { ...v, link: await reviewLink(db, jobId) });
    if (ask) m = m ? { ...m, body: `${m.body} ${ask.body}` } : ask;
  }
  return m ? notify(db, { company, customer, jobId, ...m }) : OFF;
}

export async function docNotice(db: Db, kind: "estimate" | "invoice" | "receipt", doc: Row, amount?: number) {
  const [company] = await db.query("SELECT * FROM companies WHERE id=$1", [doc.company_id]);
  const [customer] = await db.query("SELECT * FROM customers WHERE id=$1", [doc.customer_id]);
  const m = template(company, kind, {
    customer: firstName(customer.name), job: doc.title, link: `${appUrl()}/${kind === "estimate" ? "e" : "i"}/${doc.token}`,
    total: kind === "estimate" && doc.options.length > 1 ? `${doc.options.length} options to choose from` : money(amount ?? doc.total),
    balance: kind === "estimate" ? "" : money(doc.total - doc.paid), due: kind === "estimate" ? "" : fmtDay(doc.due_on),
  });
  if (!m) return OFF;
  const subject = `${m.subject} (#${doc.number})`;
  // Documents go by email when there is one, since people file them.
  return customer.email
    ? send(db, { company, customer, jobId: doc.job_id, channel: "email", subject, body: m.body })
    : notify(db, { company, customer, jobId: doc.job_id, subject, body: m.body });
}

/** After an invoice is paid off, asks for a review if the company does that at payment. Once per job. */
export async function reviewAfterPayment(db: Db, invoiceId: string) {
  const [i] = await db.query(`SELECT i.job_id, cu.tags, co.review_skip_tag FROM invoices i JOIN jobs j ON j.id=i.job_id JOIN customers cu ON cu.id=i.customer_id JOIN companies co ON co.id=i.company_id
    WHERE i.id=$1 AND NOT i.part AND i.paid>=i.total AND j.status='completed' AND j.review_token IS NULL AND co.review_when='paid'`, [invoiceId]);
  return i && wantsReview(i, i) ? jobNotice(db, i.job_id, "review") : null;
}

/** Answers a new request straight away. Whoever filled in the public form chose the name, so only letters from it are repeated back. */
export async function autoReply(db: Db, companyId: string, to: { name: string; email: string; phone: string; sms_ok: boolean }) {
  const [company] = await db.query("SELECT * FROM companies WHERE id=$1", [companyId]);
  const m = template(company, "auto_reply", { customer: firstName(to.name).replace(/[^\p{L}'-]/gu, "").slice(0, 30) || "there" });
  if (!m) return "off";
  const channel = to.email ? "email" : to.sms_ok && to.phone ? "sms" : null;
  if (!channel) return "no_contact";
  return (await deliver({ company, customer: to, channel, ...m }, channel === "email" ? to.email : to.phone, token()).catch(() => ({ status: "failed" }))).status;
}

/** Monday morning summary of last week, emailed to owners who asked for it. */
export async function sendRecaps(db: Db, now = new Date()) {
  if (!process.env.RESEND_API_KEY || !process.env.EMAIL_FROM) return 0;
  let n = 0;
  for (const c of await db.query("SELECT * FROM companies WHERE recap_enabled")) {
    const today = dayIn(now, c.timezone);
    if (new Date(`${today}T00:00:00Z`).getUTCDay() !== 1 || Number(timeIn(now, c.timezone).slice(0, 2)) < 7) continue;
    if (!(await db.query("UPDATE companies SET recap_sent_on=$2 WHERE id=$1 AND recap_sent_on IS DISTINCT FROM $2::date RETURNING id", [c.id, today])).length) continue;
    const p = [c.id, zoned(addDays(today, -7), "00:00", c.timezone), zoned(today, "00:00", c.timezone)];
    const [w] = await db.query(`SELECT count(*)::int AS jobs, COALESCE(sum(subtotal-discount),0)::float8 AS revenue,
      (SELECT COALESCE(sum(amount),0)::float8 FROM payments WHERE company_id=$1 AND received_at>=$2 AND received_at<$3) AS collected,
      (SELECT count(*)::int FROM leads WHERE company_id=$1 AND created_at>=$2 AND created_at<$3) AS leads,
      (SELECT count(*)::int FROM jobs WHERE company_id=$1 AND status='scheduled' AND start_at>=$3 AND start_at<$3+interval '7 days') AS ahead
      FROM jobs WHERE company_id=$1 AND status='completed' AND completed_at>=$2 AND completed_at<$3`, p);
    const body = `Last week at ${c.name}:\n\nJobs finished: ${w.jobs}\nWork completed: ${money(w.revenue)} before tax\nPayments received: ${money(w.collected)}\nNew leads: ${w.leads}\n\nJobs booked this week: ${w.ahead}\n\n${appUrl()}/reports`;
    for (const o of await db.query("SELECT email FROM users WHERE company_id=$1 AND role='owner' AND active", [c.id])) {
      await deliver({ company: c, customer: o, channel: "email", subject: "Your week in review", body }, o.email, sha(`${c.id}${today}${o.email}`)).catch((e) => console.error("Recap failed:", e.message)); n++;
    }
  }
  return n;
}

/** Reminds customers of tomorrow's jobs. The UPDATE claims each job so instances never double-send. */
export async function sendReminders(db: Db, now = new Date()) {
  let n = 0;
  for (const c of await db.query("SELECT id, timezone FROM companies WHERE reminders_enabled")) {
    const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: c.timezone, hour: "2-digit", hourCycle: "h23" }).format(now));
    if (hour < 9 || hour >= 19) continue;
    const tomorrow = addDays(dayIn(now, c.timezone), 1);
    const due = await db.query(
      `UPDATE jobs SET reminder_sent_at=$3 WHERE company_id=$1 AND status='scheduled' AND reminder_sent_at IS NULL
       AND (start_at AT TIME ZONE $4)::date = $2::date RETURNING id`, [c.id, tomorrow, now, c.timezone]);
    for (const j of due) { await jobNotice(db, j.id, "reminder"); n++; }
  }
  return n;
}

export function verifyTwilio(url: string, params: Record<string, string>, signature: string | undefined, authToken: string) {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join("");
  const want = createHmac("sha1", authToken).update(data).digest();
  const got = Buffer.from(signature ?? "", "base64");
  return got.length === want.length && timingSafeEqual(got, want);
}

/** The sending number is shared, so a reply belongs to whoever we texted at that number last. */
export async function receiveSms(db: Db, p: Record<string, string>) {
  const digits = (p.From ?? "").replace(/\D/g, "").slice(-10);
  if (digits.length < 10) return;
  const last10 = (col: string) => `right(regexp_replace(${col},'\\D','','g'),10)`;
  const [m] = await db.query(`SELECT company_id, customer_id FROM messages WHERE channel='sms' AND NOT inbound AND status='sent' AND ${last10("recipient")}=$1
    ORDER BY created_at DESC LIMIT 1`, [digits]);
  const word = (p.Body ?? "").trim().toUpperCase();
  // Opting out applies to every company, because they all text from this number.
  if (["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT"].includes(word)) {
    await db.query(`UPDATE customers SET sms_ok=false WHERE ${last10("phone")}=$1`, [digits]);
  }
  if (!m) return;
  const got = await db.query(`INSERT INTO messages (company_id, customer_id, channel, recipient, body, status, inbound, external_id)
    VALUES ($1,$2,'sms',$3,$4,'received',true,$5) ON CONFLICT (external_id) DO NOTHING RETURNING (SELECT name FROM customers WHERE id=$2) AS name`, [m.company_id, m.customer_id, p.From, (p.Body ?? "").slice(0, 4000), p.MessageSid]);
  if (got.length) await track(db, m.company_id, null, `${got[0].name} sent a text`, `/customers/${m.customer_id}`, { alert: true });
}
