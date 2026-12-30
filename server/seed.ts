// Fills an empty local database with a made-up company, by driving the real API.
import { existsSync } from "node:fs";
import request from "supertest";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { addDays, addMonths, dayIn, zoned } from "../shared/core.ts";

if (process.env.NODE_ENV === "production") throw new Error("The demo data is for local use only.");
if (existsSync(".env")) process.loadEnvFile(".env");
for (const k of ["RESEND_API_KEY", "TWILIO_ACCOUNT_SID", "STRIPE_SECRET_KEY"]) delete process.env[k]; // never contact anyone
process.env.NODE_ENV = "test"; // lifts rate limits
const db = await openDb(process.env.DATABASE_URL, ".data/pg");
const app = createApp(db); const a = request.agent(app); const tz = "America/Chicago"; const today = dayIn(new Date(), tz);
const post = async (p: string, b: object = {}) => { const r = await a.post(`/api${p}`).send(b); if (r.status >= 400) throw new Error(`${p}: ${r.body.error}`); return r.body; };

await post("/signup", { company: "Tallgrass Home Services", trade: "Plumbing", name: "Morgan Ellis", email: "owner@demo.test", password: "demo-password", timezone: tz });
const { company } = (await a.get("/api/me")).body;
await a.patch("/api/company").send({ ...company, phone: "(555) 010-0140", address: "410 Foundry St, Lincoln, NE 68508", tax_bps: 725 }).expect(200);
const crew: string[] = [];
for (const [i, name] of ["Dana Whitfield", "Luis Ortega", "Priya Nair"].entries()) {
  const u = await post("/team", { name, email: `tech${i + 1}@demo.test`, role: "tech" }); crew.push(u.id);
  await request(app).post(`/api/invites/${u.invite_url.split("/").pop()}`).send({ password: "demo-password" }).expect(200);
}
const cat: any[] = []; for (const [kind, name, category, price, cost, bookable] of [["service", "Drain cleaning", "Plumbing", 18900, 4000, true], ["service", "Water heater flush", "Plumbing", 14900, 3500, true], ["service", "Diagnostic visit", "General", 8900, 2500, true], ["service", "Install labor (hour)", "General", 12500, 4500, false], ["material", "50 gal gas water heater", "Equipment", 98000, 61000, false], ["material", "50 gal heat pump water heater", "Equipment", 214000, 148000, false], ["material", "Garbage disposal, 3/4 HP", "Equipment", 21900, 12800, false]] as const) cat.push(await post("/catalog", { kind, name, category, price, cost, bookable }));
const li = (i: number, qty = 1) => ({ name: cat[i].name, qty, price: cat[i].price, cost: cat[i].cost, taxable: true });
const cu: any[] = []; for (const [name, street, city, zip, phone] of [["Avery Collins", "1220 Garfield St", "Lincoln", "68502", "0101"], ["Jordan Blake", "88 Sycamore Ct", "Lincoln", "68510", "0102"], ["Sam Okafor", "3415 Prairie Ave", "Waverly", "68462", "0103"], ["Riverbend Cafe", "17 Depot Sq", "Lincoln", "68508", "0104"], ["Taylor Reyes", "702 Hawthorne Dr", "Hickman", "68372", "0105"], ["Casey Lindqvist", "5509 Orchard Ln", "Lincoln", "68504", "0106"]]) {
  const c = await post("/customers", { name, phone: `(555) 010-${phone}`, email: `${name.split(" ")[0].toLowerCase()}@demo.test`, source: "Referral", address: { street, city, state: "NE", zip, access_notes: name === "Jordan Blake" ? "Gate code on file. Friendly dog." : "" } });
  cu.push({ id: c.id, address: (await a.get(`/api/customers/${c.id}`)).body.addresses[0].id });
}
const job = (c: number, title: string, items: object[], when?: [string, string, string], techs: number[] = [], checklist: string[] = []) => post("/jobs", { customer_id: cu[c].id, address_id: cu[c].address, title, items, tech_ids: techs.map((t) => crew[t]), checklist: checklist.map((text) => ({ text })), ...(when ? { start_at: zoned(when[0], when[1], tz).toISOString(), end_at: zoned(when[0], when[2], tz).toISOString() } : {}) });
const move = (id: string, status: string) => post(`/jobs/${id}/status`, { status });
// Past work, back-dated so the reports have a history.
for (let m = 11; m >= 0; m--) for (let k = 0; k < 2 + ((m * 5) % 4); k++) {
  const d = m ? addDays(addMonths(`${today.slice(0, 8)}01`, -m), 3 + k * 5) : addDays(today, -1 - k); const at = zoned(d, "09:00", tz);
  const j = await job((m + k) % 6, ["Clear kitchen drain", "Water heater flush", "Replace disposal", "Leak repair"][k % 4], [li(k % 3), li(3, 1 + ((m + k) % 4))], [d, "09:00", "11:00"], [(m + k) % 3]);
  await move(j.id, "in_progress"); await move(j.id, "completed");
  await db.query("UPDATE jobs SET created_at=$2, started_at=$2, completed_at=$2::timestamptz + interval '110 minutes' WHERE id=$1", [j.id, at]);
  const inv = await post(`/jobs/${j.id}/invoice`); await post(`/invoices/${inv.id}/send`);
  if (m || k) { await post(`/invoices/${inv.id}/payments`, { amount: j.total, method: k % 2 ? "check" : "card" }); await db.query("UPDATE payments SET received_at=$2::timestamptz + interval '3 hours' WHERE invoice_id=$1", [inv.id, at]); }
  await db.query("UPDATE invoices SET created_at=$2, due_on=$3 WHERE id=$1", [inv.id, at, addDays(d, m ? 14 : 0)]);
}
const steps = ["Lay drop cloths", "Shut off water", "Test for leaks", "Walk customer through the work"];
const t1 = await job(0, "Clear main sewer line", [li(0), li(3)], [today, "08:00", "10:00"], [0], steps); await move(t1.id, "in_progress"); await move(t1.id, "completed");
const t2 = await job(3, "Commercial disposal install", [li(6), li(3, 2)], [today, "09:30", "12:00"], [1], steps); await move(t2.id, "in_progress");
await job(1, "Water heater flush", [li(1)], [today, "11:00", "12:30"], [0]); await job(4, "Replace water heater", [li(4), li(3, 4)], [today, "13:00", "17:00"], [1, 2], steps); await job(5, "Diagnose low pressure", [li(2)], [today, "10:00", "11:00"], [2]); await job(2, "Slow bathroom drain", [li(0)], [today, "14:00", "15:30"]);
await job(2, "Outdoor spigot repair", [li(3)], [addDays(today, 1), "09:00", "10:30"], [0]); await job(1, "Leak under sink", [li(2)], [addDays(today, 2), "13:00", "14:30"], [2]); await job(5, "Sump pump check", [li(2)]); await job(0, "Replace shower valve", [li(3, 3)]);
const options = [{ name: "Standard gas", items: [li(4), li(3, 4)] }, { name: "High-efficiency heat pump", items: [li(5), li(3, 6)] }]; const e1 = await post("/estimates", { customer_id: cu[1].id, address_id: cu[1].address, title: "Water heater replacement", message: "Both options include removal of the old unit and a one-year labor warranty.", options, expires_on: addDays(today, 30) }); await post(`/estimates/${e1.id}/send`);
await post("/plans", { customer_id: cu[3].id, address_id: cu[3].address, name: "Quarterly drain maintenance", interval_months: 3, items: [li(0)], next_due: addDays(today, 6) });
await post("/public/book/" + company.slug, { name: "Robin Hale", email: "robin@demo.test", phone: "(555) 010-0177", street: "240 Cedar St", city: "Lincoln", state: "NE", zip: "68503", catalog_id: cat[0].id, preferred_on: addDays(today, 3), time_window: "morning", notes: "Basement drain backs up after laundry." });
// Everything around the schedule: goal, leads, tasks, events, time, expenses, checklists and tags.
const patch = async (p: string, b: object) => { const r = await a.patch(`/api${p}`).send(b); if (r.status >= 400) throw new Error(`${p}: ${r.body.error}`); };
await patch("/company/options", { goal: 3_000_000, arrival_minutes: 60 });
await post("/checklists", { name: "Water heater install", steps: [{ text: "Gas leak test", required: true }, { text: "Check draft", required: true }, { text: "Photograph the data plate" }, { text: "Haul away the old unit" }] });
await post("/checklists", { name: "Leave it clean", steps: steps.map((text) => ({ text })) });
for (const [c, tags] of [[3, ["Commercial", "VIP"]], [0, ["VIP"]], [2, ["Rental"]]] as const) { const x = (await a.get(`/api/customers/${cu[c].id}`)).body; await patch(`/customers/${x.id}`, { ...x, tags }); }
for (const [name, phone, source, notes, value, stage] of [["Harper Quinn", "0201", "Google", "Whole-house repipe, two-story home", 780_000, "new"], ["Drew Castellanos", "0202", "Referral", "Bathroom remodel rough-in", 420_000, "contacted"], ["Maple Street Bakery", "0203", "Yard sign", "Grease trap service every month", 96_000, "quoted"], ["Noor Haddad", "0204", "Referral", "Tankless water heater", 310_000, "won"], ["Blair Jensen", "0205", "Google", "Wanted a same-day visit", 18_900, "lost"]] as const)
  await post("/leads", { name, phone: `(555) 010-${phone}`, source, notes, value, stage });
