import path from "path";
import { NextResponse } from "next/server";
import { getAuthAccess, requirePermission } from "@/lib/rbac";
import { isDocumentCategory, listEmployeeDocuments, storeEmployeeDocument } from "@/lib/hrms/documents";
import { detectImageMimeFromMagicBytes, parsePositiveInt } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_HRMS_DOCUMENT_BYTES = 10 * 1024 * 1024;
const ALLOWED_HRMS_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const ALLOWED_HRMS_MIME_TYPES = new Set([
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "image/jpeg",
  "image/png",
  "image/webp",
]);
const ALLOWED_HRMS_EXTS = new Set([".pdf", ".doc", ".docx", ".xls", ".xlsx", ".jpg", ".jpeg", ".png", ".webp"]);

function canViewDocuments(access: NonNullable<Awaited<ReturnType<typeof getAuthAccess>>>) {
  if (access.role === "admin") return true;
  return Boolean(
    access.permissions["documents.view_all"] ||
      access.permissions["documents.view_team"] ||
      access.permissions["documents.view_self"],
  );
}

export async function GET(request: Request) {
  const access = await getAuthAccess();
  if (!access) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!canViewDocuments(access)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const url = new URL(request.url);
  const employeeId = Number(url.searchParams.get("employeeId") || 0);
  const rows = await listEmployeeDocuments({
    actorUserId: access.user_id,
    role: access.role,
    employeeId: Number.isFinite(employeeId) && employeeId > 0 ? employeeId : undefined,
    permissions: access.permissions,
  });
  return NextResponse.json({ documents: rows });
}

export async function POST(request: Request) {
  try {
    const auth = await requirePermission("documents.manage");
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    if (auth.access.role === "employee") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    const form = await request.formData().catch(() => null);
    if (!form) return NextResponse.json({ error: "Invalid form data." }, { status: 400 });
    const employeeId = parsePositiveInt(form.get("employeeId"));
    const category = String(form.get("category") || "");
    const expiryDateRaw = String(form.get("expiryDate") || "").trim();
    const file = form.get("file");
    if (!employeeId) return NextResponse.json({ error: "Employee is required." }, { status: 400 });
    if (!isDocumentCategory(category)) return NextResponse.json({ error: "Invalid document category." }, { status: 400 });
    if (!(file instanceof File)) return NextResponse.json({ error: "File is required." }, { status: 400 });
    if (file.size <= 0 || file.size > MAX_HRMS_DOCUMENT_BYTES) {
      return NextResponse.json({ error: "File size must be between 1 byte and 10 MB." }, { status: 400 });
    }
    const rawName = path.basename(String(file.name || "document")).replace(/[\u0000-\u001f\u007f]/g, "_").slice(0, 180);
    const ext = path.extname(rawName).toLowerCase();
    if (!ALLOWED_HRMS_MIME_TYPES.has(file.type) || !ALLOWED_HRMS_EXTS.has(ext)) {
      return NextResponse.json({ error: "Only PDF, Office documents, JPG, PNG, or WebP files are allowed." }, { status: 400 });
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    if (ALLOWED_HRMS_IMAGE_TYPES.has(file.type)) {
      const detectedMime = detectImageMimeFromMagicBytes(buffer);
      if (!detectedMime || detectedMime !== file.type) {
        return NextResponse.json({ error: "Image file content does not match declared type." }, { status: 400 });
      }
    }
    await storeEmployeeDocument({
      employeeId,
      category,
      fileName: rawName || "document",
      fileType: file.type,
      fileSize: Number(buffer.length),
      fileBuffer: buffer,
      expiryDate: expiryDateRaw || null,
      uploadedByUserId: auth.access.user_id,
    });
    return NextResponse.json({
      operation_status: "success",
      user_message: "Document uploaded successfully.",
    });
  } catch (error) {
    return NextResponse.json(
      {
        operation_status: "error",
        user_message: error instanceof Error ? error.message : "Failed to upload document.",
      },
      { status: 500 },
    );
  }
}
