-- Idempotent: applied on every boot. Composite (company_id, id) foreign keys make
-- it impossible for a row in one company to point at a row in another.

CREATE TABLE IF NOT EXISTS companies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  trade text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '',
  address text NOT NULL DEFAULT '',
  timezone text NOT NULL DEFAULT 'America/New_York',
  tax_bps int NOT NULL DEFAULT 0,
  terms_days int NOT NULL DEFAULT 14,
  open_hour int NOT NULL DEFAULT 8,
  close_hour int NOT NULL DEFAULT 18,
  booking_enabled boolean NOT NULL DEFAULT true,
  reminders_enabled boolean NOT NULL DEFAULT true,
  review_url text NOT NULL DEFAULT '',
  stripe_account_id text UNIQUE,
  stripe_ready boolean NOT NULL DEFAULT false,
  next_job int NOT NULL DEFAULT 1001,
  next_estimate int NOT NULL DEFAULT 1001,
  next_invoice int NOT NULL DEFAULT 1001,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name text NOT NULL,
  email text NOT NULL UNIQUE,
  phone text NOT NULL DEFAULT '',
  role text NOT NULL CHECK (role IN ('owner','office','tech')),
  color text NOT NULL DEFAULT '#2f6f9f',
  password_hash text,
  invite_hash text UNIQUE,
  invite_expires timestamptz,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name text NOT NULL,
  business text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  sms_ok boolean NOT NULL DEFAULT false,
  notes text NOT NULL DEFAULT '',
  source text NOT NULL DEFAULT '',
  archived boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);

CREATE TABLE IF NOT EXISTS addresses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  street text NOT NULL,
  city text NOT NULL DEFAULT '',
  state text NOT NULL DEFAULT '',
  zip text NOT NULL DEFAULT '',
  access_notes text NOT NULL DEFAULT '',
  UNIQUE (company_id, customer_id, id),
  FOREIGN KEY (company_id, customer_id) REFERENCES customers(company_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS catalog (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('service','material')),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT '',
  price int NOT NULL DEFAULT 0,
  cost int NOT NULL DEFAULT 0,
  taxable boolean NOT NULL DEFAULT true,
  bookable boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  UNIQUE (company_id, id)
);

CREATE TABLE IF NOT EXISTS plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  address_id uuid,
  name text NOT NULL,
  interval_months int NOT NULL CHECK (interval_months BETWEEN 1 AND 24),
  items jsonb NOT NULL DEFAULT '[]',
  next_due date NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, customer_id) REFERENCES customers(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, customer_id, address_id) REFERENCES addresses(company_id, customer_id, id)
);

CREATE TABLE IF NOT EXISTS jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  number int NOT NULL,
  customer_id uuid NOT NULL,
  address_id uuid,
  plan_id uuid,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'unscheduled'
    CHECK (status IN ('unscheduled','scheduled','en_route','in_progress','completed','canceled')),
  start_at timestamptz,
  end_at timestamptz,
  items jsonb NOT NULL DEFAULT '[]',
  tax_bps int NOT NULL DEFAULT 0,
  subtotal int NOT NULL DEFAULT 0,
  discount int NOT NULL DEFAULT 0,
  tax int NOT NULL DEFAULT 0,
  total int NOT NULL DEFAULT 0,
  checklist jsonb NOT NULL DEFAULT '[]', -- [{text, done}]
  started_at timestamptz,
  completed_at timestamptz,
  reminder_sent_at timestamptz,
  review_token text UNIQUE,
  rating int CHECK (rating BETWEEN 1 AND 5),
  review text NOT NULL DEFAULT '',
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, number),
  CHECK ((start_at IS NULL) = (end_at IS NULL)),
  CHECK (end_at IS NULL OR end_at > start_at),
  CHECK (status IN ('unscheduled','canceled') OR start_at IS NOT NULL),
  FOREIGN KEY (company_id, customer_id) REFERENCES customers(company_id, id),
  FOREIGN KEY (company_id, customer_id, address_id) REFERENCES addresses(company_id, customer_id, id),
  FOREIGN KEY (company_id, plan_id) REFERENCES plans(company_id, id)
);
CREATE INDEX IF NOT EXISTS jobs_schedule ON jobs(company_id, start_at);
CREATE INDEX IF NOT EXISTS jobs_customer ON jobs(company_id, customer_id);

CREATE TABLE IF NOT EXISTS job_techs (
  company_id uuid NOT NULL,
  job_id uuid NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY (job_id, user_id),
  FOREIGN KEY (company_id, job_id) REFERENCES jobs(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, user_id) REFERENCES users(company_id, id)
);
CREATE INDEX IF NOT EXISTS job_techs_user ON job_techs(user_id);

