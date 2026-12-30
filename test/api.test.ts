import { createHmac } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createApp } from "../server/app.ts";
import { openDb, type Db } from "../server/db.ts";
import { sendReminders } from "../server/messaging.ts";
import { guessColumns, parseCsv } from "../shared/csv.ts";
import { addMonths, calcTotals, dayIn, zoned } from "../shared/core.ts";

let db: Db;
let app: ReturnType<typeof createApp>;
type Agent = ReturnType<typeof request.agent>;
let owner: Agent, rival: Agent, tech: Agent;
let customer: any, address: any, techId: string;

const line = { name: "Repair", qty: 1, price: 10_000, cost: 2_500, taxable: true };
const slot = (n = 0) => ({ start_at: new Date(Date.now() + 86_400_000 + n * 3_600_000).toISOString(), end_at: new Date(Date.now() + 90_000_000 + n * 3_600_000).toISOString() });

async function signup(company: string, email: string) {
  const a = request.agent(app);
  await a.post("/api/signup").send({ company, name: "Pat Owner", email, password: "correct horse", timezone: "America/Chicago" }).expect(201);
  return a;
}
const newJob = async (extra = {}) =>
  (await owner.post("/api/jobs").send({ customer_id: customer.id, address_id: address.id, title: "Fix leak", items: [line], tech_ids: [techId], ...slot(), ...extra }).expect(201)).body;

beforeAll(async () => {
  db = await openDb(process.env.TEST_DATABASE_URL);
  app = createApp(db);
  const tag = Date.now();
  owner = await signup("Acme Plumbing", `a${tag}@example.com`);
  rival = await signup("Rival Plumbing", `b${tag}@example.com`);
  const me = (await owner.get("/api/me").expect(200)).body.company;
  await owner.patch("/api/company").send({ ...me, tax_bps: 1000 }).expect(200);
  customer = (await owner.post("/api/customers").send({ name: "Sam", email: "sam@example.com", address: { street: "1 Main St" } }).expect(201)).body;
  address = (await owner.get(`/api/customers/${customer.id}`)).body.addresses[0];
  const inv = (await owner.post("/api/team").send({ name: "Terry Tech", email: `t${tag}@example.com`, role: "tech" }).expect(201)).body;
  techId = inv.id;
  tech = request.agent(app);
  await tech.post(`/api/invites/${inv.invite_url.split("/").pop()}`).send({ password: "wrench wrench" }).expect(200);
});
afterAll(() => db.close());

test("totals spread a discount across taxable and untaxed lines", () => {
  const items = [{ ...line }, { ...line, taxable: false }];
  expect(calcTotals(items, 2_000, 1000)).toEqual({ subtotal: 20_000, discount: 2_000, tax: 900, total: 18_900 });
  expect(calcTotals([], 500, 1000).total).toBe(0);
});

test("time zones survive daylight saving and month ends clamp", () => {
  expect(zoned("2026-03-08", "09:00", "America/New_York").toISOString()).toBe("2026-03-08T13:00:00.000Z");
  expect(zoned("2026-01-08", "09:00", "America/New_York").toISOString()).toBe("2026-01-08T14:00:00.000Z");
  expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
});

test("customer import reads messy CSV, skips duplicates and stays in its company", async () => {
  const rows = parseCsv('\uFEFFFirst Name,Last_Name,Phone,Address\r\n"Ann ""Annie""",Lee,(555) 010-0150,"5 Oak St, Unit 2"\r\n,,,\n');
  expect(rows).toEqual([["First Name", "Last_Name", "Phone", "Address"], ['Ann "Annie"', "Lee", "(555) 010-0150", "5 Oak St, Unit 2"]]);
  expect(guessColumns(rows[0])).toMatchObject({ first: 0, last: 1, phone: 2, street: 3, email: -1 });
  const body = { rows: [{ name: "Ann Lee", phone: "(555) 010-0150", street: "5 Oak St" }, { name: "Ann again", phone: "+1 555-010-0150" }, { name: "Bad", email: "nope" }, { name: "" }] };
  expect((await rival.post("/api/customers/import").send(body).expect(200)).body).toEqual({ added: 1, skipped: 3 });
  expect((await rival.post("/api/customers/import").send(body)).body.added).toBe(0);
  const got = (await rival.get("/api/customers?q=Ann")).body;
  expect(got).toHaveLength(1);
  expect(got[0]).toMatchObject({ street: "5 Oak St", sms_ok: false });
  expect((await owner.get("/api/customers?q=Ann")).body).toEqual([]);
  await tech.post("/api/customers/import").send(body).expect(403);
  expect((await rival.get("/api/setup")).body).toMatchObject({ customers: true, team: false, paid: false });
});

