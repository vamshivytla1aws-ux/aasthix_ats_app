import { query } from "@/lib/db";

export type OfferBrandSettings = {
  company_name: string;
  tagline: string;
  phone: string;
  email: string;
  website: string;
  address_line_1: string;
  address_line_2: string;
  default_signatory_name: string;
  default_signatory_title: string;
  signature_image_blob?: Buffer | null;
  signature_image_mime?: string | null;
  has_signature_image: boolean;
};

export const DEFAULT_OFFER_BRAND: OfferBrandSettings = {
  company_name: "AASTHIX TALENT",
  tagline: "Talent That Drives Success",
  phone: "+91 9573543933",
  email: "contact@aasthix.com",
  website: "www.aasthix.com",
  address_line_1: "Unit.No. 114, Manjeera Trinity Corporate, JNTU - Hitech Road, beside LuLu Mall, Ashok Nagar,",
  address_line_2: "Kukatpally Housing Board Colony, Kukatpally, Hyderabad, Telangana 500072.",
  default_signatory_name: "T KRISHNA SIMHA",
  default_signatory_title: "DIRECTOR",
  signature_image_blob: null,
  signature_image_mime: null,
  has_signature_image: false,
};

export function isValidPngSignature(buf: Buffer): boolean {
  return (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  );
}

export function isValidJpegSignature(buf: Buffer): boolean {
  return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
}

export async function getOfferBrandSettings(includeBlob = false): Promise<OfferBrandSettings> {
  try {
    const cols = includeBlob
      ? "company_name, tagline, phone, email, website, address_line_1, address_line_2, default_signatory_name, default_signatory_title, signature_image_blob, signature_image_mime, (signature_image_blob IS NOT NULL) AS has_signature_image"
      : "company_name, tagline, phone, email, website, address_line_1, address_line_2, default_signatory_name, default_signatory_title, (signature_image_blob IS NOT NULL) AS has_signature_image";
    const res = await query(`SELECT ${cols} FROM offer_brand_settings WHERE id = 1 LIMIT 1`);
    if (res.rowCount === 0) return { ...DEFAULT_OFFER_BRAND };
    const row = res.rows[0] as Partial<OfferBrandSettings> & { signature_image_blob?: Buffer | Uint8Array | null };
    return {
      company_name: row.company_name || DEFAULT_OFFER_BRAND.company_name,
      tagline: row.tagline || DEFAULT_OFFER_BRAND.tagline,
      phone: row.phone || DEFAULT_OFFER_BRAND.phone,
      email: row.email || DEFAULT_OFFER_BRAND.email,
      website: row.website || DEFAULT_OFFER_BRAND.website,
      address_line_1: row.address_line_1 || DEFAULT_OFFER_BRAND.address_line_1,
      address_line_2: row.address_line_2 || DEFAULT_OFFER_BRAND.address_line_2,
      default_signatory_name: row.default_signatory_name || DEFAULT_OFFER_BRAND.default_signatory_name,
      default_signatory_title: row.default_signatory_title || DEFAULT_OFFER_BRAND.default_signatory_title,
      signature_image_blob: includeBlob && row.signature_image_blob ? Buffer.from(row.signature_image_blob) : null,
      signature_image_mime: includeBlob ? row.signature_image_mime || null : null,
      has_signature_image: Boolean(row.has_signature_image),
    };
  } catch (err: unknown) {
    const code = typeof err === "object" && err && "code" in err ? (err as { code?: unknown }).code : undefined;
    if (code === "42P01" || code === "42703") {
      return { ...DEFAULT_OFFER_BRAND };
    }
    throw err;
  }
}
