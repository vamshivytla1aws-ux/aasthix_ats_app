import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import {
  clampJsonMetadata,
  detectMediaMimeFromMagicBytes,
  normalizeAnswerAudioMimeType,
  normalizeRecordingMimeType,
  readBoundedBody,
  safeUploadErrorMessage,
  shouldIncludePublicUrl,
  PayloadTooLargeError,
} from "@/lib/aiInterviews/security";
import {
  evaluateAnswer,
  generateFinalEvaluation,
} from "@/lib/aiInterviews/provider";
import {
  analyseAndGenerateNext,
  updateAdaptiveState,
  type AdaptiveAnswerAnalysis,
  type AdaptiveState,
} from "@/lib/aiInterviews/adaptive";
import { createInterviewSchema } from "@/lib/aiInterviews/schemas";
import { aiInterviewConfig } from "@/lib/aiInterviews/config";

function readRepo(rel: string) {
  return fs.readFileSync(path.join(process.cwd(), rel), "utf8");
}

describe("AI Interviews Batch 1–4 security & routing invariants", () => {
  it("restricts middleware allowlist to /ai-interview and /ai-interview/ (not /ai-interviews)", () => {
    const mw = readRepo("middleware.ts");
    expect(mw).toContain('pathname === "/ai-interview"');
    expect(mw).toContain('pathname.startsWith("/ai-interview/")');
    expect(mw).not.toContain('pathname.startsWith("/ai-interview") ||');
  });

  it("orders next.config.mjs catch-all before /test and /ai-interview no-referrer headers", () => {
    const cfg = readRepo("next.config.mjs");
    const catchAllIdx = cfg.indexOf('source: "/(.*)"');
    const testIdx = cfg.indexOf('source: "/test/:path*"');
    const aiIdx = cfg.indexOf('source: "/ai-interview/:path*"');
    expect(catchAllIdx).toBeGreaterThan(-1);
    expect(testIdx).toBeGreaterThan(catchAllIdx);
    expect(aiIdx).toBeGreaterThan(catchAllIdx);
    expect(cfg).toContain('"Referrer-Policy", value: "no-referrer"');
  });

  it("fixes cancel metadata_json column, observer RBAC, expiry check, and HS256 pin", () => {
    const cancel = readRepo("app/api/ai-interview/cancel/route.ts");
    expect(cancel).toContain("metadata_json");
    expect(cancel).not.toMatch(/occurred_at,\s*metadata\)/);

    const access = readRepo("lib/aiInterviews/access.ts");
    expect(access).toContain("observer");
    expect(access).toContain('access.role === "owner"');
    expect(access).toContain("ai.expires_at > NOW()");

    const token = readRepo("lib/aiInterviews/token.ts");
    expect(token).toContain('algorithms: ["HS256"]');

    const patchRoute = readRepo("app/api/ai-interviews/[id]/route.ts");
    expect(patchRoute).toContain('permissions["ai_interviews.review"]');
    expect(patchRoute).not.toContain("RETURNING *");
  });

  it("keeps public_url gated and removes raw HTML tags from inviteEmail paragraphs", () => {
    const emailSrc = readRepo("lib/aiInterviews/inviteEmail.ts");
    expect(emailSrc).not.toContain("<strong>");
    expect(emailSrc).not.toContain("<br>");
    expect(emailSrc).not.toContain("<em>");
    expect(shouldIncludePublicUrl({}, true)).toBe(false);
    expect(shouldIncludePublicUrl({}, false)).toBe(true);
    expect(shouldIncludePublicUrl({ include_link: true }, true)).toBe(true);
  });

  it("keeps CandidateAiInterviewRoom video mounted during preparing and uses teal theme", () => {
    const room = readRepo("components/ai-interviews/CandidateAiInterviewRoom.tsx");
    expect(room).not.toContain("if (preparing)\n    return");
    expect(room).not.toContain("if (preparing)\r\n    return");
    expect(room).toContain("#0d3b38");
    expect(room).toContain("role=\"dialog\"");
    expect(room).toContain("deadlineRef");
  });
});

