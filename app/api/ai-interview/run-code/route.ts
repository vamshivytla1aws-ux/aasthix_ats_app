import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { requireCandidateInterview } from "@/lib/aiInterviews/access";
import { checkAiInterviewRateLimit } from "@/lib/aiInterviews/security";
import { parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_CODE_LENGTH = 32_000;
const MAX_TEST_CASES = 20;
const PISTON_TIMEOUT_MS = 10_000;

const languageVersions: Record<string, { language: string; version: string }> = {
  python: { language: "python", version: "3.10.0" },
  javascript: { language: "javascript", version: "18.15.0" },
  typescript: { language: "typescript", version: "5.0.3" },
  java: { language: "java", version: "15.0.2" },
  cpp: { language: "c++", version: "10.2.0" },
  go: { language: "go", version: "1.16.2" },
  rust: { language: "rust", version: "1.68.2" },
  sql: { language: "sqlite3", version: "3.36.0" },
};

type TestCase = { input?: string; expectedOutput?: string; is_hidden?: boolean; isHidden?: boolean; hidden?: boolean };

export async function POST(request: Request) {
  const interview = await requireCandidateInterview();
  if (!interview) {
    return NextResponse.json({ error: "Invalid interview session" }, { status: 401 });
  }
  const limited = checkAiInterviewRateLimit(request, "run-code", interview.id, 15, 60_000);
  if (limited) return limited;
  if (interview.status !== "IN_PROGRESS") {
    return NextResponse.json({ error: "Interview is not in progress" }, { status: 409 });
  }

  const body = await request.json().catch(() => null) as { code?: unknown; questionId?: unknown } | null;
  const code = typeof body?.code === "string" ? body.code : "";
  const questionId = parsePositiveInt(body?.questionId);

  if (!code || !questionId) {
    return NextResponse.json({ error: "Missing code or questionId" }, { status: 400 });
  }
  if (code.length > MAX_CODE_LENGTH) {
    return NextResponse.json({ error: `Code exceeds maximum size (${MAX_CODE_LENGTH} chars).` }, { status: 400 });
  }

  const qRes = await query(
    `SELECT coding_language, test_cases_json
     FROM ai_interview_questions
     WHERE id = $1 AND interview_id = $2
     LIMIT 1`,
    [questionId, interview.id]
  );
  if (!qRes.rowCount) {
    return NextResponse.json({ error: "Question not found for this interview" }, { status: 404 });
  }

  const questionRow = qRes.rows[0] as { coding_language?: string | null; test_cases_json?: TestCase[] | null };
  const language = String(questionRow.coding_language || "python").toLowerCase();
  const config = languageVersions[language];
  if (!config) {
    return NextResponse.json({ error: "Unsupported language" }, { status: 400 });
  }

  const storedCases = Array.isArray(questionRow.test_cases_json) ? questionRow.test_cases_json : [];
  const casesToRun: TestCase[] = storedCases.length > 0
    ? storedCases.slice(0, MAX_TEST_CASES)
    : [{ input: "", expectedOutput: "" }];

  try {
    const results = [];

    for (const tc of casesToRun) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), PISTON_TIMEOUT_MS);
      let response: Response;
      try {
        response = await fetch("https://emkc.org/api/v2/piston/execute", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            language: config.language,
            version: config.version,
            files: [{ content: code }],
            stdin: String(tc.input || ""),
          }),
        });
      } finally {
        clearTimeout(timeout);
      }

      if (!response.ok) {
        throw new Error("Failed to execute code via Piston API");
      }

      const data = await response.json();

      const compileError = data.compile?.output || "";
      const runOutput = data.run?.output || "";
      const runStderr = data.run?.stderr || "";
      const runStdout = data.run?.stdout || "";
      const exitCode = Number(data.run?.code ?? 0);

      let passed: boolean;
      if (tc.expectedOutput) {
        const actualNorm = String(runStdout).trim();
        const expectedNorm = String(tc.expectedOutput).trim();
        passed = actualNorm === expectedNorm && exitCode === 0 && !compileError;
      } else {
        passed = exitCode === 0 && !compileError;
      }

      const isHidden = Boolean(tc.is_hidden || tc.isHidden || tc.hidden);
      results.push({
        hidden: isHidden,
        input: isHidden ? undefined : (tc.input || ""),
        expectedOutput: isHidden ? undefined : (tc.expectedOutput || ""),
        passed,
        compileError: isHidden ? (compileError ? "Compilation error" : "") : compileError,
        runOutput: isHidden ? undefined : runOutput,
        runStdout: isHidden ? undefined : runStdout,
        runStderr: isHidden ? undefined : runStderr,
        exitCode,
      });
    }

    return NextResponse.json({ results });
  } catch (error) {
    console.error("[ai-interview/run-code] failed", error);
    const timedOut = error instanceof Error && error.name === "AbortError";
    return NextResponse.json(
      { error: timedOut ? "Code execution timed out." : "Code execution failed" },
      { status: timedOut ? 504 : 500 }
    );
  }
}
