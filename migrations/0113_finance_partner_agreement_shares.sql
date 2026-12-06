ALTER TABLE finance_partner_agreements
  ADD COLUMN IF NOT EXISTS ownership_basis_points INT CHECK (ownership_basis_points BETWEEN 0 AND 10000),
  ADD COLUMN IF NOT EXISTS profit_share_basis_points INT CHECK (profit_share_basis_points BETWEEN 0 AND 10000);
