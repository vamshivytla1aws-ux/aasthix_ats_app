// Keep the history rows while showing at most one live reminder for a scheduled interview.
export function currentInterviewAlert(alert: string, application: string) {
  return `(${alert}.type NOT IN ('upcoming', 'ongoing') OR
    (${application}.stage = 'Interview' AND ${application}.interview_scheduled
      AND COALESCE(${application}.interview_substatus, 'scheduled') = 'scheduled'
      AND ${alert}.expires_at = ${application}.interview_datetime + INTERVAL '1 hour'
      AND ${alert}.type = CASE WHEN ${application}.interview_datetime > NOW() THEN 'upcoming' ELSE 'ongoing' END))`;
}
