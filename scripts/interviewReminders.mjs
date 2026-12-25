import path from "path";
import dotenv from "dotenv";
import nodemailer from "nodemailer";
import cron from "node-cron";
import { Pool } from "pg";

// Load env
dotenv.config({ path: path.join(process.cwd(), ".env.local") });

const {
  DATABASE_URL,
  DB_SSL,
  SMTP_HOST,
  SMTP_PORT,
  SMTP_USER,
  SMTP_PASS,
  SMTP_FROM,
  WHATSAPP_ENABLED,
  WHATSAPP_API_VERSION,
  WHATSAPP_PHONE_NUMBER_ID,
  WHATSAPP_ACCESS_TOKEN,
} = process.env;

// ----------------------
// PostgreSQL Connection
// ----------------------
const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: DB_SSL === "true" ? { rejectUnauthorized: false } : false,
});

// ----------------------
// SMTP Setup
// ----------------------
const transporter = nodemailer.createTransport({
  host: SMTP_HOST,
  port: Number(SMTP_PORT) || 587,
  secure: false,
  auth: {
    user: SMTP_USER,
    pass: SMTP_PASS,
  },
});

// Verify SMTP
transporter.verify((error, success) => {
  if (error) {
    console.error("❌ SMTP ERROR:", error);
  } else {
    console.log("✅ SMTP Ready");
  }
});

// ----------------------
// Send Email Function
// ----------------------
async function sendInterviewEmail(row) {
  const mailOptions = {
    from: SMTP_FROM || SMTP_USER,
    to: row.candidate_email,
    subject: "Interview Reminder - Aasthix Talent",
    text: `
Hi ${row.candidate_full_name},

This is a reminder that your interview is scheduled.

Role: ${row.job_title}
Date & Time: ${new Date(row.interview_datetime).toLocaleString()}

All the best!

Thanks,
Aasthix Talent
    `,
  };

  await transporter.sendMail(mailOptions);
}

async function sendInterviewWhatsAppReminder(row) {
  if (WHATSAPP_ENABLED !== "true" || !WHATSAPP_PHONE_NUMBER_ID || !WHATSAPP_ACCESS_TOKEN) return;
  if (!row.whatsapp_opt_in) return;
  const rawPhone = String(row.whatsapp_e164 || row.candidate_phone || "").trim();
  const digitsOnly = rawPhone.replace(/\D/g, "");
  const recipient =
    rawPhone.startsWith("+") && digitsOnly.length >= 8 && digitsOnly.length <= 15
      ? digitsOnly
      : digitsOnly.length === 10
        ? `91${digitsOnly}`
        : digitsOnly.length === 11 && digitsOnly.startsWith("0")
          ? `91${digitsOnly.slice(1)}`
          : digitsOnly.length === 12 && digitsOnly.startsWith("91")
            ? digitsOnly
            : null;
  if (!recipient) return;

  const tplRes = await pool
    .query(`SELECT meta_template_name, language_code FROM whatsapp_templates WHERE key = 'interview_reminder' AND active = TRUE LIMIT 1`)
    .catch(() => ({ rows: [] }));
  const tpl = tplRes.rows[0] || { meta_template_name: "interview_reminder_v1", language_code: "en" };
  const dtIst = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(new Date(row.interview_datetime));

  const endpoint = `https://graph.facebook.com/${encodeURIComponent(WHATSAPP_API_VERSION || "v21.0")}/${encodeURIComponent(WHATSAPP_PHONE_NUMBER_ID)}/messages`;
  const resp = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${WHATSAPP_ACCESS_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: recipient,
      type: "template",
      template: {
        name: tpl.meta_template_name,
        language: { code: tpl.language_code || "en" },
        components: [
          {
            type: "body",
            parameters: [
              { type: "text", text: String(row.candidate_full_name || "Candidate").slice(0, 120) },
              { type: "text", text: String(row.job_title || "Interview").slice(0, 120) },
              { type: "text", text: dtIst },
              { type: "text", text: String(row.meet_link || "Check your email invite").slice(0, 250) },
            ],
          },
        ],
      },
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!resp.ok) {
    console.warn("⚠️ WhatsApp reminder failed:", resp.status, await resp.text().catch(() => ""));
  } else {
    console.log("💬 WhatsApp reminder sent to:", recipient);
  }
}

// ----------------------
// Main Logic
// ----------------------
async function checkAndSendReminders() {
  try {
    console.log("⏳ Checking for upcoming interviews...");

    const result = await pool.query(`
      SELECT 
        a.id,
        a.interview_datetime,
        a.meet_link,
        c.full_name AS candidate_full_name,
        c.email AS candidate_email,
        c.phone AS candidate_phone,
        c.whatsapp_e164,
        COALESCE(c.whatsapp_opt_in, false) AS whatsapp_opt_in,
        j.title AS job_title
      FROM applications a
      JOIN candidates c ON a.candidate_id = c.id
      JOIN jobs j ON a.job_id = j.id
      WHERE 
        a.interview_scheduled = true
        AND a.reminder_sent = false
        AND a.interview_datetime BETWEEN NOW() AND NOW() + INTERVAL '1 hour'
    `);

    if (result.rows.length === 0) {
      console.log("ℹ️ No interviews in next 1 hour");
      return;
    }

    for (const row of result.rows) {
      try {
        await sendInterviewEmail(row);
        await sendInterviewWhatsAppReminder(row).catch((waErr) => {
          console.warn("⚠️ WhatsApp reminder error (non-fatal):", waErr?.message || waErr);
        });

        // Mark reminder sent
        await pool.query(
          `UPDATE applications SET reminder_sent = true WHERE id = $1`,
          [row.id]
        );

        console.log("📧 Email sent to:", row.candidate_email);
      } catch (err) {
        console.error("❌ Email failed:", err);
      }
    }
  } catch (err) {
    console.error("❌ Error fetching interviews:", err);
  }
}

// ----------------------
// Run Once (for testing)
// ----------------------
if (process.argv.includes("--once")) {
  checkAndSendReminders().then(() => {
    console.log("✅ Done");
    process.exit(0);
  });
}

// ----------------------
// Cron Job (every 5 min)
// ----------------------
cron.schedule("*/5 * * * *", () => {
  checkAndSendReminders();
});