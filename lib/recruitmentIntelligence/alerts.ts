import { query } from "../db";
import { audit, transaction } from "./sync";

export async function refreshAlerts() {
  await query(`WITH active AS (
    SELECT ('followup:'||s.id::text||':'||s.status) AS alert_key,
      CASE
        WHEN s.status IN ('SUBMITTED','PENDING_FEEDBACK','SCREENING','INTERVIEW_COMPLETED') THEN 'Client feedback overdue'
        WHEN s.status IN ('SELECTED','OFFER_PENDING') THEN 'Offer decision pending'
        WHEN s.status='OFFER_RELEASED' THEN 'Offer acceptance pending'
        ELSE 'Joining confirmation pending'
      END AS alert_type,
      s.id AS submission_id,s.recruiter_user_id AS owner_user_id,
      CASE WHEN s.submitted_on<((NOW() AT TIME ZONE 'Asia/Kolkata')::date-7) THEN 'urgent' ELSE 'attention' END AS severity
    FROM recruitment_sheet_submissions s
    JOIN recruitment_sheet_source src ON src.id=s.source_id
    WHERE s.missing_since IS NULL AND
      (
        s.status IN ('SELECTED','OFFER_PENDING','OFFER_RELEASED','OFFER_ACCEPTED','JOINING_PENDING')
        OR (s.status IN ('SUBMITTED','PENDING_FEEDBACK','SCREENING','INTERVIEW_COMPLETED') AND
          GREATEST(s.submitted_on::timestamp AT TIME ZONE 'Asia/Kolkata',
            COALESCE((SELECT MAX(detected_at) FROM recruitment_sheet_changes h
              WHERE h.submission_id=s.id AND h.previous_status<>h.current_status),'-infinity'))
          < NOW()-(src.overdue_hours * INTERVAL '1 hour'))
      )
    UNION ALL
    SELECT 'sync:failed','Latest Sheet sync failed',NULL,NULL,'urgent'
    WHERE (SELECT NOT ok FROM recruitment_sheet_sync_runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1)
  ), upserted AS (
    INSERT INTO recruitment_followup_alerts(alert_key,alert_type,submission_id,owner_user_id,severity)
      SELECT alert_key,alert_type,submission_id,owner_user_id,severity FROM active
      ON CONFLICT(alert_key) DO UPDATE SET
        owner_user_id=EXCLUDED.owner_user_id,last_seen_at=NOW(),severity=EXCLUDED.severity,
        acknowledged_at=CASE WHEN recruitment_followup_alerts.resolved_at IS NULL AND
          recruitment_followup_alerts.owner_user_id IS NOT DISTINCT FROM EXCLUDED.owner_user_id
          THEN recruitment_followup_alerts.acknowledged_at END,resolved_at=NULL
  )
  UPDATE recruitment_followup_alerts SET resolved_at=NOW() WHERE resolved_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM active WHERE active.alert_key=recruitment_followup_alerts.alert_key)`, []);
}

export async function listAlerts(all: boolean, userId: number) {
  return (await query(`SELECT a.alert_key,a.alert_type,a.severity,a.acknowledged_at,s.source_no,s.client,s.role
    FROM recruitment_followup_alerts a LEFT JOIN recruitment_sheet_submissions s ON s.id=a.submission_id
    WHERE a.resolved_at IS NULL AND ($1::boolean OR s.recruiter_user_id=$2::bigint)
    ORDER BY a.acknowledged_at NULLS FIRST,a.severity DESC,a.last_seen_at DESC LIMIT 100`, [all, userId])).rows;
}

export async function acknowledgeAlert(key: string, all: boolean, userId: number) {
  return transaction(async db => {
    const result = await db.query(`UPDATE recruitment_followup_alerts a SET acknowledged_at=NOW()
      WHERE a.alert_key=$1 AND a.resolved_at IS NULL AND ($2::boolean OR EXISTS (
       SELECT 1 FROM recruitment_sheet_submissions s WHERE s.id=a.submission_id AND s.recruiter_user_id=$3
      )) RETURNING a.alert_key`, [key, all, userId]);
    if (!result.rowCount) return false;
    await audit(db, userId, "alert.acknowledged", { key });
    return true;
  });
}
