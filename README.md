# BookedSolid

Field service management for home service companies:

- Schedule by day, week or month, with calendar events, open-time finder and repeating jobs
- Leads board, contact form, and online booking by request or into real open times
- Estimates with options, photos and signatures; deposits, part invoices, payments and receipts
- Jobs with photos, saved checklists and required steps, expenses, and time clock
- Tasks, timesheets, service plans, price book, tags, and a private page for each customer
- Editable customer messages, reviews, activity feed, yearly goal and reports

Each company's data is separate, with owner, office and technician roles.

## Run it

Needs Node 22 or later. With no `DATABASE_URL`, data goes to an embedded Postgres in `.data/`.

    npm install
    npm run seed   # optional demo company, once, on an empty database
    npm run dev    # http://localhost:5173

Demo logins: `owner@demo.test` and `tech1@demo.test`, password `demo-password`.
`npm test` runs the API tests; set `TEST_DATABASE_URL` to run them on a real Postgres server.

## Layout

- `shared/core.ts`: money, tax, time zone and job status rules used on both sides
- `server/`: Express API. `schema.sql` is applied on every start; `app.ts` holds the core
  routes and `more.ts` the rest
- `client/src/`: React app
- `render.yaml`: Render blueprint for the web service and its database

Email, texting and card payments need provider keys, listed in `.env.example`. Without them,
messages are saved but not delivered and invoices show no card payment button.

`schema.sql` must stay safe to run on a live database: add with `IF NOT EXISTS`, never drop or rename.
`test/more.test.ts` upgrades a copy of the first release to check this.
