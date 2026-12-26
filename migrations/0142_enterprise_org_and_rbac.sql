-- 0142_enterprise_org_and_rbac.sql
-- Phase 1: Enterprise Access Control for 100-1,000+ employees.
-- 100% additive & idempotent. Preserves every existing user's role, access_scope,
-- and explicit user_permissions overrides without downgrading or removing access.

-- 1. Normalized Organization Reference Tables
CREATE TABLE IF NOT EXISTS departments (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  code TEXT UNIQUE,
  head_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS locations (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  city TEXT,
  country TEXT NOT NULL DEFAULT 'IN',
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS business_units (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  code TEXT UNIQUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Link users to normalized org tables (nullable; keeps legacy text columns untouched)
ALTER TABLE users ADD COLUMN IF NOT EXISTS department_id BIGINT REFERENCES departments(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS location_id BIGINT REFERENCES locations(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS business_unit_id BIGINT REFERENCES business_units(id) ON DELETE SET NULL;

-- Ensure reporting_manager_user_id exists on older/minimal schemas before indexing
ALTER TABLE users ADD COLUMN IF NOT EXISTS reporting_manager_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_users_department_id ON users(department_id) WHERE department_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_location_id ON users(location_id) WHERE location_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_business_unit_id ON users(business_unit_id) WHERE business_unit_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_reporting_manager_active
  ON users(reporting_manager_user_id)
  WHERE reporting_manager_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_role_active ON users(lower(role), is_active);

-- 2. Custom & System Role Templates
CREATE TABLE IF NOT EXISTS rbac_roles (
  id BIGSERIAL PRIMARY KEY,
  role_key TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  description TEXT,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS rbac_role_permissions (
  role_id BIGINT NOT NULL REFERENCES rbac_roles(id) ON DELETE CASCADE,
  permission_key TEXT NOT NULL,
  allowed BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY (role_id, permission_key)
);

-- 3. User Groups & Scoped Bindings
CREATE TABLE IF NOT EXISTS user_groups (
  id BIGSERIAL PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  department_id BIGINT REFERENCES departments(id) ON DELETE SET NULL,
  location_id BIGINT REFERENCES locations(id) ON DELETE SET NULL,
  business_unit_id BIGINT REFERENCES business_units(id) ON DELETE SET NULL,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_group_members (
  group_id BIGINT NOT NULL REFERENCES user_groups(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (group_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_user_group_members_user ON user_group_members(user_id);

CREATE TABLE IF NOT EXISTS user_group_roles (
  group_id BIGINT NOT NULL REFERENCES user_groups(id) ON DELETE CASCADE,
  role_key TEXT NOT NULL,
  PRIMARY KEY (group_id, role_key)
);

-- 4. Seed System Role Templates (idempotent)
INSERT INTO rbac_roles (role_key, display_name, description, is_system, is_active) VALUES
  ('workspace_owner', 'Workspace Owner', 'Full unrestricted workspace ownership and security administration.', TRUE, TRUE),
  ('admin', 'Administrator', 'Full ATS, HRMS, and Finance operations (delegated access control when granted).', TRUE, TRUE),
  ('hr', 'HR / People Ops', 'Employee directory, attendance, leave, documents, onboarding, and payroll.', TRUE, TRUE),
  ('recruiter', 'Recruiter', 'Full recruiting lifecycle across assigned jobs, candidates, pipeline, and interviews.', TRUE, TRUE),
  ('hiring_manager', 'Hiring Manager', 'Team visibility, interview review, leave/attendance approvals for direct reports.', TRUE, TRUE),
  ('coordinator', 'Recruiting / Ops Coordinator', 'Interview scheduling, pipeline coordination, and HR ops support.', TRUE, TRUE),
  ('interviewer', 'Interviewer', 'Focused read-only candidate & interview access for submitting scorecards/feedback.', TRUE, TRUE),
  ('employee', 'Employee', 'Self-service attendance, leave, timesheets, documents, payslips, and chat.', TRUE, TRUE),
  ('user', 'Basic User', 'Minimal read-only workspace access.', TRUE, TRUE)
ON CONFLICT (role_key) DO NOTHING;

-- 5. Seed Default User Groups (idempotent)
INSERT INTO user_groups (slug, name, description, is_system, is_active) VALUES
  ('all_employees', 'All Employees', 'Baseline group for every active employee in the workspace.', TRUE, TRUE),
  ('recruiting_team', 'Recruiting Team', 'Recruiters and coordinators managing jobs, candidates, and interviews.', TRUE, TRUE),
  ('hr_people_ops', 'HR & People Ops', 'Human resources, onboarding, documents, and payroll team.', TRUE, TRUE),
  ('hiring_managers', 'Hiring Managers', 'People managers and interview panel leads.', TRUE, TRUE),
  ('interviewers', 'Interview Panel', 'Technical and functional interviewers with scorecard-focused access.', TRUE, TRUE),
  ('leadership', 'Workspace Leadership', 'Workspace owners and administrators.', TRUE, TRUE)
ON CONFLICT (slug) DO NOTHING;

-- Bind default system group roles
INSERT INTO user_group_roles (group_id, role_key)
SELECT g.id, r.role_key
FROM (VALUES
  ('recruiting_team', 'recruiter'),
  ('hr_people_ops', 'hr'),
  ('hiring_managers', 'hiring_manager'),
  ('interviewers', 'interviewer')
) AS r(slug, role_key)
JOIN user_groups g ON g.slug = r.slug
ON CONFLICT (group_id, role_key) DO NOTHING;

-- 6. Safe, Idempotent Backfill for Existing Users
-- Backfill departments from legacy users.department text column (if present)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'department'
  ) THEN
    INSERT INTO departments (name)
    SELECT DISTINCT TRIM(department)
    FROM users
    WHERE department IS NOT NULL AND TRIM(department) <> ''
    ON CONFLICT (name) DO NOTHING;

    UPDATE users u
    SET department_id = d.id
    FROM departments d
    WHERE u.department_id IS NULL
      AND u.department IS NOT NULL
      AND LOWER(TRIM(u.department)) = LOWER(d.name);
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'work_location'
  ) THEN
    INSERT INTO locations (name)
    SELECT DISTINCT TRIM(work_location)
    FROM users
    WHERE work_location IS NOT NULL AND TRIM(work_location) <> ''
    ON CONFLICT (name) DO NOTHING;

    UPDATE users u
    SET location_id = l.id
    FROM locations l
    WHERE u.location_id IS NULL
      AND u.work_location IS NOT NULL
      AND LOWER(TRIM(u.work_location)) = LOWER(l.name);
  END IF;
END $$;

-- Seed baseline default business unit
INSERT INTO business_units (name, code) VALUES ('Core Operations', 'CORE')
ON CONFLICT (name) DO NOTHING;

-- Auto-assign existing active non-bot users to matching default groups (never duplicates)
INSERT INTO user_group_members (group_id, user_id)
SELECT g.id, u.id
FROM users u
JOIN user_groups g ON g.slug = 'all_employees'
WHERE COALESCE(u.is_active, TRUE) = TRUE
  AND LOWER(u.email) <> 'recruitment-bot@aasthix.invalid'
ON CONFLICT (group_id, user_id) DO NOTHING;

INSERT INTO user_group_members (group_id, user_id)
SELECT g.id, u.id
FROM users u
JOIN user_groups g ON (
  (LOWER(u.role) IN ('workspace_owner', 'owner', 'admin', 'administrator') AND g.slug = 'leadership')
  OR (LOWER(u.role) = 'hr' AND g.slug = 'hr_people_ops')
  OR (LOWER(u.role) IN ('recruiter', 'coordinator') AND g.slug = 'recruiting_team')
  OR (LOWER(u.role) IN ('hiring_manager', 'manager') AND g.slug = 'hiring_managers')
  OR (LOWER(u.role) = 'interviewer' AND g.slug = 'interviewers')
)
WHERE COALESCE(u.is_active, TRUE) = TRUE
  AND LOWER(u.email) <> 'recruitment-bot@aasthix.invalid'
ON CONFLICT (group_id, user_id) DO NOTHING;
