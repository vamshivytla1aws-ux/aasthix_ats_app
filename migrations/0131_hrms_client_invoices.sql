-- Admin-only HRMS Client Invoices (Tally-style B2B Tax Invoice)
-- Note: Personal employee bank/PAN/UAN details are intentionally NOT seeded in git;
-- admins enter/update them securely via the /hrms/invoices Edit Profile UI.

CREATE TABLE IF NOT EXISTS hrms_invoice_profiles (
  id BIGSERIAL PRIMARY KEY,
  full_name TEXT NOT NULL UNIQUE,
  role_label TEXT NOT NULL DEFAULT 'SDE II',
  date_of_joining DATE NULL,
  monthly_billing_inr NUMERIC(14,2) NOT NULL CHECK (monthly_billing_inr > 0),
  hsn_sac TEXT NOT NULL DEFAULT '998512',
  gst_rate_percent NUMERIC(5,2) NOT NULL DEFAULT 18.00 CHECK (gst_rate_percent >= 0 AND gst_rate_percent <= 28),
  -- Seller details (AASTHIX TALENT PRIVATE LIMITED)
  seller_name TEXT NOT NULL DEFAULT 'AASTHIX TALENT PRIVATE LIMITED',
  seller_address_lines JSONB NOT NULL DEFAULT '["1st Floor, Unit No.114, Manjeera Trinity Corporate, 3rd phase","KPHB, Beside lulu hyper market, Kukatpally, Hyderabad,","Medchal Malkajgiri, Telangana, 500072"]'::jsonb,
  seller_gstin TEXT NOT NULL DEFAULT '36ABBCA5373P1Z7',
  seller_state_name TEXT NOT NULL DEFAULT 'Telangana',
  seller_state_code TEXT NOT NULL DEFAULT '36',
  -- Consignee (Ship to)
  consignee_name TEXT NOT NULL DEFAULT 'QUAZYNIX TECH PRIVATE LIMITED',
  consignee_address_lines JSONB NOT NULL DEFAULT '["471, 3rd Stage, 3rd Block, Basaveshwara Nagar,","Bengaluru, Karnataka, 560079"]'::jsonb,
  consignee_gstin TEXT NOT NULL DEFAULT '29AABCQ0246N1Z6',
  consignee_state_name TEXT NOT NULL DEFAULT 'Karnataka',
  consignee_state_code TEXT NOT NULL DEFAULT '29',
  -- Buyer (Bill to)
  buyer_name TEXT NOT NULL DEFAULT 'QUAZYNIX TECH PRIVATE LIMITED',
  buyer_address_lines JSONB NOT NULL DEFAULT '["BHIVE WORKSPACE HSR 27TH MAIN, NEAR","POWER STATION, 2ND SE, ITI LAYOUT, 7TH","SECTOR, KARNATAKA 560102"]'::jsonb,
  buyer_gstin TEXT NOT NULL DEFAULT '29AABCQ0246N1Z6',
  buyer_state_name TEXT NOT NULL DEFAULT 'Karnataka',
  buyer_state_code TEXT NOT NULL DEFAULT '29',
  -- Admin-only employee payroll reference (NEVER printed on client invoice PDF)
  bank_name TEXT NULL,
  account_holder_name TEXT NULL,
  account_number TEXT NULL,
  ifsc_code TEXT NULL,
  branch_name TEXT NULL,
  pan TEXT NULL,
  uan_number TEXT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by_user_id BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS hrms_client_invoices (
  id BIGSERIAL PRIMARY KEY,
  profile_id BIGINT NOT NULL REFERENCES hrms_invoice_profiles(id) ON DELETE RESTRICT,
  invoice_number TEXT NOT NULL UNIQUE,
  invoice_date DATE NOT NULL,
  billing_month INT NOT NULL CHECK (billing_month BETWEEN 1 AND 12),
  billing_year INT NOT NULL CHECK (billing_year BETWEEN 2000 AND 2100),
  days_in_month INT NOT NULL CHECK (days_in_month BETWEEN 28 AND 31),
  absent_days NUMERIC(5,2) NOT NULL CHECK (absent_days >= 0 AND absent_days <= 31),
  worked_days NUMERIC(5,2) NOT NULL CHECK (worked_days >= 0 AND worked_days <= 31),
  monthly_billing_inr NUMERIC(14,2) NOT NULL CHECK (monthly_billing_inr > 0),
  daily_rate_inr NUMERIC(14,4) NOT NULL,
  taxable_amount_inr NUMERIC(14,2) NOT NULL CHECK (taxable_amount_inr >= 0),
  gst_rate_percent NUMERIC(5,2) NOT NULL DEFAULT 18.00,
  igst_amount_inr NUMERIC(14,2) NOT NULL CHECK (igst_amount_inr >= 0),
  total_amount_inr NUMERIC(14,2) NOT NULL CHECK (total_amount_inr >= 0),
  amount_in_words TEXT NOT NULL,
  tax_in_words TEXT NOT NULL,
  description TEXT NOT NULL,
  snapshot JSONB NOT NULL,
  pdf_blob BYTEA NOT NULL,
  created_by_user_id BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (profile_id, billing_year, billing_month)
);

CREATE INDEX IF NOT EXISTS idx_hrms_client_invoices_period
  ON hrms_client_invoices (billing_year DESC, billing_month DESC, id DESC);

INSERT INTO hrms_invoice_profiles (full_name, role_label, date_of_joining, monthly_billing_inr)
VALUES
  ('Ghana Syam', 'SDE II', NULL, 191666.66),
  ('Manasa Mandri', 'Data Engineer (Azure & Databricks)', '2026-12-08', 108334.00),
  ('Ganugapenta Sreenu', 'Data Engineer (Azure & Databricks)', '2026-12-08', 166667.00)
ON CONFLICT (full_name) DO NOTHING;