test("login is required, and form posts are refused", async () => {
  await request(app).get("/api/customers").expect(401);
  await owner.post("/api/logout").type("form").send("a=1").expect(415);
});

test("one company can't read, change or reference another's records", async () => {
  const j = await newJob();
  await rival.get(`/api/jobs/${j.id}`).expect(404);
  await rival.get(`/api/customers/${customer.id}`).expect(404);
  await rival.post(`/api/jobs/${j.id}/status`).send({ status: "completed" }).expect(404);
  await rival.post("/api/jobs").send({ customer_id: customer.id, title: "Steal" }).expect(400);
  const mine = (await rival.post("/api/customers").send({ name: "R" })).body;
  await rival.post("/api/jobs").send({ customer_id: mine.id, address_id: address.id, title: "X" }).expect(400);
  await rival.post("/api/jobs").send({ customer_id: mine.id, title: "X", tech_ids: [techId] }).expect(400);
  expect((await rival.get("/api/jobs")).body).toEqual([]);
});

test("techs see only their own jobs, no costs, and no office pages", async () => {
  const mine = await newJob({ checklist: [{ text: "Shut off water", done: false }] });
  const other = await newJob({ tech_ids: [] });
  const got = (await tech.get(`/api/jobs/${mine.id}`).expect(200)).body;
  expect(got.items[0].cost).toBeUndefined();
  await tech.get(`/api/jobs/${other.id}`).expect(404);
  for (const p of ["customers", "invoices", "reports", "estimates", "bookings"]) await tech.get(`/api/${p}`).expect(403);
  await tech.post(`/api/jobs/${mine.id}/checklist`).send({ index: 0, text: "Shut off water", done: true }).expect(200);
  await tech.post(`/api/jobs/${mine.id}/checklist`).send({ index: 0, text: "Stale", done: true }).expect(409);
  await tech.post(`/api/jobs/${mine.id}/status`).send({ status: "canceled" }).expect(403);
  await tech.post(`/api/jobs/${mine.id}/status`).send({ status: "in_progress" }).expect(200);
  await tech.post(`/api/jobs/${mine.id}/status`).send({ status: "completed" }).expect(200);
  await tech.post(`/api/jobs/${mine.id}/status`).send({ status: "en_route" }).expect(409);
});

test("job to invoice to payment, without double billing or overpaying", async () => {
  const j = await newJob();
  expect(j.total).toBe(11_000);
  const [a, b] = await Promise.all([owner.post(`/api/jobs/${j.id}/invoice`).send({}), owner.post(`/api/jobs/${j.id}/invoice`).send({})]);
  expect(a.body.id).toBe(b.body.id);
  const url = `/api/invoices/${a.body.id}`;
  const draft = (await owner.get(url)).body;
  await request(app).get(`/api/public/invoices/${draft.token}`).expect(404);
  const sent = (await owner.post(`${url}/send`).send({}).expect(200)).body;
  expect(sent.message.status).toBe("not_configured"); // never claims delivery without a provider
  const pub = (await request(app).get(`/api/public/invoices/${draft.token}`).expect(200)).body;
  expect(pub.items[0].cost).toBeUndefined();
  expect(pub.can_pay).toBe(false);
  await owner.post(`${url}/payments`).send({ amount: 5_000, method: "check" }).expect(201);
  await owner.post(`${url}/payments`).send({ amount: 6_001, method: "cash" }).expect(400);
  await owner.post(`${url}/void`).send({}).expect(409);
  await owner.post(`${url}/payments`).send({ amount: 6_000, method: "cash" }).expect(201);
  expect((await owner.get(url)).body.paid).toBe(11_000);
});

