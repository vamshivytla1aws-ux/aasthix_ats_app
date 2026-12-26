import { sendTransactionalEmail } from "@/lib/sendTransactionalEmail";
import { escapeHtml } from "@/lib/security";

export async function sendInviteEmail(email: string, role: string, scope: string, inviteUrl: string, expiresAt: Date) {
  const expires = expiresAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
  const roleLabel = role.replace(/_/g, " ");
  const text = `You have been invited to AASTHIX ATS.\n\nRole: ${roleLabel}\nData access: ${scope}\nInvite expires: ${expires} IST\n\nVerify your email and set your password:\n${inviteUrl}\n\nIf you were not expecting this invitation, you can ignore this email.`;
  return sendTransactionalEmail({
    to: [email],
    subject: "Your AASTHIX ATS workspace invitation",
    text,
    html: `<p>You have been invited to <strong>AASTHIX ATS</strong>.</p><p><strong>Role:</strong> ${escapeHtml(roleLabel)}<br/><strong>Data access:</strong> ${escapeHtml(scope)}<br/><strong>Expires:</strong> ${escapeHtml(expires)} IST</p><p><a href="${escapeHtml(inviteUrl)}">Verify email and set password</a></p><p>If you were not expecting this invitation, you can ignore this email.</p>`,
  });
}
