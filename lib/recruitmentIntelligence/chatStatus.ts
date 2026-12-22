// Pass the authenticated viewer as a parameter. Only the author sees pending state and retry controls.
export function questionStatusSql(viewer: string) {
  return `CASE WHEN m.sender_id=${viewer}::bigint AND m.deleted_at IS NULL THEN (
    SELECT CASE WHEN r.finished_at IS NULL THEN CASE WHEN r.started_at IS NULL THEN 'queued' ELSE 'working' END
      WHEN r.outcome IN ('failed','unanswered') THEN r.outcome ELSE NULL END
    FROM recruitment_bot_mentions r WHERE r.message_id=m.id AND r.conversation_id=m.conversation_id
  ) END AS recruitment_question_status,
  CASE WHEN m.sender_id=${viewer}::bigint AND m.deleted_at IS NULL THEN (
    SELECT r.phase_detail
    FROM recruitment_bot_mentions r WHERE r.message_id=m.id AND r.conversation_id=m.conversation_id AND r.finished_at IS NULL
  ) END AS recruitment_phase_detail,
  CASE WHEN m.sender_id=${viewer}::bigint AND m.deleted_at IS NULL THEN (
    SELECT r.error_detail
    FROM recruitment_bot_mentions r WHERE r.message_id=m.id AND r.conversation_id=m.conversation_id AND r.outcome IN ('failed','unanswered')
  ) END AS recruitment_error_detail`;
}