test("customer picks an estimate option, signs, and it becomes one job", async () => {
  const body = { customer_id: customer.id, title: "Water heater", options: [{ name: "Good", items: [line] }, { name: "Best", items: [{ ...line, price: 30_000 }] }] };
  const e = (await owner.post("/api/estimates").send(body).expect(201)).body;
  await owner.post(`/api/estimates/${e.id}/job`).send({}).expect(409);
  await owner.post(`/api/estimates/${e.id}/send`).send({}).expect(200);
  const tok = (await owner.get(`/api/estimates/${e.id}`)).body.token;
  const pub = (await request(app).get(`/api/public/estimates/${tok}`).expect(200)).body;
  expect(JSON.stringify(pub)).not.toContain('"cost"');
  const sign = (option: number, total: number) => request(app).post(`/api/public/estimates/${tok}`).send({ decision: "approved", signed_name: "Sam", option, total, consent: true });
  await sign(1, 1).expect(409); // price differs from what was shown
  await sign(1, 33_000).expect(200);
  await sign(0, 11_000).expect(409);
  await owner.put(`/api/estimates/${e.id}`).send(body).expect(409);
  const j1 = (await owner.post(`/api/estimates/${e.id}/job`).send({}).expect(201)).body;
  const j2 = (await owner.post(`/api/estimates/${e.id}/job`).send({})).body;
  expect(j1.id).toBe(j2.id);
  expect((await owner.get(`/api/jobs/${j1.id}`)).body.total).toBe(33_000);
});

test("online booking turns into a scheduled job and reuses the customer", async () => {
  const slug = (await owner.get("/api/me")).body.company.slug;
  const day = dayIn(new Date(Date.now() + 5 * 86_400_000), "America/Chicago");
  const b = { name: "Sam", email: "SAM@example.com", phone: "555-0100", street: "1 Main St", city: "Austin", state: "TX", zip: "78701", preferred_on: day, time_window: "afternoon" };
  await request(app).post(`/api/public/book/${slug}`).send({ ...b, preferred_on: "2020-01-01" }).expect(400);
  await request(app).post(`/api/public/book/${slug}`).send(b).expect(201);
  const r = (await owner.get("/api/bookings")).body[0];
  await rival.post(`/api/bookings/${r.id}/convert`).send({}).expect(404);
  const { id } = (await owner.post(`/api/bookings/${r.id}/convert`).send({}).expect(201)).body;
  const j = (await owner.get(`/api/jobs/${id}`)).body;
  expect(j.customer_id).toBe(customer.id);
  expect(j.start_at).toBe(zoned(day, "13:00", "America/Chicago").toISOString());
  await owner.post(`/api/bookings/${r.id}/convert`).send({}).expect(404);
});

test("a service plan visit is created once and moves the due date on", async () => {
  const p = (await owner.post("/api/plans").send({ customer_id: customer.id, name: "Tune-up", interval_months: 6, items: [line], next_due: "2026-08-31" }).expect(201)).body;
  await owner.post(`/api/plans/${p.id}/visit`).send({ next_due: "2026-08-31" }).expect(201);
  await owner.post(`/api/plans/${p.id}/visit`).send({ next_due: "2026-08-31" }).expect(409);
  expect((await owner.get("/api/plans")).body.find((x: any) => x.id === p.id).next_due).toBe("2027-02-28");
});

test("tomorrow's reminders go out once", async () => {
  const now = zoned("2030-05-06", "10:00", "America/Chicago");
  await newJob({ start_at: zoned("2030-05-07", "09:00", "America/Chicago").toISOString(), end_at: zoned("2030-05-07", "10:00", "America/Chicago").toISOString() });
  expect(await sendReminders(db, now)).toBe(1);
  expect(await sendReminders(db, now)).toBe(0);
});

