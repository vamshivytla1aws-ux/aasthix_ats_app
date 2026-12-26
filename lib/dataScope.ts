export function jobAccessPredicate(alias: string, userParam: string) {
  return `EXISTS (
    SELECT 1 FROM users scope_user
    WHERE scope_user.id = ${userParam}::bigint
      AND (
        lower(scope_user.role) IN ('workspace_owner', 'owner')
        OR COALESCE(scope_user.access_scope, 'own') = 'all'
        OR ${alias}.created_by_user_id = ${userParam}::bigint
        OR (
          COALESCE(scope_user.access_scope, 'own') = 'team'
          AND ${alias}.created_by_user_id IN (
            WITH RECURSIVE team_tree AS (
              SELECT id FROM users WHERE id = ${userParam}::bigint
              UNION
              SELECT u.id FROM users u
              JOIN team_tree tt ON u.reporting_manager_user_id = tt.id
            )
            SELECT id FROM team_tree
          )
        )
        OR EXISTS (
          SELECT 1 FROM job_team scope_jt
          WHERE scope_jt.job_id = ${alias}.id
            AND scope_jt.user_id = ${userParam}::bigint
        )
      )
  )`;
}

/** Strict mutation scope: excludes read-only `observer` job_team members. */
export function jobEditPredicate(alias: string, userParam: string) {
  return `EXISTS (
    SELECT 1 FROM users scope_user
    WHERE scope_user.id = ${userParam}::bigint
      AND (
        lower(scope_user.role) IN ('workspace_owner', 'owner')
        OR COALESCE(scope_user.access_scope, 'own') = 'all'
        OR ${alias}.created_by_user_id = ${userParam}::bigint
        OR (
          COALESCE(scope_user.access_scope, 'own') = 'team'
          AND ${alias}.created_by_user_id IN (
            WITH RECURSIVE team_tree AS (
              SELECT id FROM users WHERE id = ${userParam}::bigint
              UNION
              SELECT u.id FROM users u
              JOIN team_tree tt ON u.reporting_manager_user_id = tt.id
            )
            SELECT id FROM team_tree
          )
        )
        OR EXISTS (
          SELECT 1 FROM job_team scope_jt
          WHERE scope_jt.job_id = ${alias}.id
            AND scope_jt.user_id = ${userParam}::bigint
            AND lower(COALESCE(scope_jt.role, '')) <> 'observer'
        )
      )
  )`;
}

export function candidateAccessPredicate(alias: string, userParam: string) {
  return `EXISTS (
    SELECT 1 FROM users scope_user
    WHERE scope_user.id = ${userParam}::bigint
      AND (
        lower(scope_user.role) IN ('workspace_owner', 'owner')
        OR COALESCE(scope_user.access_scope, 'own') = 'all'
        OR ${alias}.created_by_user_id = ${userParam}::bigint
        OR (
          COALESCE(scope_user.access_scope, 'own') = 'team'
          AND ${alias}.created_by_user_id IN (
            WITH RECURSIVE team_tree AS (
              SELECT id FROM users WHERE id = ${userParam}::bigint
              UNION
              SELECT u.id FROM users u
              JOIN team_tree tt ON u.reporting_manager_user_id = tt.id
            )
            SELECT id FROM team_tree
          )
        )
        OR EXISTS (
          SELECT 1 FROM applications scope_app
          WHERE scope_app.candidate_id = ${alias}.id
            AND (
              scope_app.created_by_user_id = ${userParam}::bigint
              OR scope_app.assigned_recruiter_user_id = ${userParam}::bigint
              OR (
                COALESCE(scope_user.access_scope, 'own') = 'team'
                AND scope_app.assigned_recruiter_user_id IN (
                  WITH RECURSIVE team_tree AS (
                    SELECT id FROM users WHERE id = ${userParam}::bigint
                    UNION
                    SELECT u.id FROM users u
                    JOIN team_tree tt ON u.reporting_manager_user_id = tt.id
                  )
                  SELECT id FROM team_tree
                )
              )
              OR EXISTS (
                SELECT 1 FROM job_team scope_jt
                WHERE scope_jt.job_id = scope_app.job_id
                  AND scope_jt.user_id = ${userParam}::bigint
              )
            )
        )
      )
  )`;
}

/**
 * Parameterized recursive CTE returning a user's own ID plus all direct/indirect reports.
 */
export function teamSubtreeUserIdsSql(managerParam: string) {
  return `(
    WITH RECURSIVE team_tree AS (
      SELECT id FROM users WHERE id = ${managerParam}::bigint
      UNION
      SELECT u.id FROM users u
      JOIN team_tree tt ON u.reporting_manager_user_id = tt.id
    )
    SELECT id FROM team_tree
  )`;
}
