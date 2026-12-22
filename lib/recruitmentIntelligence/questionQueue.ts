import { Queue } from "bullmq";
import { getBullConnection } from "../queue/connection";

export const recruitmentQuestionQueue = "recruitment-questions";
let queue: Queue | undefined;

export async function dispatchRecruitmentQuestion(conversationId: number) {
  if (!process.env.REDIS_URL) return;
  const connection = getBullConnection();
  if (!connection) return;
  queue ??= new Queue(recruitmentQuestionQueue, { connection });
  await queue.add("answer", { conversationId }, { removeOnComplete: 200, removeOnFail: 200 });
}
