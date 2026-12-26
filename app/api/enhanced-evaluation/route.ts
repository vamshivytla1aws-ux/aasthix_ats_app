import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/rbac";
import { checkSlidingRateLimit, getClientIp } from "@/lib/chat/rateLimit";
import { computeEnhancedMatch } from "@/lib/enhancedAtsMatching";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const auth = await requirePermission("candidates.view");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const ip = getClientIp(request);
    const rate = checkSlidingRateLimit(`enhanced-eval:${auth.access.user_id}:${ip}`, 20, 60_000);
    if (!rate.allowed) {
      return NextResponse.json({ error: "Too many evaluation requests." }, { status: 429 });
    }

    const body = await request.json().catch(() => null);
    const { jobDescription, candidateResume, jobTitle, experienceRequirement } = (body || {}) as {
      jobDescription?: string;
      candidateResume?: string;
      jobTitle?: string;
      experienceRequirement?: string;
    };

    // Validate inputs
    if (!jobDescription || !candidateResume) {
      return NextResponse.json(
        { error: "jobDescription and candidateResume are required" },
        { status: 400 }
      );
    }

    // Perform enhanced evaluation with transferable skills recognition
    const evaluation = await computeEnhancedMatch(
      String(jobDescription).slice(0, 20_000),
      String(candidateResume).slice(0, 30_000),
      String(jobTitle || "Senior Role").slice(0, 160),
      String(experienceRequirement || "5+ years").slice(0, 80)
    );

    return NextResponse.json(evaluation);

  } catch (error) {
    console.error("Enhanced evaluation error:", error);
    return NextResponse.json(
      { error: "Failed to evaluate candidate with enhanced system" },
      { status: 500 }
    );
  }
}
