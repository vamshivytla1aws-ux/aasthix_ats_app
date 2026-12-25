import { Queue } from "bullmq";
import { getBullConnection } from "@/lib/queue/connection";

export const AI_INTERVIEW_QUEUE_NAME="ai-interview-processing";
let queue:Queue|null=null;

export function getAiInterviewQueue(){
  const connection=getBullConnection();
  if(!connection) return null;
  if(!queue) queue=new Queue(AI_INTERVIEW_QUEUE_NAME,{connection,defaultJobOptions:{attempts:3,backoff:{type:"exponential",delay:3000},removeOnComplete:{count:200},removeOnFail:{count:200}}});
  return queue;
}

export async function enqueueAiInterview(interviewId: number) {
  const target = getAiInterviewQueue();
  if (!target) return false;
  const jobId = `ai-interview-${interviewId}`;
  const existing = await target.getJob(jobId).catch(() => null);
  if (existing) {
    const state = await existing.getState().catch(() => null);
    if (state === "failed" || state === "completed") {
      await existing.remove().catch(() => undefined);
    } else {
      return true;
    }
  }
  await target.add("process", { interviewId }, { jobId });
  return true;
}
