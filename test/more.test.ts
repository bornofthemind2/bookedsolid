import request from "supertest";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { createApp } from "../server/app.ts";
import { openDb, type Db } from "../server/db.ts";
import { addDays, addMonths, dayIn, fillTemplate, goalPace, openSlots, rangeDays, timeIn, whenText, zoned } from "../shared/core.ts";

let db: Db; let app: ReturnType<typeof createApp>;
type Agent = ReturnType<typeof request.agent>;
let owner: Agent, rival: Agent, tech: Agent, techId: string, rivalId: string, slug: string, customer: any;
const TZ = "America/Chicago", line = { name: "Repair", qty: 1, price: 10_000, cost: 2_500, taxable: true };
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const today = () => dayIn(new Date(), TZ);
const soon = (n = 1, h = "09:00", h2 = "11:00") => ({ start_at: zoned(addDays(today(), n), h, TZ).toISOString(), end_at: zoned(addDays(today(), n), h2, TZ).toISOString() });
const post = async (a: Agent, p: string, b: object = {}, code = 201) => (await a.post(`/api${p}`).send(b).expect(code)).body;
const get = async (a: Agent, p: string, code = 200) => (await a.get(`/api${p}`).expect(code)).body;
const newJob = (extra = {}) => post(owner, "/jobs", { customer_id: customer.id, title: "Fix leak", items: [line], tech_ids: [techId], ...soon(), ...extra });

beforeAll(async () => {
  db = await openDb(process.env.TEST_DATABASE_URL); app = createApp(db); const tag = Date.now();
  const signup = async (company: string, email: string) => { const a = request.agent(app); await a.post("/api/signup").send({ company, name: "Pat Owner", email, password: "correct horse", timezone: TZ }).expect(201); return a; };
  owner = await signup("Northside Heating", `n${tag}@example.com`); rival = await signup("Rival Heating", `r${tag}@example.com`);
  const me = (await get(owner, "/me")).company; slug = me.slug; rivalId = (await get(rival, "/me")).user.id;
  await owner.patch("/api/company").send({ ...me, tax_bps: 1000, phone: "555-0100" }).expect(200);
  await owner.patch("/api/company/options").send({ work_days: [0, 1, 2, 3, 4, 5, 6] }).expect(200);
  const inv = await post(owner, "/team", { name: "Terry Tech", email: `tt${tag}@example.com`, role: "tech" }); techId = inv.id;
  tech = request.agent(app); await tech.post(`/api/invites/${inv.invite_url.split("/").pop()}`).send({ password: "wrench wrench" }).expect(200);
  customer = await post(owner, "/customers", { name: "Sam Lee", email: "sam@example.com", tags: ["VIP", "vip"], address: { street: "1 Main St", access_notes: "gate 4411" } });
});
afterAll(() => db.close());

test("message wording, arrival windows, ranges and goal pace", () => {
  expect(fillTemplate("{company}: {when}.  {call} {nope}", { company: "Acme", when: "Tue" })).toBe("Acme: Tue. {nope}");
  const at = zoned("2026-01-06", "09:00", TZ);
  expect(whenText(at, 60, TZ)).toBe("Tue, Jan 6 between 9:00 AM and 10:00 AM");
  expect(whenText(at, -1, TZ)).toBe("Tue, Jan 6, any time");
  expect(rangeDays("week", "2026-01-07")).toEqual(["2026-01-07", "2026-01-11"]);
  expect(rangeDays("next_week", "2026-01-11")).toEqual(["2026-01-12", "2026-01-18"]);
  expect(rangeDays("next_month", "2026-01-31")).toEqual(["2026-02-01", "2026-02-28"]);
  const g = goalPace(36_500, 10_000, "2026-04-10"); // day 100 of 365
  expect(g).toMatchObject({ expected: 10_000, ahead: 0, left: 26_500, perWeek: 700 });
});

test("openings skip busy people, closed days and hours, and hold across daylight saving", () => {
  const base = { minutes: 120, tz: TZ, open: 8, close: 12, workDays: [1, 2, 3, 4, 5], after: 0 };
  const mon = "2026-03-09", at = (h: string) => zoned(mon, h, TZ).getTime(); // the day after the clocks change
  const both = openSlots({ ...base, first: "2026-03-08", last: mon, crews: [["a"], ["b"]], busy: [{ id: "a", from: at("08:00"), to: at("10:00") }] });
  expect(both.map((s) => [timeIn(new Date(s.start), TZ), s.crew[0]])).toEqual([["08:00", "b"], ["10:00", "a"]]);
  const crew = openSlots({ ...base, first: mon, last: mon, crews: [["a", "b"]], busy: [{ id: "a", from: at("09:00"), to: at("09:30") }, { id: "b", from: at("11:45"), to: at("12:00") }] });
  expect(crew.map((s) => timeIn(new Date(s.start), TZ))).toEqual(["09:30"]);
});

