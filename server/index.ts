import { existsSync } from "node:fs";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { sendRecaps, sendReminders } from "./messaging.ts";

if (existsSync(".env")) process.loadEnvFile(".env");
if (process.env.NODE_ENV === "production" && !process.env.DATABASE_URL) throw new Error("DATABASE_URL is required in production.");

const db = await openDb(process.env.DATABASE_URL, ".data/pg");
const port = Number(process.env.PORT ?? 3000);
const server = createApp(db).listen(port, () => console.log(`BookedSolid API on http://localhost:${port}`));

const tick = () => { sendReminders(db).catch((e) => console.error("Reminders failed:", e)); sendRecaps(db).catch((e) => console.error("Recaps failed:", e)); };
const timer = setInterval(tick, 10 * 60_000);
const cleanup = setInterval(() => db.query("DELETE FROM sessions WHERE expires_at < now()").catch(console.error), 6 * 3_600_000);

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.once(sig, () => {
    clearInterval(timer);
    clearInterval(cleanup);
    server.close(() => db.close().then(() => process.exit(0)));
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
