import AccessGate from "@/components/AccessGate";
import AiInterviewSettingsForm from "@/components/ai-interviews/AiInterviewSettingsForm";

export default function AiInterviewSettingsPage() {
  return (
    <AccessGate permissionKey="ai_interviews.update">
      <div className="mx-auto max-w-4xl space-y-5">
        <div>
          <h1 className="text-2xl font-bold text-[var(--ats-text)]">
            AI Interview Settings
          </h1>
          <p className="mt-1 text-sm text-[var(--ats-text-muted)]">
            Manage workspace defaults for adaptive AI interviews, recording retention, and proctoring warning thresholds.
          </p>
        </div>
        <AiInterviewSettingsForm />
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
          Gaze, face-presence, and contradiction signals are approximate review
          aids. They remain separate from performance scoring and must never
          automatically reject a candidate.
        </div>
      </div>
    </AccessGate>
  );
}
