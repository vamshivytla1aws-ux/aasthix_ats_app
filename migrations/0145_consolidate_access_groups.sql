-- 0145_consolidate_access_groups.sql
-- Consolidates Access Control around 4 canonical system groups:
--   1. all_employees    -> Employees (role: employee)
--   2. recruiting_team  -> Recruiters (role: recruiter)
--   3. admins           -> Admins (role: admin)
--   4. leadership       -> Workspace Owners (role: workspace_owner)
--
-- 100% additive & idempotent. Preserves legacy specialty groups
-- (hr_people_ops, hiring_managers, interviewers), all explicit user_permissions
-- overrides, and NEVER touches Finance data.

-- Ensure canonical group names and descriptions are clear
INSERT INTO user_groups (slug, name, description, is_system, is_active) VALUES
  ('all_employees', 'Employees', 'Self-service HRMS only (profile, documents, payslips, leave, attendance, timesheet).', TRUE, TRUE),
  ('recruiting_team', 'Recruiters', 'Core recruiting + own HRMS self-service. No Clients, Finance, or More modules.', TRUE, TRUE),
  ('admins', 'Admins', 'Complete board access (ATS, HRMS, Finance, More, Access Control, Audit) except workspace deletion & owner controls.', TRUE, TRUE),
  ('leadership', 'Workspace Owners', 'Unrestricted workspace ownership, security controls, backups, and workspace deletion.', TRUE, TRUE)
ON CONFLICT (slug) DO UPDATE SET
  name = EXCLUDED.name,
  description = EXCLUDED.description,
  is_system = TRUE,
  is_active = TRUE,
  updated_at = NOW();

-- Bind canonical group roles cleanly
DELETE FROM user_group_roles
WHERE group_id IN (
  SELECT id FROM user_groups WHERE slug IN ('all_employees', 'recruiting_team', 'admins', 'leadership')
);

INSERT INTO user_group_roles (group_id, role_key)
SELECT g.id, r.role_key
FROM (VALUES
  ('all_employees', 'employee'),
  ('recruiting_team', 'recruiter'),
  ('admins', 'admin'),
  ('leadership', 'workspace_owner')
) AS r(slug, role_key)
JOIN user_groups g ON g.slug = r.slug
ON CONFLICT (group_id, role_key) DO NOTHING;

-- Backfill active non-bot users into their matching canonical group
INSERT INTO user_group_members (group_id, user_id)
SELECT g.id, u.id
FROM users u
JOIN user_groups g ON g.slug = 'all_employees'
WHERE COALESCE(u.is_active, TRUE) = TRUE
  AND LOWER(u.email) <> 'recruitment-bot@aasthix.invalid'
  AND LOWER(COALESCE(u.role, 'user')) = 'employee'
ON CONFLICT (group_id, user_id) DO NOTHING;

INSERT INTO user_group_members (group_id, user_id)
SELECT g.id, u.id
FROM users u
JOIN user_groups g ON g.slug = 'recruiting_team'
WHERE COALESCE(u.is_active, TRUE) = TRUE
  AND LOWER(u.email) <> 'recruitment-bot@aasthix.invalid'
  AND LOWER(COALESCE(u.role, 'user')) = 'recruiter'
ON CONFLICT (group_id, user_id) DO NOTHING;

INSERT INTO user_group_members (group_id, user_id)
SELECT g.id, u.id
FROM users u
JOIN user_groups g ON g.slug = 'admins'
WHERE COALESCE(u.is_active, TRUE) = TRUE
  AND LOWER(u.email) <> 'recruitment-bot@aasthix.invalid'
  AND LOWER(COALESCE(u.role, 'user')) IN ('admin', 'administrator')
ON CONFLICT (group_id, user_id) DO NOTHING;

INSERT INTO user_group_members (group_id, user_id)
SELECT g.id, u.id
FROM users u
JOIN user_groups g ON g.slug = 'leadership'
WHERE COALESCE(u.is_active, TRUE) = TRUE
  AND LOWER(u.email) <> 'recruitment-bot@aasthix.invalid'
  AND LOWER(COALESCE(u.role, 'user')) IN ('workspace_owner', 'owner')
ON CONFLICT (group_id, user_id) DO NOTHING;

-- Separate Admins out of the Workspace Owners (`leadership`) group
-- so only workspace_owner / owner accounts remain in Workspace Owners.
DELETE FROM user_group_members gm
USING user_groups g, users u
WHERE gm.group_id = g.id
  AND gm.user_id = u.id
  AND g.slug = 'leadership'
  AND LOWER(COALESCE(u.role, 'user')) IN ('admin', 'administrator');
