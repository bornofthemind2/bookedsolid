# BookedSolid

Field service management for home service companies: scheduling and dispatch, estimates, jobs,
invoices, payments, service plans, online booking, customer messages, reviews and reports.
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
- `server/`: Express API. `schema.sql` is applied on every start; `app.ts` holds the routes
- `client/src/`: React app
- `render.yaml`: Render blueprint for the web service and its database

Email, texting and card payments need provider keys, listed in `.env.example`. Without them,
messages are saved but not delivered and invoices show no card payment button.

`schema.sql` only creates missing tables. Once there is live data, column changes need a migration.
