import { getAiModelConfig } from "@/lib/ai/modelConfig";

function intEnv(name: string, fallback: number, min: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return Math.max(min, fallback);
  const num = Number(raw);
  return Number.isFinite(num) ? Math.max(min, Math.floor(num)) : Math.max(min, fallback);
}

export const aiInterviewConfig = {
  get enabled() {
    return process.env.AI_INTERVIEW_ENABLED !== "false";
  },
  get recordingEnabled() {
    return process.env.AI_INTERVIEW_RECORDING_ENABLED !== "false";
  },
  get screenShareEnabled() {
    return process.env.AI_INTERVIEW_SCREEN_SHARE_ENABLED === "true";
  },
  get faceMonitoringEnabled() {
    return process.env.AI_INTERVIEW_FACE_MONITORING_ENABLED !== "false";
  },
  get gazeMonitoringEnabled() {
    return process.env.AI_INTERVIEW_GAZE_MONITORING_ENABLED !== "false";
  },
  get fullscreenRequired() {
    return process.env.AI_INTERVIEW_FULLSCREEN_REQUIRED !== "false";
  },
  get videoRetentionCount() {
    return intEnv("AI_INTERVIEW_VIDEO_RETENTION_COUNT", 3, 0);
  },
  get recordingRoot() {
    return process.env.AI_INTERVIEW_RECORDING_ROOT || "/data/ai-interviews";
  },
  get model() {
    return getAiModelConfig().interviewQuestionModel;
  },
  get evaluationModel() {
    return getAiModelConfig().interviewEvaluationModel;
  },
  get transcriptionModel() {
    return getAiModelConfig().interviewTranscriptionModel;
  },
  get fallbackReviewModel() {
    return getAiModelConfig().fallbackReviewModel;
  },
  get fallbackReviewEnabled() {
    const mc = getAiModelConfig();
    return mc.fallbackReviewEnabled && mc.maxFallbackReviewsPerRequest > 0;
  },
  get transcriptionMode() {
    return getAiModelConfig().transcriptionMode;
  },
  get transcriptionMinChars() {
    return getAiModelConfig().transcriptionMinChars;
  },
  get lookAwayWarningLimit() {
    return intEnv("AI_INTERVIEW_LOOK_AWAY_WARNING_LIMIT", 5, 1);
  },
  get tabSwitchWarningLimit() {
    return intEnv("AI_INTERVIEW_TAB_SWITCH_WARNING_LIMIT", 3, 1);
  },
  get maxChunkBytes() {
    return intEnv("AI_INTERVIEW_MAX_CHUNK_BYTES", 8_000_000, 256_000);
  },
  get maxRecordingBytes() {
    return intEnv("AI_INTERVIEW_MAX_RECORDING_BYTES", 1_500_000_000, 10_000_000);
  },
  get maxSnapshotBytes() {
    return intEnv("AI_INTERVIEW_MAX_SNAPSHOT_BYTES", 3_000_000, 100_000);
  },
  get maxAnswerAudioBytes() {
    return intEnv("AI_INTERVIEW_MAX_ANSWER_AUDIO_BYTES", 20_000_000, 500_000);
  },
  get storeCandidateIp() {
    return process.env.AI_INTERVIEW_STORE_IP === "true";
  },
};

export function requireAiInterviewEnabled() {
  if (!aiInterviewConfig.enabled) {
    throw Object.assign(new Error("AI Interviews are disabled."), { status: 404 });
  }
}
