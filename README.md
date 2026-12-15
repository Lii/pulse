# pulse

[![CI](https://github.com/Lii/pulse/actions/workflows/ci.yml/badge.svg)](https://github.com/Lii/pulse/actions/workflows/ci.yml)

An uptime monitor with a status page. Give it the URLs your business depends on; it checks them on a schedule and shows what is up, what is down, how fast each one answers and how the last 24 hours went.

It is a status page, a JSON API, a background scheduler and a SQLite database in about 800 lines of TypeScript, with no runtime dependencies.

## What it does

- **Scheduled checks.** Each monitor has its own interval, from 30 seconds to a day.
- **A status page.** One banner for the overall state, then a row per service with a 24 hour history bar.
- **Useful numbers.** Uptime percentage, average response time and 95th percentile for the last 24 hours.
- **Clear failures.** A timeout, a refused connection and an HTTP 500 are each reported as what they are.
- **Check now.** Run any check immediately instead of waiting for the schedule.
- **Bounded storage.** History older than 30 days is pruned automatically.

## Run it

Requires Node.js 22.13 or newer (it uses the built-in `node:sqlite` module).

```sh
npm install
PAGE_NAME="Acme status" npm start
```

Then open http://localhost:3000 and add a monitor.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on |
| `DATABASE_PATH` | `pulse.db` | Where the SQLite file lives |
| `PAGE_NAME` | `Service status` | Heading on the status page |
| `ALLOW_PRIVATE` | off | Set to `1` to allow monitors on localhost and private networks |

## API

| Method | Path | Result |
| --- | --- | --- |
| `GET` | `/api/status` | Every monitor with its state, statistics and hourly history |
| `POST` | `/api/monitors` | Add a monitor: `{ "name", "url", "intervalSeconds" }` |
| `DELETE` | `/api/monitors/:id` | Remove a monitor and its history |
| `POST` | `/api/monitors/:id/check` | Run a check now and return the result |
| `GET` | `/api/monitors/:id/checks?limit=50` | Recent checks, newest first |

## Design notes

- **The scheduler has no timer.** `Scheduler.tick()` asks the database which monitors are due, runs them and returns. Something outside calls it every five seconds. Because the clock and the probe are both injected, the tests move time forward by hand and script every network result: the whole suite runs in well under a second and never goes online.
- **"Due" is one query.** A monitor is due when it has no check newer than its own interval. That is a single `NOT EXISTS` over an indexed column, so a restart needs no in-memory state rebuilt: the schedule is whatever the history says it is.
- **A slow check is never doubled.** In-flight checks are tracked per monitor. If the next tick, or someone pressing "Check now", arrives while a check is still running, it joins the existing one instead of starting another.
- **One bad monitor cannot stall the rest.** Checks run concurrently under `Promise.allSettled`, and `probe` never throws: a timeout or a refused connection is a result to record, not an exception.
- **The server will not fetch anything it is told to.** A monitor makes the server request a URL, which is a classic way to reach things only the server can see (server-side request forgery). `src/guard.ts` refuses non-HTTP schemes, embedded credentials, localhost, private and link-local ranges such as the cloud metadata address `169.254.169.254`, and bare internal hostnames. Redirects are not followed, so a public URL cannot bounce the check somewhere the guard would have refused.
- **Statistics are pure functions.** Uptime, percentile and the hourly buckets take a list of checks and return numbers. "No data" is `null`, not 0% or 100%, and the page shows it as such.
- **The page never builds HTML from data.** Names, URLs and error text are placed with DOM methods and `textContent`. History bars carry a text label for screen readers and tooltips.

## Layout

```
src/stats.ts      uptime, percentile and hourly buckets
src/guard.ts      which URLs may be monitored
src/checker.ts    one HTTP check
src/scheduler.ts  which checks are due, and running them
src/store.ts      schema and all SQLite access
src/server.ts     routing and validation
src/main.ts       entry point and the five second timer
public/index.html the status page
test/             unit tests and end-to-end tests over HTTP
```

## Development

```sh
npm run typecheck
npm test
```

## Limits

There is no login, so anyone who can reach the server can add and remove monitors: run it behind your own access control. The guard checks the address as written and does not resolve DNS, so a public hostname that points at a private address is not caught. Checks run from one location, so a failure can mean the network between here and there. There are no alerts yet; the status page is the notification.
