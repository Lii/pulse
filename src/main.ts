import { probe } from "./checker";
import { Scheduler } from "./scheduler";
import { createApp } from "./server";
import { Store } from "./store";

const port = Number(process.env.PORT ?? 3000);
const store = new Store(process.env.DATABASE_PATH ?? "pulse.db");
const scheduler = new Scheduler(store, { probe: (url) => probe(url), now: Date.now });

createApp(store, scheduler, {
  pageName: process.env.PAGE_NAME,
  allowPrivate: process.env.ALLOW_PRIVATE === "1",
}).listen(port, () => {
  console.log(`pulse is running at http://localhost:${port}`);
});

// Look for due checks every five seconds. The scheduler decides what actually runs.
setInterval(() => {
  scheduler.tick().catch((error: unknown) => console.error(error));
}, 5000);
