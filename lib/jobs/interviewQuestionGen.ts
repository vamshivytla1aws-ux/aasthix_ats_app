import { getAiModelConfig } from "@/lib/ai/modelConfig";
import { fetchOpenAiChatCompletions } from "@/lib/openaiChat";

export type QuestionCategory = "technical" | "scenario" | "behavioral" | "hr";

export type GeneratedQuestionItem = {
  question: string;
  reference_answer: string;
};

export type GeneratedQuestionSet = Record<QuestionCategory, GeneratedQuestionItem[]>;

export const QUESTION_CATEGORIES: readonly QuestionCategory[] = [
  "technical",
  "scenario",
  "behavioral",
  "hr",
];

export function fallbackQuestions(title: string): GeneratedQuestionSet {
  const safeTitle = (title || "this role").trim().slice(0, 120);
  return {
    technical: [
      {
        question: `Which core skills are most important for ${safeTitle}, and how have you applied them recently?`,
        reference_answer:
          "Names core stack skills for the role with specific examples.\nExplains impact delivered using those skills.\nMentions recency and depth, not just buzzwords.",
      },
      {
        question: "Walk through a challenging technical issue you solved in your last project.",
        reference_answer:
          "Clearly describes the production issue and constraints.\nExplains root-cause analysis and debugging steps.\nCovers final fix and measurable outcome.",
      },
      {
        question: "How do you approach code quality, testing, and production readiness?",
        reference_answer:
          "Mentions layered testing strategy and review discipline.\nIncludes monitoring, rollback, and deployment checks.\nBalances speed with reliability.",
      },
      {
        question: "What trade-offs do you consider while choosing tools, frameworks, or architecture?",
        reference_answer:
          "Compares options using maintainability, performance, and team fit.\nExplains why one choice is preferred in a real scenario.\nAcknowledges risks and mitigation.",
      },
      {
        question: "How do you handle performance issues and debugging under deadlines?",
        reference_answer:
          "Uses a structured triage and profiling approach.\nPrioritizes high-impact fixes with clear communication.\nValidates improvements with metrics.",
      },
    ],
    scenario: [
      {
        question: `You join a project late for ${safeTitle}. How do you ramp up quickly and deliver value in 2 weeks?`,
        reference_answer:
          "Starts with context gathering and risk mapping.\nDefines a small high-value deliverable for week one.\nAligns with stakeholders and shares daily progress.",
      },
      {
        question: "A critical dependency breaks before release. What is your recovery plan?",
        reference_answer:
          "Assesses impact quickly and defines fallback options.\nCoordinates owners and communicates timeline clearly.\nDocuments prevention actions after recovery.",
      },
      {
        question: "You receive ambiguous requirements from stakeholders. How do you proceed?",
        reference_answer:
          "Asks clarifying questions and confirms acceptance criteria.\nCreates a written summary of assumptions.\nSeeks quick sign-off before implementation.",
      },
      {
        question: "A high-priority bug impacts users in production. Describe your incident workflow.",
        reference_answer:
          "Follows incident triage, containment, and fix flow.\nKeeps stakeholders updated with clear status.\nCompletes post-incident learnings and follow-ups.",
      },
      {
        question: "How would you prioritize multiple urgent tasks from different teams?",
        reference_answer:
          "Uses business impact and deadline risk to rank tasks.\nNegotiates scope and sequence transparently.\nProtects quality by setting realistic commitments.",
      },
    ],
    behavioral: [
      {
        question: "Tell me about a time you handled conflict in a project team.",
        reference_answer:
          "Gives a real conflict example with context.\nShows active listening and resolution steps.\nHighlights team outcome and lesson learned.",
      },
      {
        question: "Describe a time you made a mistake and how you recovered.",
        reference_answer:
          "Takes ownership without blame shifting.\nExplains corrective actions and communication.\nShows prevention steps implemented later.",
      },
      {
        question: "How do you mentor or support teammates when deadlines are tight?",
        reference_answer:
          "Balances delivery with focused coaching.\nUses practical support like pairing or review checklists.\nDemonstrates improved team throughput.",
      },
      {
        question: "Share an example where you improved a process, not just a feature.",
        reference_answer:
          "Identifies bottleneck and baseline metrics.\nImplements process change with team adoption.\nReports measurable efficiency or quality gains.",
      },
      {
        question: "How do you handle feedback from peers or managers?",
        reference_answer:
          "Receives feedback with openness and specifics.\nActs on it with concrete behavior changes.\nFollows up to validate improvement.",
      },
    ],
    hr: [
      {
        question: "Why are you interested in this role?",
        reference_answer:
          "Connects motivation to role responsibilities.\nShows understanding of company context.\nKeeps reasons practical and role-specific.",
      },
      {
        question: "What type of work environment helps you perform your best?",
        reference_answer:
          "Describes collaboration style and expectations.\nMentions accountability and communication preferences.\nAligns preferences with role realities.",
      },
      {
        question: "What are your short-term and long-term career goals?",
        reference_answer:
          "Shares realistic growth goals with timeline.\nLinks goals to role opportunity and skill building.\nAvoids vague or contradictory plans.",
      },
      {
        question: "What notice period and joining timeline can you commit to?",
        reference_answer:
          "Provides clear availability date or range.\nExplains constraints transparently.\nShows reliability on commitment.",
      },
      {
        question: "Do you have any constraints around shift, location, or travel?",
        reference_answer:
          "States constraints clearly and early.\nConfirms flexibility where possible.\nEnsures expectations are aligned before next round.",
      },
    ],
  };
}