test("a database from the first release upgrades with its data", async () => {
  if (process.env.TEST_DATABASE_URL) return; // needs a throwaway database
  const { PGlite } = await import("@electric-sql/pglite"); const { readFileSync, mkdtempSync, rmSync } = await import("node:fs"); const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(`${tmpdir()}/bs-`);
  const old = new PGlite(dir); await old.exec(readFileSync(new URL("./first-release.sql", import.meta.url), "utf8"));
  await old.exec(`INSERT INTO companies (id,name,slug) VALUES ('00000000-0000-4000-8000-000000000001','Old Co','old');
    INSERT INTO customers (id,company_id,name) VALUES ('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001','Kept');
    INSERT INTO jobs (id,company_id,number,customer_id,title) VALUES ('00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000001',1,'00000000-0000-4000-8000-000000000002','Old job');
    INSERT INTO invoices (company_id,number,customer_id,job_id,title,due_on,token) VALUES ('00000000-0000-4000-8000-000000000001',1,'00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000003','x','2026-01-01','t');`);
  await old.close();
  for (let n = 0; n < 2; n++) { // twice, because it runs on every start
    const up = await openDb(undefined, dir);
    expect(await up.query("SELECT name, tags, portal_token FROM customers")).toEqual([{ name: "Kept", tags: [], portal_token: null }]);
    expect((await up.query("SELECT part FROM invoices"))[0].part).toBe(false);
    await up.close();
  }
  rmSync(dir, { recursive: true });
}, 60_000);

test("nothing new leaks between companies or down to technicians", async () => {
  const j = await newJob(); const other = await newJob({ tech_ids: [], title: "Secret job" });
  const lead = await post(owner, "/leads", { name: "Lee Lead" }), task = await post(owner, "/tasks", { title: "Order part" });
  const ev = await post(owner, "/events", { title: "Meeting", ...soon(2), user_ids: [] }), list = await post(owner, "/checklists", { name: "Safety", steps: [{ text: "Gloves" }] });
  const ph = await post(owner, `/jobs/${j.id}/photos`, { data: PNG }), hidden = await post(owner, `/jobs/${other.id}/photos`, { data: PNG });
  await rival.put(`/api/leads/${lead.id}`).send({ name: "x" }).expect(404); await rival.post(`/api/leads/${lead.id}/customer`).send({}).expect(404);
  await rival.put(`/api/tasks/${task.id}`).send({ title: "x" }).expect(404); await rival.delete(`/api/tasks/${task.id}`).send({}).expect(404);
  await rival.delete(`/api/events/${ev.id}`).send({}).expect(404); await rival.delete(`/api/checklists/${list.id}`).send({}).expect(404);
  await rival.get(`/api/photos/${ph.id}`).expect(404); await rival.delete(`/api/photos/${ph.id}`).send({}).expect(404);
  await rival.post(`/api/customers/${customer.id}/portal`).send({}).expect(404); await rival.post("/api/time/in").send({ job_id: j.id }).expect(404);
  await rival.post("/api/events").send({ title: "x", ...soon(), user_ids: [techId] }).expect(400);
  await rival.post("/api/tasks").send({ title: "x", assignee_id: techId }).expect(400); await rival.post("/api/tasks").send({ title: "x", job_id: j.id }).expect(400);
  await rival.post("/api/time").send({ user_id: techId, start_at: new Date(Date.now() - 7_200_000).toISOString(), end_at: new Date(Date.now() - 3_600_000).toISOString() }).expect(404);
  const e = await post(rival, "/customers", { name: "R" });
  await rival.post("/api/estimates").send({ customer_id: e.id, title: "x", options: [{ name: "A", items: [line], photo_id: ph.id }] }).expect(400);
  expect(await get(rival, "/search?q=Sam")).toEqual([]);
  expect(JSON.stringify(await get(rival, "/activity"))).not.toContain("Fix leak");

  for (const p of ["/leads", "/team/now", `/money?from=${today()}&to=${today()}`, `/insights?from=${today()}&to=${today()}`, "/tags", "/openings?range=week&minutes=60"]) await tech.get(`/api${p}`).expect(403);
  await tech.patch("/api/company/options").send({ goal: 1 }).expect(403); await tech.post("/api/events").send({}).expect(403);
  await tech.get(`/api/photos/${ph.id}`).expect(200); await tech.get(`/api/photos/${hidden.id}`).expect(404); await tech.delete(`/api/photos/${ph.id}`).send({}).expect(404);
  await tech.post("/api/time/in").send({ job_id: other.id }).expect(404); await tech.post("/api/expenses").send({ amount: 500, spent_on: today(), job_id: other.id }).expect(404); await tech.post("/api/expenses").send({ amount: 500, spent_on: today() }).expect(404);
  expect((await get(tech, "/tasks")).map((t: any) => t.title)).toEqual([]); await tech.put(`/api/tasks/${task.id}`).send({ title: "x" }).expect(404); await tech.post("/api/tasks").send({ title: "x", job_id: other.id }).expect(404);
  const act = await get(tech, "/activity"); expect(act.feed).toEqual([]); expect(act.alerts.map((a: any) => a.text)).toContain("You're assigned to Fix leak"); expect(JSON.stringify(act)).not.toContain("Secret");
  expect((await get(tech, "/search?q=job")).length).toBe(0); expect((await get(tech, "/me")).company.goal).toBeUndefined();
});

