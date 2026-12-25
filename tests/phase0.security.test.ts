import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  detectImageMimeFromMagicBytes,
  escapeHtml,
  parsePositiveInt,
  sanitizeChatAttachmentUrl,
  sanitizeHttpUrl,
} from "@/lib/security";

describe("lib/security", () => {
  it("escapes HTML special characters", () => {
    expect(escapeHtml(`<img src=x onerror="alert('1')">&`)).toBe(
      "&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt;&amp;",
    );
  });

  it("parses only positive integers", () => {
    expect(parsePositiveInt("42")).toBe(42);
    expect(parsePositiveInt(7)).toBe(7);
    expect(parsePositiveInt(null)).toBeNull();
    expect(parsePositiveInt("")).toBeNull();
    expect(parsePositiveInt("0")).toBeNull();
    expect(parsePositiveInt("-5")).toBeNull();
    expect(parsePositiveInt("3.14")).toBeNull();
    expect(parsePositiveInt("abc")).toBeNull();
  });

  it("allows only http/https URLs", () => {
    expect(sanitizeHttpUrl("https://example.com/meet")).toBe("https://example.com/meet");
    expect(sanitizeHttpUrl("http://example.com")).toBe("http://example.com/");
    expect(sanitizeHttpUrl("javascript:alert(1)//giphy.com")).toBeNull();
    expect(sanitizeHttpUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(sanitizeHttpUrl("")).toBeNull();
  });

  it("validates chat attachment URLs and blocks traversal/XSS", () => {
    expect(sanitizeChatAttachmentUrl("/uploads/chat/123-abc.png")).toBe("/uploads/chat/123-abc.png");
    expect(sanitizeChatAttachmentUrl("https://media.giphy.com/media/x/giphy.gif")).toBe(
      "https://media.giphy.com/media/x/giphy.gif",
    );
    expect(sanitizeChatAttachmentUrl("/uploads/chat/../secret.txt")).toBeNull();
    expect(sanitizeChatAttachmentUrl("/uploads/chat/a/b.png")).toBeNull();
    expect(sanitizeChatAttachmentUrl("javascript:alert(1)//giphy.com")).toBeNull();
  });

  it("detects valid image magic bytes and rejects SVG/text", () => {
    expect(detectImageMimeFromMagicBytes(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(
      detectImageMimeFromMagicBytes(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    ).toBe("image/png");
    expect(detectImageMimeFromMagicBytes(Buffer.from("GIF89a"))).toBe("image/gif");
    expect(detectImageMimeFromMagicBytes(Buffer.from("RIFF\x00\x00\x00\x00WEBP"))).toBe("image/webp");
    expect(detectImageMimeFromMagicBytes(Buffer.from("<svg onload=alert(1)>"))).toBeNull();
  });
});

describe("Phase 0 security invariants", () => {
  const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");

  it("protects candidate ai-analysis with permission and access predicate", () => {
    const src = read("app/api/candidates/[id]/ai-analysis/route.ts");
    expect(src).toContain('requirePermission("candidates.manage")');
    expect(src).toContain("candidateAccessPredicate");
  });

  it("authorizes private chat attachments before reading from disk and disables inline SVG", () => {
    const src = read("app/uploads/chat/[filename]/route.ts");
    expect(src.indexOf("FROM messages m")).toBeGreaterThan(-1);
    expect(src.indexOf("FROM messages m")).toBeLessThan(src.indexOf("createReadStream("));
    expect(src).not.toContain('".svg"');
    expect(src).toContain("nosniff");
    expect(src).toContain("sandbox");
  });

  it("prevents sender_id=0 bug in chat search and uses pool client in interview-questions", () => {
    const searchSrc = read("app/api/chat/search/route.ts");
    expect(searchSrc).toContain('parsePositiveInt(searchParams.get("sender_id"))');
    const jqSrc = read("app/api/jobs/[id]/interview-questions/route.ts");
    expect(jqSrc).toContain("pool.connect()");
    expect(jqSrc).not.toContain('await query("BEGIN")');
  });

  it("prevents public caching on private AI interview snapshots and strips secret fields", () => {
    const snap = read("app/api/ai-interviews/[id]/desktop-snapshots/[snapshotId]/route.ts");
    expect(snap).toContain("private, no-store");
    expect(snap).not.toContain("public, max-age");
    for (const f of [
      "app/api/ai-interviews/route.ts",
      "app/api/ai-interviews/[id]/route.ts",
      "app/api/ai-interviews/[id]/report/route.ts",
    ]) {
      expect(read(f)).toContain("secure_token_hash");
    }
  });

  it("checks disconnected before connected in chat roomState normalization", () => {
    const src = read("app/(dashboard)/chat/page.tsx");
    expect(src.indexOf('roomState === "disconnected"')).toBeLessThan(
      src.indexOf('roomState === "connected"'),
    );
  });

  it("does not regress existing applications back to Applied on conflict", () => {
    for (const f of [
      "app/api/candidates/bulk-import/route.ts",
      "app/api/jobs/[id]/shortlist/route.ts",
      "app/api/applications/bulk/route.ts",
    ]) {
      expect(read(f)).toContain("ON CONFLICT (candidate_id, job_id) DO NOTHING");
    }
  });

  it("never auto-cancels candidates in CandidateAiInterviewRoom proctoring listeners", () => {
    const src = read("components/ai-interviews/CandidateAiInterviewRoom.tsx");
    expect(src).not.toContain('cancelInterviewRef.current("BACKGROUND_VOICES")');
    expect(src).not.toContain('cancelInterviewRef.current("MULTIPLE_FACES")');
    expect(src).not.toContain('cancelInterviewRef.current("TAB_SWITCH_LIMIT")');
    expect(src).not.toContain('cancelInterviewRef.current("COPY_PASTE_LIMIT")');
  });
});