test("Stripe webhooks need a valid signature, the right account, and count once", async () => {
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  const j = await newJob();
  const i = (await owner.post(`/api/jobs/${j.id}/invoice`).send({})).body;
  await owner.post(`/api/invoices/${i.id}/send`).send({});
  const acct = `acct_${i.id}`;
  await db.query("UPDATE companies SET stripe_account_id=$2 WHERE id=$1", [j.company_id, acct]);
  const post = (account: string, secret = "whsec_test") => {
    const raw = JSON.stringify({ type: "checkout.session.completed", account, data: { object: { payment_status: "paid", amount_total: 11_000, payment_intent: `pi_${i.id}`, metadata: { invoice_id: i.id } } } });
    const t = Math.floor(Date.now() / 1000);
    const v1 = createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex");
    return request(app).post("/api/stripe/webhook").set("stripe-signature", `t=${t},v1=${v1}`).type("application/json").send(raw);
  };
  await post(acct, "nope").expect(400);
  await post("acct_other").expect(200);
  expect((await owner.get(`/api/invoices/${i.id}`)).body.paid).toBe(0);
  await post(acct).expect(200);
  await post(acct).expect(200);
  expect((await owner.get(`/api/invoices/${i.id}`)).body.paid).toBe(11_000);
});

test("replies reach the right inbox, STOP ends texting, and forged ones are refused", async () => {
  process.env.TWILIO_AUTH_TOKEN = "tw"; process.env.APP_URL = "https://app.test";
  const c = (await owner.post("/api/customers").send({ name: "Texter", phone: "(555) 010-0199", sms_ok: true })).body;
  await db.query("INSERT INTO messages (company_id,customer_id,channel,recipient,body,status) VALUES ($1,$2,'sms',$3,'hi','sent')", [c.company_id, c.id, c.phone]);
  const post = (p: Record<string, string>, key = "tw") => request(app).post("/api/twilio/sms").type("form").send(p)
    .set("x-twilio-signature", createHmac("sha1", key).update("https://app.test/api/twilio/sms" + Object.keys(p).sort().map((k) => k + p[k]).join("")).digest("base64"));
  const p = { From: "+15550100199", Body: "Running late", MessageSid: `SM${c.id}` };
  await post(p, "wrong").expect(400);
  await post(p).expect(200); await post(p).expect(200);
  expect((await owner.get("/api/inbox")).body[0]).toMatchObject({ customer_id: c.id, unread: 1, body: "Running late" });
  expect((await rival.get("/api/inbox")).body).toEqual([]);
  await owner.post(`/api/customers/${c.id}/read`).send({}).expect(200);
  expect((await owner.get("/api/me")).body.unread).toBe(0);
  await post({ ...p, Body: "Stop", MessageSid: `SM2${c.id}` }).expect(200);
  expect((await owner.get(`/api/customers/${c.id}`)).body.sms_ok).toBe(false);
  delete process.env.TWILIO_AUTH_TOKEN; delete process.env.APP_URL;
});

test("a finished job can be rated once", async () => {
  const j = await newJob({ items: [], tech_ids: [] });
  await owner.post(`/api/jobs/${j.id}/status`).send({ status: "completed", notify: true }).expect(200);
  const [{ review_token }] = await db.query("SELECT review_token FROM jobs WHERE id=$1", [j.id]);
  await request(app).post(`/api/public/reviews/${review_token}`).send({ rating: 6 }).expect(400);
  await request(app).post(`/api/public/reviews/${review_token}`).send({ rating: 5, review: "Great" }).expect(200);
  await request(app).post(`/api/public/reviews/${review_token}`).send({ rating: 1 }).expect(404);
  expect((await owner.get("/api/reviews")).body[0].rating).toBe(5);
});

test("reports add up and removed team members are locked out", async () => {
  const r = (await owner.get("/api/reports").expect(200)).body;
  expect(r.months).toHaveLength(12);
  expect(r.collected).toBe(22_000);
  expect(r.jobs.completed).toBe(2);
  expect(r.jobs.cost).toBe(2_500);
  expect(r.team[0].revenue).toBe(10_000);
  await owner.patch(`/api/team/${techId}`).send({ name: "Terry", phone: "", role: "tech", active: false }).expect(200);
  await tech.get("/api/me").expect(401);
});
