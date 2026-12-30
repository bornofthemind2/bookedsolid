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
-- A job has at most one live invoice, so a double click can't bill twice.
CREATE UNIQUE INDEX IF NOT EXISTS invoices_one_per_job ON invoices(job_id) WHERE status <> 'void';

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