test("a required step holds a job open, and the office can override on the record", async () => {
  const j = await newJob({ checklist: [{ text: "Gas test", required: true }, { text: "Sweep" }] });
  await tech.post(`/api/jobs/${j.id}/status`).send({ status: "in_progress" }).expect(200);
  expect((await tech.post(`/api/jobs/${j.id}/status`).send({ status: "completed", skip_required: true }).expect(409)).body.error).toContain("Gas test");
  await tech.post(`/api/jobs/${j.id}/checklist`).send({ index: 0, text: "Gas test", done: true }).expect(200);
  await tech.post(`/api/jobs/${j.id}/status`).send({ status: "completed" }).expect(200);
  const k = await newJob({ checklist: [{ text: "Gas test", required: true }] });
  await post(owner, `/jobs/${k.id}/status`, { status: "completed" }, 409); await post(owner, `/jobs/${k.id}/status`, { status: "completed", skip_required: true }, 200);
  expect(JSON.stringify((await get(owner, `/jobs/${k.id}`)).events)).toContain("Finished without required steps");
});

test("repeating jobs keep their clock time", async () => {
  await post(owner, "/jobs", { customer_id: customer.id, title: "Weekly clean", start_at: zoned("2030-03-04", "09:00", TZ).toISOString(), end_at: zoned("2030-03-04", "10:00", TZ).toISOString(), repeat: { unit: "week", every: 1, times: 3 } });
  const got = (await get(owner, "/jobs?q=Weekly")).map((j: any) => `${dayIn(j.start_at, TZ)} ${timeIn(j.start_at, TZ)}`).sort();
  expect(got).toEqual(["2030-03-04 09:00", "2030-03-11 09:00", "2030-03-18 09:00"]);
  await post(owner, "/jobs", { customer_id: customer.id, title: "No date", repeat: { unit: "week", every: 1, times: 3 } }, 400);
});

test("part invoices plus the final one add up to the job, to the cent", async () => {
  const j = await newJob({ items: [{ ...line, price: 33_333 }, { ...line, price: 5_001, taxable: false }], discount: 1_234 });
  const a = await post(owner, `/jobs/${j.id}/invoice`, { percent: 30 }), b = await post(owner, `/jobs/${j.id}/invoice`, { percent: 25 });
  await post(owner, `/jobs/${j.id}/invoice`, { percent: 50 }, 400);
  const [c, d] = await Promise.all([post(owner, `/jobs/${j.id}/invoice`), post(owner, `/jobs/${j.id}/invoice`)]); expect(c.id).toBe(d.id);
  const all = await Promise.all([a, b, c].map((x) => get(owner, `/invoices/${x.id}`)));
  expect(all.reduce((n, x) => n + x.total, 0)).toBe(j.total);
  for (const x of all) { expect(x.subtotal - x.discount + x.tax).toBe(x.total); expect(x.items.reduce((n: number, i: any) => n + i.qty * i.price, 0)).toBe(x.subtotal); }
  await post(owner, `/jobs/${j.id}/invoice`, { percent: 10 }, 409);
});