const me = (await a.get("/api/me")).body.user.id;
await post("/tasks", { title: "Order heat pump for Jordan Blake", notes: "Supplier needs the model number by noon.", due_on: today, assignee_id: me, customer_id: cu[1].id });
await post("/tasks", { title: "Renew plumbing permit", due_on: addDays(today, -1), assignee_id: me }); await post("/tasks", { title: "Restock van 2", due_on: addDays(today, 2), assignee_id: crew[1] });
await post("/events", { title: "Team safety meeting", start_at: zoned(today, "15:30", tz).toISOString(), end_at: zoned(today, "16:30", tz).toISOString(), user_ids: [crew[0]] });
await post("/events", { title: "Priya off", start_at: zoned(addDays(today, 3), "08:00", tz).toISOString(), end_at: zoned(addDays(today, 3), "18:00", tz).toISOString(), user_ids: [crew[2]] });
for (let d = 1; d <= 3; d++) for (const [n, u] of crew.entries()) await db.query("INSERT INTO time_entries (company_id,user_id,start_at,end_at) VALUES ($1,$2,$3,$4)", [company.id, u, zoned(addDays(today, -d), `0${7 + (n % 2)}:30`, tz), zoned(addDays(today, -d), `1${5 + (n % 3)}:15`, tz)]);
await db.query("INSERT INTO time_entries (company_id,user_id,job_id,start_at) VALUES ($1,$2,$3,now()-interval '70 minutes')", [company.id, crew[1], t2.id]);
await post("/expenses", { amount: 6_450, category: "Fuel", spent_on: today }); await post("/expenses", { amount: 3_875, category: "Parts", note: "Flex connector and valve", spent_on: today, job_id: t2.id });
console.log("Demo ready. Log in as owner@demo.test or tech1@demo.test with password demo-password");
await db.close();