function normalizeList(items: unknown): GeneratedQuestionItem[] {
  return (Array.isArray(items) ? items : [])
    .slice(0, 10)
    .map((item) => {
      if (typeof item === "string") {
        return { question: item.trim().slice(0, 500), reference_answer: "" };
      }
      const obj = item as { question?: unknown; reference_answer?: unknown } | null;
      return {
        question: String(obj?.question || "").trim().slice(0, 500),
        reference_answer: String(obj?.reference_answer || "").trim().slice(0, 1000),
      };
    })
    .filter((item) => item.question.length > 0);
}

export async function generateInterviewQuestionsWithAi(input: {
  title: string;
  description: string;
  employmentType: string;
  skills: string;
}): Promise<GeneratedQuestionSet | null> {
  if (!process.env.OPENAI_API_KEY) return null;

  const model = getAiModelConfig().interviewQuestionModel;
  const safeTitle = input.title.trim().slice(0, 200);
  const safeEmployment = input.employmentType.trim().slice(0, 80);
  const safeSkills = input.skills.trim().slice(0, 1000);
  const safeDescription = input.description.trim().slice(0, 12_000);

  const prompt = `Generate structured interview questions for this job.
Return strict JSON object with keys:
{
  "technical": { "question": string, "reference_answer": string }[5],
  "scenario": { "question": string, "reference_answer": string }[5],
  "behavioral": { "question": string, "reference_answer": string }[5],
  "hr": { "question": string, "reference_answer": string }[5]
}
Reference answers must be concise recruiter-friendly key points (2-4 points), plain text only. Do not include personal contact info or company secrets.
Job Title: ${safeTitle}
Employment Type: ${safeEmployment || "N/A"}
Skills: ${safeSkills || "N/A"}
Job Description:
${safeDescription || "N/A"}`;

  const res = await fetchOpenAiChatCompletions(
    {
      model,
      temperature: 0.2,
      max_completion_tokens: 2200,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: "You are an expert interviewer assistant. Return valid JSON only." },
        { role: "user", content: prompt },
      ],
    },
    45_000
  );

  if (!res.ok) {
    throw new Error(`OpenAI interview questions request failed (${res.status})`);
  }
  const payload = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const text = payload?.choices?.[0]?.message?.content;
  if (!text) throw new Error("Empty AI response for interview questions");
  const parsed = JSON.parse(text) as Record<string, unknown>;
  return {
    technical: normalizeList(parsed?.technical),
    scenario: normalizeList(parsed?.scenario),
    behavioral: normalizeList(parsed?.behavioral),
    hr: normalizeList(parsed?.hr),
  };
}

export async function buildInterviewQuestionSet(input: {
  title: string;
  description: string;
  employmentType: string;
  skills: string;
}): Promise<{
  generated_mode: "AI" | "RULE_BASED";
  questions: Array<{ category: QuestionCategory; question: string; reference_answer: string; sort_order: number }>;
}> {
  let generated = fallbackQuestions(input.title);
  let generated_mode: "AI" | "RULE_BASED" = "RULE_BASED";
  try {
    const ai = await generateInterviewQuestionsWithAi(input);
    if (ai) {
      generated = {
        technical: ai.technical.length ? ai.technical : generated.technical,
        scenario: ai.scenario.length ? ai.scenario : generated.scenario,
        behavioral: ai.behavioral.length ? ai.behavioral : generated.behavioral,
        hr: ai.hr.length ? ai.hr : generated.hr,
      };
      generated_mode = "AI";
    }
  } catch (err) {
    console.warn("interviewQuestionGen fallback to rule-based:", err instanceof Error ? err.message : err);
  }

  const questions = QUESTION_CATEGORIES.flatMap((category) =>
    (generated[category] || []).slice(0, 10).map((q, idx) => ({
      category,
      question: q.question,
      reference_answer: q.reference_answer,
      sort_order: idx + 1,
    }))
  );
  return { generated_mode, questions };
}
