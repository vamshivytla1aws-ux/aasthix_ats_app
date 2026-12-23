-- Balance default AASTHIX TALENT seller address lines to avoid orphaned single-word wraps
UPDATE hrms_invoice_profiles
SET seller_address_lines = '["1st Floor, Unit No.114, Manjeera Trinity Corporate, 3rd phase","KPHB, Beside lulu hyper market, Kukatpally, Hyderabad,","Medchal Malkajgiri, Telangana, 500072"]'::jsonb,
    updated_at = NOW()
WHERE seller_name = 'AASTHIX TALENT PRIVATE LIMITED'
  AND seller_address_lines = '["1st Floor, Unit No.114, Manjeera Trinity Corporate, 3rd phase KPHB","Beside lulu hyper market, Kukatpally, Hyderabad, Medchal Malkajgiri,","Telangana, 500072"]'::jsonb;
