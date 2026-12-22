import { Queue, Worker } from "bullmq";
import { getBullConnection } from "../lib/queue/connection";
import { runRecruitmentDelivery, runRecruitmentQuestions, runRecruitmentSync } from "../lib/recruitmentIntelligence/delivery";
import { runDueChatReminders } from "../lib/chat/reminders";
import { recruitmentQuestionQueue } from "../lib/recruitmentIntelligence/questionQueue";

async function start() {
  if (!process.env.REDIS_URL?.trim()) throw new Error("The recruitment worker requires REDIS_URL.");
  const connection = getBullConnection();
  if (!connection) throw new Error("The recruitment worker requires REDIS_URL.");
  const jobs: { name: string; run: (data?: {conversationId?: number}) => Promise<Record<string, unknown>> }[] = [
    { name: "recruitment-sync", run: () => runRecruitmentSync() },
    { name: "recruitment-reports", run: () => runRecruitmentDelivery(new Date(),false) },
    { name: "chat-reminders", run: () => runDueChatReminders(new Date()) },
    { name: recruitmentQuestionQueue, run: data => runRecruitmentQuestions(new Date(), data?.conversationId) },
  ];
  const queues = jobs.map(({ name }) => new Queue(name, { connection }));
  const workers = jobs.map(({ name, run }) => {
    const worker = new Worker(name, job => run(job.data), { connection, concurrency: 1 });
    worker.on("failed", (_, error) => console.error(`[${name}]`, error.message));
    worker.on("error", error => console.error(`[${name}]`, error.message));
    return worker;
  });
  await Promise.all(queues.map(queue => queue.upsertJobScheduler(queue.name === recruitmentQuestionQueue ? "catch-up-v1" : "minute-v1", { every: queue.name === recruitmentQuestionQueue ? 10_000 : 60_000 }, {
    name: queue.name,
    opts: { attempts: 2, backoff: { type: "exponential", delay: 5_000 }, removeOnComplete: 100, removeOnFail: 100 },
  })));
  const stop = async () => {
    await Promise.all(workers.map(worker => worker.close()));
    await Promise.all(queues.map(queue => queue.close()));
    connection.disconnect();
  };
  process.once("SIGINT", () => { void stop(); });
  process.once("SIGTERM", () => { void stop(); });
}
start().catch(error => { console.error("[recruitment-worker]", error.message); process.exit(1); });
