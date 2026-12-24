import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { buildInterviewQuestionSet } from "@/lib/jobs/interviewQuestionGen";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const auth = await requirePermission("jobs.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const raw = body as Record<string, unknown>;
    const title = typeof raw.title === "string" ? raw.title.trim() : "";
    const description = typeof raw.description === "string" ? raw.description.trim() : "";
    const employmentType = typeof raw.employment_type === "string" ? raw.employment_type.trim() : "";
    const skills = typeof raw.skills === "string" ? raw.skills.trim() : "";

    const { generated_mode, questions } = await buildInterviewQuestionSet({
      title,
      description,
      employmentType,
      skills,
    });

    return NextResponse.json({ generated_mode, questions });
  } catch (err) {
    console.error("POST /api/jobs/interview-questions/generate", err);
    return NextResponse.json({ error: "Failed to generate interview questions" }, { status: 500 });
  }
}