CREATE TABLE IF NOT EXISTS job_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  job_id uuid NOT NULL,
  user_id uuid,
  kind text NOT NULL, -- note | status | system
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, job_id) REFERENCES jobs(company_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS job_events_job ON job_events(job_id, created_at);

CREATE TABLE IF NOT EXISTS estimates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  number int NOT NULL,
  customer_id uuid NOT NULL,
  address_id uuid,
  job_id uuid,
  title text NOT NULL,
  message text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','approved','declined')),
  items jsonb NOT NULL DEFAULT '[]',
  tax_bps int NOT NULL DEFAULT 0,
  subtotal int NOT NULL DEFAULT 0,
  discount int NOT NULL DEFAULT 0,
  tax int NOT NULL DEFAULT 0,
  total int NOT NULL DEFAULT 0,
  options jsonb NOT NULL, -- [{name, items, subtotal, discount, tax, total}]; the chosen one is copied to the columns above
  chosen int,
  expires_on date,
  token text NOT NULL UNIQUE,
  signed_name text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number),
  FOREIGN KEY (company_id, customer_id) REFERENCES customers(company_id, id),
  FOREIGN KEY (company_id, customer_id, address_id) REFERENCES addresses(company_id, customer_id, id),
  FOREIGN KEY (company_id, job_id) REFERENCES jobs(company_id, id)
);

CREATE TABLE IF NOT EXISTS invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  number int NOT NULL,
  customer_id uuid NOT NULL,
  job_id uuid,
  title text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','void')),
  items jsonb NOT NULL DEFAULT '[]',
  tax_bps int NOT NULL DEFAULT 0,
  subtotal int NOT NULL DEFAULT 0,
  discount int NOT NULL DEFAULT 0,
  tax int NOT NULL DEFAULT 0,
  total int NOT NULL DEFAULT 0,
  paid int NOT NULL DEFAULT 0,
  due_on date NOT NULL,
  token text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, number),
  FOREIGN KEY (company_id, customer_id) REFERENCES customers(company_id, id),
  FOREIGN KEY (company_id, job_id) REFERENCES jobs(company_id, id)
);

CREATE TABLE IF NOT EXISTS payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  invoice_id uuid NOT NULL,
  amount int NOT NULL CHECK (amount > 0),
  method text NOT NULL CHECK (method IN ('cash','check','card','transfer','online')),
  reference text NOT NULL DEFAULT '',
  external_id text UNIQUE, -- Stripe payment, makes webhooks idempotent
  received_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, invoice_id) REFERENCES invoices(company_id, id)
);
CREATE INDEX IF NOT EXISTS payments_when ON payments(company_id, received_at);

CREATE TABLE IF NOT EXISTS bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name text NOT NULL,
  email text NOT NULL,
  phone text NOT NULL,
  sms_ok boolean NOT NULL DEFAULT false,
  street text NOT NULL,
  city text NOT NULL,
  state text NOT NULL,
  zip text NOT NULL,
  catalog_id uuid,
  service text NOT NULL,
  preferred_on date NOT NULL,
  time_window text NOT NULL CHECK (time_window IN ('morning','afternoon','any')),
  notes text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','converted','dismissed')),
  job_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, catalog_id) REFERENCES catalog(company_id, id),
  FOREIGN KEY (company_id, job_id) REFERENCES jobs(company_id, id)
);

