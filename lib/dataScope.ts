/**
 * Schema-safe recursive reporting-subtree CTE.
 * Uses `to_jsonb(u)->>'reporting_manager_user_id'` so PostgreSQL never fails at
 * plan time on pre-0142 databases or minimal schemas without that column, while
 * resolving full multi-level reporting trees whenever the column is present.
 */
export function teamSubtreeUserIdsSql(managerParam: string) {
  return `(
    WITH RECURSIVE team_tree AS (
      SELECT id FROM users WHERE id = ${managerParam}::bigint
      UNION
      SELECT u.id FROM users u
      JOIN team_tree tt ON (
        CASE
          WHEN (to_jsonb(u)->>'reporting_manager_user_id') ~ '^[0-9]+$'
          THEN (to_jsonb(u)->>'reporting_manager_user_id')::bigint
          ELSE NULL
        END
      ) = tt.id
    )
    SELECT id FROM team_tree
  )`;
}

export function jobAccessPredicate(alias: string, userParam: string) {
  const teamIds = teamSubtreeUserIdsSql(userParam);
  return `EXISTS (
    SELECT 1 FROM users scope_user
    WHERE scope_user.id = ${userParam}::bigint
      AND (
        lower(scope_user.role) IN ('workspace_owner', 'owner')
        OR COALESCE(scope_user.access_scope, 'own') = 'all'
        OR ${alias}.created_by_user_id = ${userParam}::bigint
        OR (
          COALESCE(scope_user.access_scope, 'own') = 'team'
          AND ${alias}.created_by_user_id IN ${teamIds}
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
  const teamIds = teamSubtreeUserIdsSql(userParam);
  return `EXISTS (
    SELECT 1 FROM users scope_user
    WHERE scope_user.id = ${userParam}::bigint
      AND (
        lower(scope_user.role) IN ('workspace_owner', 'owner')
        OR COALESCE(scope_user.access_scope, 'own') = 'all'
        OR ${alias}.created_by_user_id = ${userParam}::bigint
        OR (
          COALESCE(scope_user.access_scope, 'own') = 'team'
          AND ${alias}.created_by_user_id IN ${teamIds}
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
  const teamIds = teamSubtreeUserIdsSql(userParam);
  return `EXISTS (
    SELECT 1 FROM users scope_user
    WHERE scope_user.id = ${userParam}::bigint
      AND (
        lower(scope_user.role) IN ('workspace_owner', 'owner')
        OR COALESCE(scope_user.access_scope, 'own') = 'all'
        OR ${alias}.created_by_user_id = ${userParam}::bigint
        OR (
          COALESCE(scope_user.access_scope, 'own') = 'team'
          AND ${alias}.created_by_user_id IN ${teamIds}
        )
        OR EXISTS (
          SELECT 1 FROM applications scope_app
          WHERE scope_app.candidate_id = ${alias}.id
            AND (
              scope_app.created_by_user_id = ${userParam}::bigint
              OR scope_app.assigned_recruiter_user_id = ${userParam}::bigint
              OR (
                COALESCE(scope_user.access_scope, 'own') = 'team'
                AND scope_app.assigned_recruiter_user_id IN ${teamIds}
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
