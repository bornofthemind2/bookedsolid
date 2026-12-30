import { createHmac, timingSafeEqual } from "node:crypto";
import type { Db, Row } from "./db.ts";
import { appUrl, sha, token } from "./lib.ts";
import { addDays, dayIn, fmtDay, fmtTime, money } from "../shared/core.ts";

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
  return r.ok ? { status: "sent" } : { status: "failed", error: `Provider returned ${r.status}` };
}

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

export async function jobNotice(db: Db, jobId: string, kind: "scheduled" | "en_route" | "reminder" | "completed") {
  const [j] = await db.query("SELECT * FROM jobs WHERE id=$1", [jobId]);
  if (!j) return null;
  const [company] = await db.query("SELECT * FROM companies WHERE id=$1", [j.company_id]);
  const [customer] = await db.query("SELECT * FROM customers WHERE id=$1", [j.customer_id]);
  const techs = await db.query(
    "SELECT u.name FROM job_techs t JOIN users u ON u.id=t.user_id WHERE t.job_id=$1 ORDER BY u.name", [jobId]);
  const who = techs.map((t) => t.name.split(" ")[0]).join(" and ") || "Our technician";
  const when = j.start_at ? `${fmtDay(dayIn(j.start_at, company.timezone))} at ${fmtTime(j.start_at, company.timezone)}` : "";
  const call = company.phone ? ` Questions? Call ${company.phone}.` : "";
  let review = "";
  if (kind === "completed") {
    const [r] = await db.query("UPDATE jobs SET review_token=COALESCE(review_token,$2) WHERE id=$1 RETURNING review_token", [jobId, token()]);
    review = ` How did we do? ${appUrl()}/r/${r.review_token}`;
  }
  const t = {
    scheduled: ["Your appointment is scheduled", `${company.name}: you're on our schedule for ${j.title}, ${when}.${call}`],
    reminder: ["Reminder: upcoming appointment", `${company.name}: a reminder that we'll see you ${when} for ${j.title}.${call}`],
    en_route: ["We're on our way", `${company.name}: ${who} is heading to you now for ${j.title}.${call}`],
    completed: ["Thanks for having us", `${company.name}: ${j.title} is finished. Thank you!${review}`],
  }[kind];
  return notify(db, { company, customer, jobId, subject: t[0], body: t[1] });
}

export async function docNotice(db: Db, kind: "estimate" | "invoice", doc: Row) {
  const [company] = await db.query("SELECT * FROM companies WHERE id=$1", [doc.company_id]);
  const [customer] = await db.query("SELECT * FROM customers WHERE id=$1", [doc.customer_id]);
  const link = `${appUrl()}/${kind === "estimate" ? "e" : "i"}/${doc.token}`;
  const body = kind === "estimate"
    ? `${company.name} sent you an estimate for ${doc.title}${doc.options.length > 1 ? ` with ${doc.options.length} options to choose from` : `: ${money(doc.total)}`}. Review and approve it here: ${link}`
    : `${company.name} sent you an invoice for ${doc.title}. Balance: ${money(doc.total - doc.paid)}, due ${fmtDay(doc.due_on)}. View it here: ${link}`;
  const subject = `${kind === "estimate" ? "Estimate" : "Invoice"} #${doc.number} from ${company.name}`;
  // Documents go by email when there is one, since people file them.
  return customer.email
    ? send(db, { company, customer, jobId: doc.job_id, channel: "email", subject, body })
    : notify(db, { company, customer, jobId: doc.job_id, subject, body });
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
  if (m) await db.query(`INSERT INTO messages (company_id, customer_id, channel, recipient, body, status, inbound, external_id)
    VALUES ($1,$2,'sms',$3,$4,'received',true,$5) ON CONFLICT (external_id) DO NOTHING`, [m.company_id, m.customer_id, p.From, (p.Body ?? "").slice(0, 4000), p.MessageSid]);
}
