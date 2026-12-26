-- 0144_internship_offer_letters.sql
-- Additive schema for Unpaid (or optional stipend) Internship Offer Letters
-- and 1-click Internship Completion Certificates.

ALTER TABLE offers
  ADD COLUMN IF NOT EXISTS offer_kind TEXT NOT NULL DEFAULT 'employment'
    CHECK (offer_kind IN ('employment', 'internship'));

ALTER TABLE offers
  ADD COLUMN IF NOT EXISTS duration_months INT
    CHECK (duration_months IS NULL OR (duration_months >= 1 AND duration_months <= 24));

ALTER TABLE offers
  ADD COLUMN IF NOT EXISTS end_date DATE;

ALTER TABLE offers
  ADD COLUMN IF NOT EXISTS monthly_stipend NUMERIC(12, 2)
    CHECK (monthly_stipend IS NULL OR monthly_stipend >= 0);

INSERT INTO offer_templates (
  slug, name, employment_type, subject_template, body_template, default_expiry_days, is_default, is_active
) VALUES (
  'aasthix_unpaid_internship',
  'AASTHIX Internship Offer Letter (Unpaid Default)',
  'Internship',
  'Internship Offer Letter - {{designation}}',
  E'Dear {{candidate_name}},\n\nWe are pleased to offer you an internship opportunity with Aasthix Talent as {{designation}} in our {{department}} team, subject to the terms and conditions set out in this letter and Annexure A.',
  3,
  FALSE,
  TRUE
)
ON CONFLICT (slug) DO NOTHING;
