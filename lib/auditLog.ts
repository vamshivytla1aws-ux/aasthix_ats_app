import { query } from "@/lib/db";

export type AuditAction =
  | "auth.login"
  | "auth.logout"
  | "auth.signup"
  | "auth.invite.created"
  | "auth.invite.accepted"
  | "rbac.role_updated"
  | "rbac.permissions_updated"
  | "contextual_ai.chat"
  | "application_email.sent"
  | "candidates.gdpr.export"
  | "candidates.gdpr.erase"
  | "candidates.salary.viewed"
  | "candidates.csv.export"
  | "admin.password_reset"
  | "application.assigned"
  | "application.bulk_assigned"
  | "application.bulk_created"
  | "application.deleted"
  | "candidate.deleted"
  | "job.created"
  | "job.updated"
  | "job.status_changed"
  | "job.deleted"
  | "job.bulk_deleted"
  | "job.cloned"
  | "job.team_updated"
  | "job.jd_sent"
  | "client.created"
  | "client.updated"
  | "client.deleted"
  | "client.placement_fee.created"
  | "client.placement_fee.updated"
  | "client.placement_fee.deleted"
  | "client.portal_invite.created"
  | "client.portal_invite.revoked"
  | "client.renewal_alerts.run"
  | "sticky_note.created"
  | "sticky_note.deleted"
  | "candidate_note.created"
  | "chat.external_invite.created"
  | "chat.external_invite.revoked"
  | "chat.members.added"
  | "chat.member.removed"
  | "team_calendar.event_created"
  | "team_calendar.event_updated"
  | "team_calendar.event_cancelled"
  | "hrms.employee.permanently_deleted"
  | "whatsapp.message_sent"
  | "whatsapp.opt_in_updated"
  | "whatsapp.opted_out_keyword"
  | "whatsapp.settings_updated";

export async function writeAuditLog(params: {
  actorUserId: number | null;
  action: AuditAction | string;
  metadata?: Record<string, unknown>;
}) {
  try {
    await query(
      `INSERT INTO app_audit_events (actor_user_id, action, metadata)
       VALUES ($1, $2, $3::jsonb)`,
      [params.actorUserId, params.action, JSON.stringify(params.metadata ?? {})]
    );
  } catch (e) {
    console.error("writeAuditLog failed", e);
  }
}
