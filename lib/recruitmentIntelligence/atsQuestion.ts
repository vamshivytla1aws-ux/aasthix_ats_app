import { z } from "zod";
import { atsLookup, lookupQuestion, simpleAtsQuestion, type AtsQuestion } from "./atsRead";
import { boardQuestion, interviewCountPeriods, isRosterFollowUp } from "./board";
import { interpretCandidateQuestion } from "./chatAi";
import { stripBotMention } from "./question";

const contextSchema = z.object({
  askedAt: z.string().datetime(),
  question: z.discriminatedUnion("kind", [
    z.object({kind:z.literal("interviews"),time:z.enum(interviewCountPeriods),roster:z.boolean().optional(),job:z.string().max(100).optional()}),
    z.object({kind:z.literal("pipeline"),stage:z.string().max(30).optional(),roster:z.boolean().optional(),job:z.string().max(100).optional(),recruiter:z.string().max(100).optional()}),
    z.object({kind:z.literal("ats"),lookup:atsLookup}),
  ]),
});
export type BoardContext = z.infer<typeof contextSchema>;
export function readBoardContext(value: unknown): BoardContext | null {
  const parsed = contextSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export const directAtsQuestion = (text: string) => boardQuestion(text) ?? simpleAtsQuestion(stripBotMention(text));

export function resolveBoardQuestion(text: string, intent: Awaited<ReturnType<typeof interpretCandidateQuestion>>, previous: BoardContext | null, askedAt: Date): BoardContext | null {
  const direct = directAtsQuestion(text);
  if (direct) return {question:direct,askedAt:askedAt.toISOString()};
  if (previous && (isRosterFollowUp(text) || intent?.action === "previous_board")) {
    const question = previous.question;
    return { askedAt:previous.askedAt, question: question.kind === "ats"
      ? { ...question, lookup: {...question.lookup,mode:"list"} } : { ...question, roster:true } };
  }
  let question: AtsQuestion | null = null;
  if (intent?.action === "ats" && intent.lookup) question = lookupQuestion(intent.lookup);
  if (intent?.action === "pipeline_counts") question = {kind:"pipeline"};
  const time = intent?.action === "interview_count" ? interviewCountPeriods.find(value=>value===intent.term) : undefined;
  if (time) question = {kind:"interviews",time};
  return question ? { question, askedAt:askedAt.toISOString() } : null;
}