describe("lib/aiInterviews/security helpers", () => {
  it("allowlists recording and answer audio MIME types and rejects HTML/SVG", () => {
    expect(normalizeRecordingMimeType("video/webm;codecs=vp9,opus")).toBe("video/webm");
    expect(normalizeRecordingMimeType("video/mp4")).toBe("video/mp4");
    expect(normalizeRecordingMimeType("text/html")).toBeNull();
    expect(normalizeRecordingMimeType("image/svg+xml")).toBeNull();
    expect(normalizeAnswerAudioMimeType("audio/webm;codecs=opus")).toBe("audio/webm");
    expect(normalizeAnswerAudioMimeType("application/javascript")).toBeNull();
  });

  it("detects WebM, MP4, Ogg, WAV, and rejects plain text/HTML bytes", () => {
    expect(detectMediaMimeFromMagicBytes(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01]))).toBe("video/webm");
    expect(detectMediaMimeFromMagicBytes(Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]))).toBe("video/mp4");
    expect(detectMediaMimeFromMagicBytes(Buffer.from("OggS\x00\x02"))).toBe("audio/ogg");
    expect(detectMediaMimeFromMagicBytes(Buffer.from("<html><script>alert(1)</script></html>"))).toBeNull();
  });

  it("enforces bounded body reads before OOM buffering", async () => {
    const req = new Request("http://localhost/upload", {
      method: "POST",
      headers: { "content-length": "500" },
      body: Buffer.alloc(500, 1),
    });
    await expect(readBoundedBody(req, 100)).rejects.toBeInstanceOf(PayloadTooLargeError);

    const streamReq = new Request("http://localhost/upload", {
      method: "POST",
      // @ts-expect-error -- Node undici requires duplex for ReadableStream Request bodies
      duplex: "half",
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(60));
          controller.enqueue(new Uint8Array(60));
          controller.close();
        },
      }),
    });
    await expect(readBoundedBody(streamReq, 100)).rejects.toBeInstanceOf(PayloadTooLargeError);

    const okReq = new Request("http://localhost/upload", {
      method: "POST",
      body: Buffer.from("hello"),
    });
    expect((await readBoundedBody(okReq, 100)).toString()).toBe("hello");
  });

  it("clamps oversized event metadata and masks unknown upload errors", () => {
    expect(clampJsonMetadata({ ok: true })).toEqual({ ok: true });
    expect(clampJsonMetadata({ big: "x".repeat(5000) }, 128)).toEqual({ truncated: true });
    expect(safeUploadErrorMessage(new Error("EACCES /secret/path"), "Fallback")).toEqual({
      status: 400,
      message: "Fallback",
    });
    expect(safeUploadErrorMessage(new PayloadTooLargeError(), "Fallback").status).toBe(413);
  });
});

