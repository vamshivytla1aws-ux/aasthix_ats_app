-- 0143_offer_letter_brand_and_breakup.sql
-- Additive schema for the official 4-page AASTHIX TALENT Offer Letter layout:
-- letterhead/signatory branding, optional signature PNG blob, candidate address,
-- and exact Annual/Monthly CTC Breakup table.

ALTER TABLE offers ADD COLUMN IF NOT EXISTS candidate_address TEXT;
ALTER TABLE offers ADD COLUMN IF NOT EXISTS ctc_breakup JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS offer_brand_settings (
  id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  company_name TEXT NOT NULL DEFAULT 'AASTHIX TALENT',
  tagline TEXT NOT NULL DEFAULT 'Talent That Drives Success',
  phone TEXT NOT NULL DEFAULT '+91 9573543933',
  email TEXT NOT NULL DEFAULT 'contact@aasthix.com',
  website TEXT NOT NULL DEFAULT 'www.aasthix.com',
  address_line_1 TEXT NOT NULL DEFAULT 'Unit.No. 114, Manjeera Trinity Corporate, JNTU - Hitech Road, beside LuLu Mall, Ashok Nagar,',
  address_line_2 TEXT NOT NULL DEFAULT 'Kukatpally Housing Board Colony, Kukatpally, Hyderabad, Telangana 500072.',
  default_signatory_name TEXT NOT NULL DEFAULT 'T KRISHNA SIMHA',
  default_signatory_title TEXT NOT NULL DEFAULT 'DIRECTOR',
  signature_image_blob BYTEA,
  signature_image_mime TEXT,
  updated_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO offer_brand_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- Promote the official 4-page AASTHIX TALENT template as default
UPDATE offer_templates SET is_default = FALSE WHERE is_default = TRUE AND slug <> 'aasthix_official_4page';

INSERT INTO offer_templates (
  slug, name, employment_type, subject_template, body_template, default_expiry_days, is_default, is_active
) VALUES (
  'aasthix_official_4page',
  'AASTHIX Official 4-Page Offer Letter',
  'Contract To Hire',
  'Offer of Employment - {{designation}}',
  E'Dear {{candidate_name}},\n\nWe are pleased to offer you employment with Aasthix in the position of {{designation}} subject to the terms and conditions set out in this letter and the attached annexures.\n\nWe believe your technical expertise and problem-solving abilities will be a valuable addition to the client''s engineering team and will contribute significantly to the organization''s business and technology goals.\n\nThis offer is subject to your acceptance of this letter, satisfactory submission and verification of the required documents, successful completion of background or reference checks where applicable, and compliance with company policies in force from time to time.\n\nYour detailed terms and conditions of employment are provided in Annexure A. Compensation and benefits are outlined in Annexure B. These annexures form an integral part of this offer letter.\n\nPlease note that your appointment with us is subject to getting the receipt of a satisfactory response from the background verification check. Furthermore, the said appointment letter is valid only within 3 days from signing otherwise this offer becomes null and void.',
  3,
  TRUE,
  TRUE
)
ON CONFLICT (slug) DO NOTHING;