test("time clock: one open entry, switching jobs, corrections and overlaps", async () => {
  const j = await newJob();
  await post(tech, "/time/in", {}, 200); await post(tech, "/time/in", { job_id: j.id }, 200); await post(tech, "/time/in", { job_id: j.id }, 200);
  const range = `from=${new Date(Date.now() - 86_400_000).toISOString()}&to=${new Date(Date.now() + 60_000).toISOString()}`;
  let mine = await get(tech, `/time?${range}`); expect(mine).toHaveLength(2); expect(mine[1].end_at).toBe(mine[0].start_at);
  expect((await get(owner, "/team/now"))[0]).toMatchObject({ name: "Terry Tech" }); expect((await get(tech, "/me")).clock.job_title).toBe("Fix leak");
  await post(tech, "/time/out", {}, 200); expect((await get(tech, "/me")).clock).toBeNull();
  const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  await tech.post("/api/time").send({ user_id: techId, start_at: ago(5), end_at: ago(4) }).expect(403);
  await post(owner, "/time", { user_id: techId, start_at: ago(5), end_at: ago(4) }); await post(owner, "/time", { user_id: techId, start_at: ago(4.5), end_at: ago(3) }, 409);
  await post(owner, "/time", { user_id: techId, start_at: ago(3), end_at: ago(-2) }, 400);
  mine = await get(tech, `/time?${range}`); const e = mine.find((x: any) => x.edited);
  await owner.put(`/api/time/${e.id}`).send({ user_id: techId, start_at: ago(5), end_at: ago(4.2) }).expect(200); await tech.delete(`/api/time/${e.id}`).send({}).expect(403);
});

test("photos are checked by content, not by claim", async () => {
  const j = await newJob();
  await post(tech, `/jobs/${j.id}/photos`, { data: Buffer.from("<svg onload=alert(1)></svg> padding").toString("base64") }, 400);
  await post(tech, `/jobs/${j.id}/photos`, { data: Buffer.concat([Buffer.from("ffd8ff", "hex"), Buffer.alloc(710_000)]).toString("base64") }, 400);
  const p = await post(tech, `/jobs/${j.id}/photos`, { data: PNG, label: "before" });
  const r = await tech.get(`/api/photos/${p.id}`).expect(200); expect(r.headers["content-type"]).toBe("image/png"); expect(r.body.length).toBe(Buffer.from(PNG, "base64").length);
  await tech.delete(`/api/photos/${p.id}`).send({}).expect(200);
});

test("estimates carry option photos, drawn signatures and the company's display choices", async () => {
  const ph = await post(owner, "/photos", { data: PNG }), loose = await post(owner, "/photos", { data: PNG });
  const addr = (await get(owner, `/customers/${customer.id}`)).addresses[0];
  const e = await post(owner, "/estimates", { customer_id: customer.id, address_id: addr.id, title: "New furnace", options: [{ name: "Good", description: "Quiet", photo_id: ph.id, items: [line] }] });
  const r = await post(owner, `/estimates/${e.id}/send`, { quiet: true }, 200); expect(r.message).toBeNull(); const tok = r.url.split("/").pop(), url = `/api/public/estimates/${tok}`;
  const pub = (await request(app).get(url).expect(200)).body; expect(pub.address.street).toBe("1 Main St"); expect(JSON.stringify(pub)).not.toContain("4411"); expect(pub.options[0]).toMatchObject({ description: "Quiet", photo: `${url}/photos/${ph.id}` });
  await request(app).get(pub.options[0].photo).expect(200); await request(app).get(`${url}/photos/${loose.id}`).expect(404);
  await owner.patch("/api/company/options").send({ doc_options: { estimate_layout: "side", estimate_address: false } }).expect(200);
  expect((await request(app).get(url)).body).toMatchObject({ layout: "side", address: null });
  const sign = { decision: "approved", signed_name: "Sam", option: 0, total: 11_000, consent: true };
  await request(app).post(url).send({ ...sign, consent: false }).expect(400); await request(app).post(url).send({ ...sign, signature: "javascript:alert(1)" }).expect(400);
  await request(app).post(url).send({ ...sign, signature: `data:image/png;base64,${PNG}` }).expect(200);
  const e2 = await post(owner, "/estimates", { customer_id: customer.id, title: "By phone", options: [{ name: "A", items: [line] }] }); await post(owner, `/estimates/${e2.id}/decide`, { decision: "approved" }, 200);
  expect((await get(owner, `/estimates/${e2.id}`)).signed_name).toContain("not signed");
  expect((await get(owner, "/activity")).alerts.map((a: any) => a.text).join()).toContain("approved by Sam");
});