describe("AI Interviews Batch 2 honest scoring, config & adaptive fixes", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("defaults createInterviewSchema send_email to false", () => {
    const parsed = createInterviewSchema.parse({
      job_id: 1,
      candidate_id: 2,
      title: "Backend Interview",
      expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    });
    expect(parsed.send_email).toBe(false);
  });

  it("guards invalid numeric env vars in aiInterviewConfig dynamically", () => {
    vi.stubEnv("AI_INTERVIEW_MAX_CHUNK_BYTES", "not-a-number");
    vi.stubEnv("AI_INTERVIEW_VIDEO_RETENTION_COUNT", "9");
    expect(Number.isFinite(aiInterviewConfig.maxChunkBytes)).toBe(true);
    expect(aiInterviewConfig.videoRetentionCount).toBe(9);
  });

  it("never awards word-count fallback scores or auto-recommends on OpenAI failure", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    const ans = await evaluateAnswer({
      question: "Explain Postgres indexing",
      expectedPoints: ["B-tree", "Selectivity"],
      maxScore: 10,
      transcript: "word ".repeat(120),
    });
    expect(ans.score).toBe(0);
    expect(ans.model).toBe("manual_review_required");
    expect(ans.manualReviewRequired).toBe(true);

    const final = await generateFinalEvaluation({
      title: "Engineer",
      answers: [{ question: "Q1", percentage: 95, transcript: "foo" }],
    });
    expect(final.overallScore).toBe(0);
    expect(final.recommendation).toBe("HOLD_FOR_REVIEW");
    expect(final.model).toBe("manual_review_required");
  });

  it("increments topicFollowUps for VERIFY_PROJECT_CLAIM and uses moving coverage average", async () => {
    const baseState: AdaptiveState = {
      currentDifficulty: "ADVANCED",
      questionsAsked: 1,
      maximumQuestions: 7,
      consecutiveStrongAnswers: 0,
      consecutiveWeakAnswers: 0,
      skillsCovered: [{ skill: "SQL", coverage: 0, confidence: "LOW", questionsAsked: 0 }],
      skillsRemaining: ["SQL"],
      projectsCovered: [],
      unverifiedClaims: [],
      previousAnswerSummary: "",
      previousAnswerScore: null,
      fallbackQuestion: {
        strategy: "TEST_TROUBLESHOOTING",
        question: "Describe a SQL issue you solved.",
        skill: "SQL",
        projectName: null,
        difficulty: "ADVANCED",
        sourceType: "FALLBACK",
        sourceReference: "SQL",
        reasonForAsking: "Fallback",
        expectedSignals: ["Diagnosis"],
        maximumAnswerSeconds: 180,
      },
      strategyCounts: { mandatory: 0, project: 0, scenario: 0, followUp: 0 },
      topicFollowUps: {},
    };
    const mkAnalysis = (score: number): AdaptiveAnswerAnalysis => ({
      answerSummary: "ok",
      score,
      technicalAccuracy: score,
      practicalEvidence: score,
      depth: score,
      clarity: score,
      answeredExpectedSignals: [],
      missingExpectedSignals: [],
      vagueClaims: [],
      contradictions: [],
      newRelevantTopics: [],
      claimsRequiringVerification: [],
      recommendedNextStrategy: "TEST_MANDATORY_JD_SKILL",
      recommendedDifficulty: "ADVANCED",
    });

    const afterStrong = updateAdaptiveState(baseState, mkAnalysis(10), "SQL", "Ledger", "VERIFY_PROJECT_CLAIM");
    expect(afterStrong.topicFollowUps?.SQL).toBe(1);
    expect(afterStrong.skillsCovered[0].coverage).toBe(100);

    const afterWeak = updateAdaptiveState(afterStrong, mkAnalysis(0), "SQL", "Ledger", "VERIFY_PROJECT_CLAIM");
    expect(afterWeak.topicFollowUps?.SQL).toBe(2);
    expect(afterWeak.skillsCovered[0].coverage).toBe(50);
    expect(afterWeak.skillsCovered[0].confidence).toBe("MEDIUM");

    vi.stubEnv("OPENAI_API_KEY", "");
    const fallbackTurn = await analyseAndGenerateNext({
      context: {
        resumeSource: "NONE",
        jobContext: {
          title: "Backend",
          minimumExperienceYears: null,
          preferredExperienceYears: null,
          mandatorySkills: [{ name: "SQL", priority: "CRITICAL", requiredDepth: "ADVANCED" }],
          optionalSkills: [],
          responsibilities: [],
          tools: [],
          domain: [],
          leadershipExpectations: [],
        },
        candidateContext: {
          totalExperienceYears: null,
          relevantExperienceYears: null,
          currentRole: "",
          skills: [],
          projects: [],
        },
        skillMatch: [],
        sourceQuality: "LIMITED",
      },
      config: {
        maxQuestions: 7,
        projectQuestionsEnabled: false,
        minProjectQuestions: 0,
        maxFollowUpsPerTopic: 2,
        scenarioPercentage: 15,
        codingEnabled: false,
        behavioralEnabled: false,
        allowFundamentalsForSenior: false,
        recruiterExperienceOverride: null,
      },
      state: afterWeak,
      question: baseState.fallbackQuestion,
      transcript: "word ".repeat(80),
      remainingSeconds: 600,
      questionsAsked: [baseState.fallbackQuestion.question],
    });
    expect(fallbackTurn.mode).toBe("RULE_BASED");
    expect(fallbackTurn.analysis.score).toBe(0);
  });
});

