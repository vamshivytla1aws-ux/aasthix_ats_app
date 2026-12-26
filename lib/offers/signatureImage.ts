import { PNG } from "pngjs";
import { isValidPngSignature } from "@/lib/offers/branding";

/**
 * Normalizes uploaded or stored signature PNGs so `pdf-lib` NEVER renders
 * transparent pixels (often RGB 0,0,0 behind alpha=0) as a solid black box.
 *
 * Steps:
 * 1. Alpha-composite every pixel over pure white (255, 255, 255).
 * 2. Clamp near-white background noise (>= 242 across RGB) to crisp white.
 * 3. Detect tight ink bounding box and crop with small padding so the signature
 *    scales cleanly above the signatory rule.
 * 4. Re-encode as an opaque RGB PNG (colorType 2, alpha=255).
 */
export function normalizeSignaturePng(input: Buffer): Buffer {
  if (!isValidPngSignature(input)) return input;
  try {
    const src = PNG.sync.read(input);
    const { width, height, data } = src;
    if (width <= 0 || height <= 0) return input;

    // Flatten onto white & find ink bounds
    const flat = Buffer.alloc(width * height * 4);
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;
        const a = data[idx + 3] / 255;
        let r = Math.round(data[idx] * a + 255 * (1 - a));
        let g = Math.round(data[idx + 1] * a + 255 * (1 - a));
        let b = Math.round(data[idx + 2] * a + 255 * (1 - a));

        // Remove faint gray/off-white background speckles while keeping ink intact
        if (r >= 242 && g >= 242 && b >= 242) {
          r = 255;
          g = 255;
          b = 255;
        } else {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }

        flat[idx] = r;
        flat[idx + 1] = g;
        flat[idx + 2] = b;
        flat[idx + 3] = 255;
      }
    }

    // If image was completely blank/white, return flattened opaque white PNG
    if (maxX < minX || maxY < minY) {
      const blank = new PNG({ width, height });
      flat.copy(blank.data);
      return PNG.sync.write(blank, { colorType: 2 });
    }

    const pad = 6;
    const cropX = Math.max(0, minX - pad);
    const cropY = Math.max(0, minY - pad);
    const cropW = Math.min(width, maxX + pad + 1) - cropX;
    const cropH = Math.min(height, maxY + pad + 1) - cropY;

    const out = new PNG({ width: cropW, height: cropH });
    for (let y = 0; y < cropH; y++) {
      const srcOffset = ((cropY + y) * width + cropX) * 4;
      const dstOffset = y * cropW * 4;
      flat.copy(out.data, dstOffset, srcOffset, srcOffset + cropW * 4);
    }

    return PNG.sync.write(out, { colorType: 2 });
  } catch {
    return input;
  }
}