test("messages follow the company's wording, switches and review timing", async () => {
  await owner.patch("/api/company/options").send({ templates: { en_route: { on: false, text: "" }, scheduled: { on: true, text: "Hi {customer}, see you {when}" } }, review_when: "paid" }).expect(200);
  const j = await newJob({ notify: true, arrival_minutes: 120 }); expect(j.message.body).toMatch(/^Hi Sam, see you .* between 9:00 AM and 11:00 AM$/);
  expect((await post(owner, `/jobs/${j.id}/status`, { status: "en_route", notify: true }, 200)).message).toEqual({ status: "off" });
  await post(owner, `/jobs/${j.id}/status`, { status: "in_progress" }, 200); expect((await post(owner, `/jobs/${j.id}/status`, { status: "completed", notify: true }, 200)).message.body).not.toContain("/r/");
  const i = await post(owner, `/jobs/${j.id}/invoice`), asks = async () => (await get(owner, `/jobs/${j.id}`)).messages.filter((m: any) => m.body.includes("/r/")).length;
  await post(owner, `/invoices/${i.id}/payments`, { amount: 1_000, method: "cash" }); expect(await asks()).toBe(0);
  expect((await post(owner, `/invoices/${i.id}/payments`, { amount: 10_000, method: "cash", receipt: true })).message.body).toContain("$100.00"); expect(await asks()).toBe(1);
  await owner.patch("/api/company/options").send({ review_when: "finished", review_skip_tag: "VIP", templates: {} }).expect(200);
  const k = await newJob(); expect((await post(owner, `/jobs/${k.id}/status`, { status: "completed", notify: true }, 200)).message.body).not.toContain("/r/");
  await owner.patch("/api/company/options").send({ goal: -1 }).expect(400); await owner.patch("/api/company/options").send({ templates: { hack: { on: true, text: "" } } }).expect(400);
});

test("instant booking offers only real openings and never sells one twice", async () => {
  const svc = await post(owner, "/catalog", { kind: "service", name: "Tune-up", price: 9_900, bookable: true, duration_minutes: 120 });
  const day = addDays(today(), 12), q = `/api/public/book/${slug}/slots?day=${day}&catalog_id=${svc.id}`;
  expect((await request(app).get(q).expect(200)).body).toEqual([]); // off until the company turns it on
  await owner.patch("/api/company/options").send({ booking_mode: "instant" }).expect(200);
  await post(owner, "/events", { title: "Class", ...soon(12, "08:00", "12:00"), user_ids: [techId] });
  const open = (await request(app).get(q)).body; expect(timeIn(open[0], TZ)).toBe("12:00");
  const b = { name: "Robin", email: "SAM@example.com", phone: "555", street: "9 Elm", city: "A", state: "B", zip: "1", catalog_id: svc.id, preferred_on: day, start_at: open[0], photos: [PNG] };
  const two = await Promise.all([1, 2].map(() => request(app).post(`/api/public/book/${slug}`).send(b))); expect(two.map((r) => r.status).sort()).toEqual([201, 409]);
  await request(app).post(`/api/public/book/${slug}`).send({ ...b, start_at: zoned(day, "03:00", TZ).toISOString() }).expect(409);
  const r = (await get(owner, "/bookings"))[0]; expect(r.status).toBe("converted"); const j = await get(owner, `/jobs/${r.job_id}`);
  expect(j).toMatchObject({ title: "Tune-up", techs: [{ id: techId }] }); expect(j.photos).toHaveLength(1); expect(j.customer_id).not.toBe(customer.id); // a typed email never reaches someone else's record
  await owner.patch("/api/company/options").send({ booking_mode: "request" }).expect(200);
});

test("leads arrive from the public form, get a reply logged, and become one customer", async () => {
  await request(app).post(`/api/public/lead/${slug}`).send({ name: "Nia", notes: "Help" }).expect(400);
  await request(app).post(`/api/public/lead/${slug}`).send({ name: "Nia Cole", email: "nia@example.com", notes: "New boiler" }).expect(201);
  await new Promise((r) => setTimeout(r, 200));
  const l = (await get(owner, "/leads")).find((x: any) => x.name === "Nia Cole"); expect(l).toMatchObject({ stage: "new", source: "Website form", reply_status: "not_configured" });
  expect((await get(owner, "/me")).new_leads).toBeGreaterThan(0);
  const a = await post(owner, `/leads/${l.id}/customer`, {}, 200), b = await post(owner, `/leads/${l.id}/customer`, {}, 200); expect(a.id).toBe(b.id);
  await post(owner, `/leads/${l.id}/stage`, { stage: "won" }, 200); await post(owner, `/leads/${l.id}/stage`, { stage: "sold" }, 400);
});

