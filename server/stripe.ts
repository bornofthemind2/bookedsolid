import { createHmac, timingSafeEqual } from "node:crypto";
import type { Db, Row } from "./db.ts";
import { appUrl, HttpError, track } from "./lib.ts";
import { reviewAfterPayment } from "./messaging.ts";
import { money } from "../shared/core.ts";

/**
 * Stripe Connect. Each company links its own Stripe account and customers pay that
 * account directly; this app never holds the money or sees card numbers.
 */
export const stripeOn = () => !!process.env.STRIPE_SECRET_KEY;

async function stripe(method: string, path: string, params?: Record<string, string>, opts: { account?: string; key?: string } = {}) {
  const r = await fetch(`https://api.stripe.com/v1${path}`, {
    method, signal: AbortSignal.timeout(15_000),
    headers: {
      Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
      ...(opts.account ? { "Stripe-Account": opts.account } : {}),
      ...(opts.key ? { "Idempotency-Key": opts.key } : {}),
    },
    body: params ? new URLSearchParams(params) : undefined,
  });
  const j = (await r.json()) as any;
  if (!r.ok) {
    console.error("Stripe error:", path, r.status, j?.error?.code, j?.error?.message);
    throw new HttpError(502, "Stripe couldn't complete that request. Try again in a moment.");
  }
  return j;
}

export async function connectLink(db: Db, company: Row) {
  let account = company.stripe_account_id;
  if (!account) {
    account = (await stripe("POST", "/accounts", { type: "standard", "metadata[company_id]": company.id }, { key: `acct-${company.id}` })).id;
    await db.query("UPDATE companies SET stripe_account_id=$2 WHERE id=$1", [company.id, account]);
  }
  const back = `${appUrl()}/settings`;
  const link = await stripe("POST", "/account_links", { account, type: "account_onboarding", refresh_url: back, return_url: back });
  return link.url as string;
}

export async function refreshAccount(db: Db, company: Row) {
  if (!stripeOn() || !company.stripe_account_id || company.stripe_ready) return !!company.stripe_ready;
  const a = await stripe("GET", `/accounts/${company.stripe_account_id}`);
  if (a.charges_enabled) await db.query("UPDATE companies SET stripe_ready=true WHERE id=$1", [company.id]);
  return !!a.charges_enabled;
}

export async function checkout(company: Row, inv: Row, email: string) {
  const back = `${appUrl()}/i/${inv.token}`;
  const balance = inv.total - inv.paid;
  const session = await stripe("POST", "/checkout/sessions", {
    mode: "payment", success_url: `${back}?paid=1`, cancel_url: back,
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "usd",
    "line_items[0][price_data][unit_amount]": String(balance),
    "line_items[0][price_data][product_data][name]": `Invoice #${inv.number}: ${inv.title}`,
    "metadata[invoice_id]": inv.id,
    ...(email ? { customer_email: email } : {}),
  }, { account: company.stripe_account_id });
  return session.url as string;
}

export function verifySignature(raw: Buffer, header: string | undefined, secret: string, now = Date.now()) {
  const pairs = (header ?? "").split(",").map((p) => p.split("="));
  const t = pairs.find(([k]) => k === "t")?.[1];
  if (!t || Math.abs(now / 1000 - Number(t)) > 300) return false;
  const want = createHmac("sha256", secret).update(`${t}.`).update(raw).digest();
  return pairs.some(([k, v]) => {
    if (k !== "v1" || !v) return false;
    const got = Buffer.from(v, "hex");
    return got.length === want.length && timingSafeEqual(got, want);
  });
}

export async function handleEvent(db: Db, ev: any) {
  if (ev.type === "account.updated") {
    await db.query("UPDATE companies SET stripe_ready=$2 WHERE stripe_account_id=$1", [ev.account, !!ev.data.object.charges_enabled]);
  }
  if (ev.type === "checkout.session.completed" || ev.type === "checkout.session.async_payment_succeeded") {
    const o = ev.data.object;
    if (o.payment_status !== "paid" || !o.metadata?.invoice_id) return;
    await db.tx(async (q) => {
      // The account check stops one connected account from marking another's invoice paid.
      const [inv] = await q.query(
        `SELECT i.id, i.company_id, i.number FROM invoices i JOIN companies c ON c.id=i.company_id
         WHERE i.id::text=$1 AND c.stripe_account_id=$2 FOR UPDATE OF i`, [o.metadata.invoice_id, ev.account]);
      if (!inv) return;
      const added = await q.query(
        `INSERT INTO payments (company_id, invoice_id, amount, method, external_id) VALUES ($1,$2,$3,'online',$4)
         ON CONFLICT (external_id) DO NOTHING RETURNING id`, [inv.company_id, inv.id, o.amount_total, o.payment_intent ?? o.id]);
      if (!added.length) return;
      await q.query("UPDATE invoices SET paid = paid + $2 WHERE id=$1", [inv.id, o.amount_total]);
      await track(q, inv.company_id, null, `Invoice #${inv.number}: ${money(o.amount_total)} paid online`, `/invoices/${inv.id}`, { alert: true });
    });
    await reviewAfterPayment(db, o.metadata.invoice_id).catch((e) => console.error("Review request failed:", e));
  }
}
