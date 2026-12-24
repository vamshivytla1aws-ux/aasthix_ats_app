import { NextResponse } from "next/server";
import OpenAI from "openai";
import { pool } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { candidateAccessPredicate } from "@/lib/dataScope";
import { parsePositiveInt } from "@/lib/security";
import { getAiModelConfig, withCostControlledModel } from "@/lib/ai/modelConfig";
import { redactResumePiiForAi } from "@/lib/candidates/piiRedaction";

export const runtime = "nodejs";

function sanitizeAnalysisOutput(raw: Record<string, unknown>) {
  // Never store or return PII fields (name, email, phone, dob, address) from LLM output.
  const skills = Array.isArray(raw.skills)
    ? raw.skills.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 60)
    : [];
  const gaps = Array.isArray(raw.gaps)
    ? raw.gaps
        .filter((g): g is Record<string, unknown> => Boolean(g && typeof g === "object"))
        .map((g) => ({
          startDate: g.startDate ? String(g.startDate) : "",
          endDate: g.endDate ? String(g.endDate) : "",
          reason: g.reason ? String(g.reason) : null,
        }))
        .slice(0, 20)
    : [];
  const experience_breakdown = Array.isArray(raw.experience_breakdown)
    ? raw.experience_breakdown
        .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === "object"))
        .map((t) => ({
          technology: String(t.technology || "").trim(),
          years: Number.isFinite(Number(t.years)) ? Number(t.years) : 0,
          percentage_proficiency: Number.isFinite(Number(t.percentage_proficiency))
            ? Math.min(100, Math.max(0, Number(t.percentage_proficiency)))
            : 0,
          is_it: Boolean(t.is_it),
        }))
        .filter((t) => t.technology.length > 0)
        .slice(0, 40)
    : [];
  const summary = typeof raw.summary === "string" && raw.summary.trim() ? raw.summary.trim().slice(0, 800) : null;
  return {
    skills,
    gaps,
    experience_breakdown,
    summary,
    pii_redacted: true,
  };
}

export async function POST(
  _request: Request,
  { params }: { params: { id: string } }
) {
  const auth = await requirePermission("candidates.manage");
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const candidateId = parsePositiveInt(params.id);
  if (!candidateId) {
    return NextResponse.json({ error: "Invalid candidate ID" }, { status: 400 });
  }

  const client = await pool.connect();
  try {
    const result = await client.query(
      `SELECT id, full_name, email, phone, resume_text, ai_resume_analysis
       FROM candidates
       WHERE id = $1
         AND ${candidateAccessPredicate("candidates", "$2")}`,
      [candidateId, auth.access.user_id]
    );

    if (result.rows.length === 0) {
      return NextResponse.json({ error: "Candidate not found" }, { status: 404 });
    }

    const candidate = result.rows[0] as {
      id: number;
      full_name: string | null;
      email: string | null;
      phone: string | null;
      resume_text: string | null;
      ai_resume_analysis: Record<string, unknown> | null;
    };

    if (candidate.ai_resume_analysis) {
      return NextResponse.json({ analysis: sanitizeAnalysisOutput(candidate.ai_resume_analysis) });
    }

    const resumeText = candidate.resume_text;
    if (!resumeText || !resumeText.trim()) {
      return NextResponse.json(
        { error: "Resume text is not available yet for this candidate. Upload or parse a resume first." },
        { status: 422 }
      );
    }

    const redactedResume = redactResumePiiForAi(resumeText, {
      fullName: candidate.full_name,
      email: candidate.email,
      phone: candidate.phone,
    });

    const prompt = `You are a technical recruiter assistant. Analyze the anonymized resume text below and return ONLY valid JSON with NO markdown code blocks and NO personal identifying information (do NOT include name, email, phone, address, or date of birth).

Expected JSON schema:
{
  "summary": "Brief 1-2 sentence skills/experience overview without any personal identifiers",
  "skills": ["Skill 1", "Skill 2"],
  "gaps": [
    { "startDate": "YYYY-MM", "endDate": "YYYY-MM", "reason": "Extracted non-personal reason if present or null" }
  ],
  "experience_breakdown": [
    { "technology": "Java", "years": 6, "percentage_proficiency": 80, "is_it": true }
  ]
}

Note: Identify unexplained gaps longer than 3 months between roles. For experience_breakdown, estimate years of use per technology from overlapping role dates and mark is_it true/false.

Anonymized resume text:
${redactedResume.substring(0, 15000)}
`;

    const model = getAiModelConfig().resumeMatchModel;
    const openai = new OpenAI();
    const body = withCostControlledModel(
      {
        model,
        messages: [{ role: "user" as const, content: prompt }],
        temperature: 0.1,
        response_format: { type: "json_object" as const },
      },
      model
    );
    const completion = await openai.chat.completions.create(
      body as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming
    );

    const outputStr = completion.choices[0]?.message?.content?.trim();
    if (!outputStr) throw new Error("Empty response from OpenAI");

    const parsed = JSON.parse(outputStr) as Record<string, unknown>;
    const analysis = sanitizeAnalysisOutput(parsed);

    await client.query(
      `UPDATE candidates SET ai_resume_analysis = $1::jsonb, updated_at = NOW() WHERE id = $2`,
      [JSON.stringify(analysis), candidateId]
    );

    return NextResponse.json({ analysis });
  } catch (error: any) {
    console.error("[ai-analysis] Error analyzing resume:", error);
    return NextResponse.json(
      { error: error.message || "Failed to analyze resume" },
      { status: 500 }
    );
  } finally {
    client.release();
  }
}