CREATE TABLE IF NOT EXISTS messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  job_id uuid,
  channel text NOT NULL CHECK (channel IN ('email','sms')),
  recipient text NOT NULL,
  inbound boolean NOT NULL DEFAULT false,
  read_at timestamptz,
  external_id text UNIQUE,
  subject text NOT NULL DEFAULT '',
  body text NOT NULL,
  status text NOT NULL, -- pending | sent | failed | not_configured | received
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, customer_id) REFERENCES customers(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, job_id) REFERENCES jobs(company_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS messages_customer ON messages(company_id, customer_id, created_at);

-- ---------- Added after the first release. Existing databases get these on the next start. ----------
ALTER TABLE companies
  ADD COLUMN IF NOT EXISTS goal bigint NOT NULL DEFAULT 0, -- revenue goal for the year, cents
  ADD COLUMN IF NOT EXISTS arrival_minutes int NOT NULL DEFAULT 0, -- 0 exact time, -1 any time that day
  ADD COLUMN IF NOT EXISTS work_days jsonb NOT NULL DEFAULT '[1,2,3,4,5,6]', -- 0 is Sunday
  ADD COLUMN IF NOT EXISTS booking_mode text NOT NULL DEFAULT 'request' CHECK (booking_mode IN ('request','instant')),
  ADD COLUMN IF NOT EXISTS review_when text NOT NULL DEFAULT 'finished' CHECK (review_when IN ('finished','paid','off')),
  ADD COLUMN IF NOT EXISTS review_skip_tag text NOT NULL DEFAULT 'No review request',
  ADD COLUMN IF NOT EXISTS templates jsonb NOT NULL DEFAULT '{}', -- {event: {on, text}}, only what differs from the defaults
  ADD COLUMN IF NOT EXISTS doc_options jsonb NOT NULL DEFAULT '{}';
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at timestamptz, ADD COLUMN IF NOT EXISTS seen_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE customers ADD COLUMN IF NOT EXISTS tags jsonb NOT NULL DEFAULT '[]', ADD COLUMN IF NOT EXISTS portal_token text UNIQUE;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS tags jsonb NOT NULL DEFAULT '[]', ADD COLUMN IF NOT EXISTS arrival_minutes int NOT NULL DEFAULT 0;
ALTER TABLE catalog ADD COLUMN IF NOT EXISTS duration_minutes int NOT NULL DEFAULT 120;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS interval_unit text NOT NULL DEFAULT 'month' CHECK (interval_unit IN ('week','month'));
ALTER TABLE estimates ADD COLUMN IF NOT EXISTS signature text;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS part boolean NOT NULL DEFAULT false; -- a deposit or progress bill
-- One live final invoice per job, so a double click can't bill twice. Part invoices can sit beside it.
DROP INDEX IF EXISTS invoices_one_per_job;
CREATE UNIQUE INDEX IF NOT EXISTS invoices_one_final ON invoices(job_id) WHERE status <> 'void' AND NOT part;

CREATE TABLE IF NOT EXISTS events ( -- calendar time that isn't a job: meetings, time off, supply runs
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  title text NOT NULL,
  notes text NOT NULL DEFAULT '',
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL CHECK (end_at > start_at),
  UNIQUE (company_id, id)
);
CREATE INDEX IF NOT EXISTS events_when ON events(company_id, start_at);
CREATE TABLE IF NOT EXISTS event_people (
  company_id uuid NOT NULL,
  event_id uuid NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY (event_id, user_id),
  FOREIGN KEY (company_id, event_id) REFERENCES events(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, user_id) REFERENCES users(company_id, id)
);

CREATE TABLE IF NOT EXISTS leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name text NOT NULL,
  email text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  sms_ok boolean NOT NULL DEFAULT false,
  source text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  value int NOT NULL DEFAULT 0,
  stage text NOT NULL DEFAULT 'new' CHECK (stage IN ('new','contacted','quoted','won','lost')),
  customer_id uuid,
  reply_status text, -- outcome of the automatic reply
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, customer_id) REFERENCES customers(company_id, id)
);
CREATE INDEX IF NOT EXISTS leads_company ON leads(company_id, stage, created_at);

CREATE TABLE IF NOT EXISTS tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  title text NOT NULL,
  notes text NOT NULL DEFAULT '',
  due_on date,
  assignee_id uuid,
  customer_id uuid,
  job_id uuid,
  created_by uuid,
  done_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, assignee_id) REFERENCES users(company_id, id),
  FOREIGN KEY (company_id, customer_id) REFERENCES customers(company_id, id),
  FOREIGN KEY (company_id, job_id) REFERENCES jobs(company_id, id)
);
CREATE INDEX IF NOT EXISTS tasks_company ON tasks(company_id, done_at);

CREATE TABLE IF NOT EXISTS time_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  user_id uuid NOT NULL,
  job_id uuid,
  start_at timestamptz NOT NULL,
  end_at timestamptz CHECK (end_at > start_at),
  edited_by uuid,
  FOREIGN KEY (company_id, user_id) REFERENCES users(company_id, id),
  FOREIGN KEY (company_id, job_id) REFERENCES jobs(company_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS time_one_open ON time_entries(user_id) WHERE end_at IS NULL;
CREATE INDEX IF NOT EXISTS time_when ON time_entries(company_id, start_at);

CREATE TABLE IF NOT EXISTS photos ( -- the browser shrinks these first, so they fit in the database
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  job_id uuid,
  booking_id uuid REFERENCES bookings(id) ON DELETE CASCADE,
  label text NOT NULL DEFAULT 'other' CHECK (label IN ('before','after','other')),
  mime text NOT NULL,
  data text NOT NULL, -- base64
  user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, job_id) REFERENCES jobs(company_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS photos_job ON photos(job_id);
CREATE INDEX IF NOT EXISTS photos_company ON photos(company_id);

CREATE TABLE IF NOT EXISTS checklists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name text NOT NULL,
  steps jsonb NOT NULL DEFAULT '[]' -- [{text, required}]
);

CREATE TABLE IF NOT EXISTS expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  job_id uuid,
  user_id uuid,
  amount int NOT NULL CHECK (amount > 0),
  category text NOT NULL DEFAULT '',
  note text NOT NULL DEFAULT '',
  spent_on date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, job_id) REFERENCES jobs(company_id, id)
);
CREATE INDEX IF NOT EXISTS expenses_when ON expenses(company_id, spent_on);

CREATE TABLE IF NOT EXISTS activity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id uuid, -- who did it; null for customers and automatic work
  text text NOT NULL,
  link text NOT NULL DEFAULT '',
  alert boolean NOT NULL DEFAULT false, -- also shown to the office as a notification
  for_user uuid, -- or to this one person
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS activity_company ON activity(company_id, created_at);

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS reply_status text;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS recap_enabled boolean NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS recap_sent_on date;