test("the customer page shows sent documents only", async () => {
  const c = await post(owner, "/customers", { name: "Portal Pat" }); const j = await newJob({ customer_id: c.id }); const i = await post(owner, `/jobs/${j.id}/invoice`);
  const url = (await post(owner, `/customers/${c.id}/portal`, {}, 200)).url; expect((await post(owner, `/customers/${c.id}/portal`, {}, 200)).url).toBe(url);
  const view = async () => (await request(app).get(`/api/public/portal/${url.split("/").pop()}`).expect(200)).body;
  expect(await view()).toMatchObject({ invoices: [], jobs: [{ title: "Fix leak" }] }); await post(owner, `/invoices/${i.id}/send`, {}, 200); expect((await view()).invoices).toHaveLength(1);
  await request(app).get("/api/public/portal/nope").expect(404);
});

test("find a time, tasks, alerts, search and money line up", async () => {
  await owner.get("/api/openings?range=never&minutes=60").expect(400); await owner.get("/api/openings?range=week&minutes=60&crew=nope").expect(400);
  const s = await get(owner, "/openings?range=next_month&minutes=90"); expect(s).toHaveLength(15); expect(s[0].crew).toEqual([techId]);
  await post(owner, "/activity/seen", {}, 200); await post(tech, "/activity/seen", {}, 200);
  const t = await post(owner, "/tasks", { title: "Call supplier", due_on: today(), assignee_id: techId }); expect((await get(tech, "/me")).alerts).toBe(1); expect((await get(owner, "/me")).alerts).toBe(0);
  await post(tech, `/tasks/${t.id}/done`, { done: true }, 200); expect((await get(owner, "/tasks")).find((x: any) => x.id === t.id).done_at).toBeTruthy();
  expect((await get(owner, "/search?q=sam")).map((x: any) => x.kind)).toEqual(expect.arrayContaining(["Customer", "Job", "Invoice", "Estimate"]));
  const before = await get(owner, `/money?from=${today()}&to=${today()}`), j = await newJob(); await post(tech, "/expenses", { amount: 1_500, category: "Parts", spent_on: today(), job_id: j.id });
  const after = await get(owner, `/money?from=${today()}&to=${today()}`); expect(after.spent - before.spent).toBe(1_500);
  await post(owner, `/jobs/${j.id}/status`, { status: "completed" }, 200); await owner.patch("/api/company/options").send({ goal: 1_000_000 }).expect(200);
  const g = await get(owner, `/insights?from=${addMonths(today(), -1)}&to=${today()}`), rep = await get(owner, `/reports?from=${today()}&to=${today()}`);
  expect(g.goal).toBe(1_000_000); expect(g.months.reduce((n: number, m: any) => n + m.amount, 0)).toBe(g.earned); expect(g.weekdays.reduce((n: number, m: any) => n + m.amount, 0)).toBe(rep.jobs.revenue);
  expect(rivalId).not.toBe(techId);
});

test("a test email goes to the owner and shows the provider's reason when it fails", async () => {
  await post(owner, "/company/test-email", {}, 409);
  vi.stubEnv("RESEND_API_KEY", "re_test"); vi.stubEnv("EMAIL_FROM", "hello@example.com");
  const calls: any[] = []; let reply = () => new Response("{}", { status: 200 });
  vi.stubGlobal("fetch", async (url: string, init: any) => { calls.push([url, JSON.parse(init.body)]); return reply(); });
  try {
    const me = (await get(owner, "/me")).user.email;
    expect(await post(owner, "/company/test-email", {}, 200)).toEqual({ to: me });
    expect(calls[0][0]).toBe("https://api.resend.com/emails");
    expect(calls[0][1]).toMatchObject({ from: "Northside Heating <hello@example.com>", to: [me] });
    reply = () => Response.json({ message: "The example.com domain is not verified" }, { status: 403 });
    expect((await post(owner, "/company/test-email", {}, 502)).error).toContain("domain is not verified");
    await post(tech, "/company/test-email", {}, 403); expect(calls).toHaveLength(2);
  } finally { vi.unstubAllEnvs(); vi.unstubAllGlobals(); }
});
