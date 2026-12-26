import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { checkSlidingRateLimit, getClientIp } from "@/lib/chat/rateLimit";
import { evaluateCandidateSemantically } from "@/lib/semanticCandidateEvaluation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const auth = await requirePermission("candidates.view");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const ip = getClientIp(request);
    const rate = checkSlidingRateLimit(`semantic-eval:${auth.access.user_id}:${ip}`, 20, 60_000);
    if (!rate.allowed) {
      return NextResponse.json({ error: "Too many evaluation requests." }, { status: 429 });
    }

    const body = await request.json().catch(() => null);
    const { jobDescription, candidateResume, jobTitle } = (body || {}) as {
      jobDescription?: string;
      candidateResume?: string;
      jobTitle?: string;
    };

    // Validate inputs
    if (!jobDescription || !candidateResume) {
      return NextResponse.json(
        { error: "jobDescription and candidateResume are required" },
        { status: 400 }
      );
    }

    // Perform semantic evaluation
    const evaluation = await evaluateCandidateSemantically(
      String(jobDescription).slice(0, 20_000),
      String(candidateResume).slice(0, 30_000),
      String(jobTitle || "Senior Role").slice(0, 160)
    );

    return NextResponse.json(evaluation);

  } catch (error) {
    console.error("Semantic evaluation error:", error);
    return NextResponse.json(
      { error: "Failed to evaluate candidate" },
      { status: 500 }
    );
  }
}
