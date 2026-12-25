import { NextResponse } from "next/server";
import { pool } from "@/lib/db";
import { requirePermission } from "@/lib/rbac";
import { canAccessAiInterview } from "@/lib/aiInterviews/access";
import { enqueueAiInterview } from "@/lib/aiInterviews/queue";
import { processAiInterview } from "@/lib/aiInterviews/processor";
import { parsePositiveInt } from "@/lib/security";

export const runtime="nodejs";
export async function POST(_request:Request,context:{params:Promise<{id:string}>}){
 const id=parsePositiveInt((await context.params).id);
 if(!id)return NextResponse.json({error:"Invalid identifier"},{status:400});
 const auth=await requirePermission("ai_interviews.review");
 if(!auth.ok)return NextResponse.json({error:auth.error},{status:auth.status});
 if(!(await canAccessAiInterview(auth.access,id)))return NextResponse.json({error:"Forbidden"},{status:403});
 const client = await pool.connect();
 try {
   await client.query("BEGIN");
   const result=await client.query(`UPDATE ai_interviews SET status='PROCESSING',evaluation_status='RETRYING',transcription_status='RETRYING',processing_error=NULL,updated_at=NOW() WHERE id=$1 AND status IN ('FAILED','PROCESSING') AND evaluation_status<>'COMPLETED' RETURNING id`,[id]);
   if(!result.rowCount){
     await client.query("ROLLBACK");
     return NextResponse.json({error:"This interview does not have a pending or failed evaluation"},{status:409});
   }
   await client.query(
     `INSERT INTO ai_interview_audit_events (interview_id,actor_user_id,event_type) VALUES ($1,$2,'EVALUATION_RETRY_REQUESTED')`,
     [id, auth.access.user_id]
   );
   await client.query("COMMIT");
 } catch (error) {
   await client.query("ROLLBACK").catch(() => undefined);
   throw error;
 } finally {
   client.release();
 }
 const queued=await enqueueAiInterview(id).catch(()=>false);
 setImmediate(()=>{void processAiInterview(id).catch(error=>console.error("[ai-interviews] manual processing",error));});
  return NextResponse.json({queued:true,mode:queued?"QUEUED":"BACKGROUND"},{status:202});
}