describe("Migration 0137_ai_interviews_indexes_and_checks.sql (PGlite)", () => {
  it("applies idempotently and supports PARTIAL transcription & CANCELLED evaluation statuses", async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        CREATE TABLE users (id BIGSERIAL PRIMARY KEY, full_name TEXT, email TEXT);
        CREATE TABLE jobs (id BIGSERIAL PRIMARY KEY, title TEXT);
        CREATE TABLE candidates (id BIGSERIAL PRIMARY KEY, full_name TEXT);
        CREATE TABLE applications (id BIGSERIAL PRIMARY KEY);
      `);
      await db.exec(readRepo("migrations/0092_ai_interviews.sql"));
      await db.exec(readRepo("migrations/0095_adaptive_ai_interviews.sql"));
      await db.exec(`CREATE TABLE IF NOT EXISTS user_invites (id BIGSERIAL PRIMARY KEY, revoked_at TIMESTAMPTZ, accepted_at TIMESTAMPTZ, expires_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW());
        CREATE TABLE IF NOT EXISTS messages (id BIGSERIAL PRIMARY KEY, conversation_id BIGINT, parent_message_id BIGINT, created_at TIMESTAMPTZ DEFAULT NOW());
        CREATE TABLE IF NOT EXISTS conversation_members (user_id BIGINT, conversation_id BIGINT, last_read_at TIMESTAMPTZ);`);
      await db.exec(readRepo("migrations/0096_reliability_access_manual_questions_chat.sql"));
      await db.exec(readRepo("migrations/0100_ai_interview_desktop_snapshots.sql"));
      await db.exec(readRepo("migrations/0103_ai_interview_incident_snapshots.sql"));

      const mig0137 = readRepo("migrations/0137_ai_interviews_indexes_and_checks.sql");
      // Run twice to verify full idempotency.
      await db.exec(mig0137);
      await db.exec(mig0137);

      await db.exec(`
        INSERT INTO users (full_name, email) VALUES ('Recruiter', 'r@example.com');
        INSERT INTO jobs (title) VALUES ('Engineer');
        INSERT INTO candidates (full_name) VALUES ('Candidate');
        INSERT INTO ai_interviews (job_id, candidate_id, created_by_user_id, secure_token_hash, title, expires_at, transcription_status, evaluation_status)
        VALUES (1, 1, 1, repeat('a', 64), 'Test', NOW() + INTERVAL '1 day', 'PARTIAL', 'CANCELLED');
      `);

      const idxRes = await db.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname IN ('ai_interviews_token_hash_idx', 'ai_interviews_expires_at_idx', 'ai_interview_evaluations_interview_version_uidx')`
      );
      const names = idxRes.rows.map((r) => r.indexname);
      expect(names).not.toContain("ai_interviews_token_hash_idx");
      expect(names).toContain("ai_interviews_expires_at_idx");
      expect(names).toContain("ai_interview_evaluations_interview_version_uidx");

      // Duplicate evaluation_version must be blocked.
      await db.exec(`
        INSERT INTO ai_interview_evaluations (interview_id, evaluation_version, model_provider, model_name, technical_score, communication_score, experience_relevance_score, overall_score, summary, recommendation)
        VALUES (1, 'v1', 'openai', 'gpt-test', 80, 80, 80, 80, 'ok', 'PROCEED');
      `);
      await expect(
        db.exec(`
          INSERT INTO ai_interview_evaluations (interview_id, evaluation_version, model_provider, model_name, technical_score, communication_score, experience_relevance_score, overall_score, summary, recommendation)
          VALUES (1, 'v1', 'openai', 'gpt-test', 70, 70, 70, 70, 'dup', 'HOLD_FOR_REVIEW');
        `)
      ).rejects.toThrow();
    } finally {
      await db.close();
    }
  }, 25_000);
});
