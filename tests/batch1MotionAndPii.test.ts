import { beforeEach, describe, expect, it, vi } from "vitest";

const mockQuery = vi.fn();

vi.mock("@/lib/db", () => ({
  query: (...args: unknown[]) => mockQuery(...args),
}));

vi.mock("@/lib/applicationVisibility", () => ({
  hasJobTeamTable: vi.fn().mockResolvedValue(false),
  applicationAccessPredicate: vi.fn().mockReturnValue("TRUE"),
}));

vi.mock("@/lib/dataScope", () => ({
  candidateAccessPredicate: vi.fn().mockReturnValue("TRUE"),
  jobAccessPredicate: vi.fn().mockReturnValue("TRUE"),
}));

import { loadApplicationContext, loadCandidateContext } from "@/lib/contextualAi/loadContext";
import {
  buildApplicationEmailContextBlock,
  EMAIL_CANDIDATE_PLACEHOLDER,
  EMAIL_RECRUITER_PLACEHOLDER,
  restoreEmailPlaceholders,
} from "@/lib/applicationEmail/buildContextBlock";
import { analyzeTrainingAnswers } from "@/lib/trainingQuestions";

describe("Batch 1 — PII-to-LLM Redaction Fixes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("loadCandidateContext strips raw name, email, phone, LinkedIn, and note PII", async () => {
    mockQuery
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [
          {
            id: 42,
            name: "Ananya Sharma",
            email: "ananya.sharma@example.com",
            phone: "+91 98765 43210",
            location: "Bengaluru",
            skills: "React, TypeScript, reach out at ananya.sharma@example.com",
            experience_summary: "Ananya Sharma built APIs; call +91 98765 43210.",
            job_title: "Frontend Engineer",
            linkedin_url: "https://linkedin.com/in/ananya-sharma",
          },
        ],
      })
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ note: "Call Ananya Sharma on 9876543210 or ananya.sharma@example.com", created_at: "2026-12-20T00:00:00Z" }],
      })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] });

    const res = await loadCandidateContext(42, 10000, 1);
    expect("text" in res).toBe(true);
    if (!("text" in res)) return;
    expect(res.text).not.toContain("Ananya Sharma");
    expect(res.text).not.toContain("ananya.sharma@example.com");
    expect(res.text).not.toContain("98765");
    expect(res.text).not.toContain("linkedin.com/in/ananya-sharma");
    expect(res.text).toContain("[CANDIDATE]");
  });

  it("loadApplicationContext strips candidate and recruiter PII", async () => {
    mockQuery.mockResolvedValueOnce({
      rowCount: 1,
      rows: [
        {
          id: 9,
          stage: "Interview",
          status: "active",
          source: "UI",
          applied_at: "2026-12-01",
          updated_at: "2026-12-02",
          job_id: 7,
          job_title: "SDE2",
          job_company: "Aasthix",
          job_location: "Remote",
          job_description: "Node.js and Postgres",
          employment_type: "Full-time",
          experience_requirement: "3-5 years",
          candidate_id: 42,
          candidate_name: "Rohan Verma",
          candidate_email: "rohan.verma@example.com",
          candidate_phone: "9988776655",
          candidate_location: "Pune",
          candidate_skills: "Node.js",
          candidate_experience_summary: "Rohan Verma led backend services.",
          candidate_headline: "Backend Dev",
          assigned_recruiter_name: "Priya Nair",
          assigned_recruiter_email: "priya@aasthix.com",
          created_by_name: "Priya Nair",
          created_by_email: "priya@aasthix.com",
        },
      ],
    });

    const res = await loadApplicationContext(9, 1, 10000);
    expect("text" in res).toBe(true);
    if (!("text" in res)) return;
    expect(res.text).not.toContain("Rohan Verma");
    expect(res.text).not.toContain("rohan.verma@example.com");
    expect(res.text).not.toContain("9988776655");
    expect(res.text).not.toContain("priya@aasthix.com");
    expect(res.text).not.toContain("Priya Nair");
    expect(res.text).toContain("[CANDIDATE]");
    expect(res.text).toContain("[RECRUITER]");
  });

  it("buildApplicationEmailContextBlock uses placeholders and restores locally", () => {
    const row = {
      id: 101,
      stage: "Interview",
      candidate_full_name: "Kavya Rao",
      candidate_email: "kavya@example.com",
      candidate_phone: "+91 91234 56789",
      job_title: "Staff Engineer",
      job_company: "Aasthix",
      assigned_recruiter_name: "Vamshi V",
    };

    const block = buildApplicationEmailContextBlock(row, "Contact kavya@example.com for details.");
    expect(block).toContain(EMAIL_CANDIDATE_PLACEHOLDER);
    expect(block).toContain(EMAIL_RECRUITER_PLACEHOLDER);
    expect(block).not.toContain("Kavya Rao");
    expect(block).not.toContain("kavya@example.com");
    expect(block).not.toContain("91234");
    expect(block).not.toContain("Vamshi V");

    const restored = restoreEmailPlaceholders(
      `Hi ${EMAIL_CANDIDATE_PLACEHOLDER}, best regards, ${EMAIL_RECRUITER_PLACEHOLDER}`,
      row,
    );
    expect(restored).toBe("Hi Kavya Rao, best regards, Vamshi V");
  });

  it("analyzeTrainingAnswers redacts PII before calling OpenAI", async () => {
    const prevKey = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "sk-test-dummy";
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  overall_answer_score: 12,
                  answer_summary: "Good fundamentals",
                  answer_analyses: [
                    {
                      category: "technical",
                      question: "Explain REST",
                      answer: "HTTP APIs",
                      score: 80,
                      summary: "Clear",
                      strengths: ["Concise"],
                      improvements: ["Add example"],
                    },
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    try {
      const result = await analyzeTrainingAnswers({
        fullName: "Meera Joshi",
        resumeText: "Meera Joshi email meera@example.com phone 9876543210 skills React",
        questions: [{ category: "technical", question: "Explain REST", reference_answer: "HTTP verbs", sort_order: 1 }],
        answers: [{ category: "technical", question: "Explain REST", answer: "I am Meera Joshi (meera@example.com) and REST uses HTTP.", sort_order: 1 }],
      });
      expect(result.analysis_mode).toBe("AI");
      const sentBody = String(fetchSpy.mock.calls[0]?.[1]?.body || "");
      expect(sentBody).not.toContain("Meera Joshi");
      expect(sentBody).not.toContain("meera@example.com");
      expect(sentBody).not.toContain("9876543210");
    } finally {
      fetchSpy.mockRestore();
      if (prevKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevKey;
    }
  });
});
