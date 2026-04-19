import { Injectable, Logger } from '@nestjs/common';
import sharp from 'sharp';

/**
 * Preprocesses a raw scan/photo image to maximize legibility before AI transcription.
 *
 * Pipeline (mirrors the Python/OpenCV reference):
 *   1. Grayscale conversion
 *   2. Background subtraction  — large Gaussian blur estimates the lighting gradient;
 *                                subtracting it normalises uneven illumination from
 *                                phone cameras or inconsistent scanning conditions.
 *   3. Contrast stretch        — 2nd–98th percentile stretch + invert → clean white
 *                                background with dark text regardless of paper colour.
 *   4. Bilateral filter        — pure-JS implementation that smooths background noise
 *                                while preserving Amharic Fidel character edges.
 *   5. Sharpen                 — gentle 3×3 kernel crisps up strokes without artifacts.
 *
 * Performance note: the bilateral filter is O(w × h × d²).  For large images the
 * input is downscaled to MAX_DIMENSION before processing.  sharp handles the actual
 * Gaussian blur and sharpen kernel — plain JS only runs the arithmetic passes that
 * sharp cannot do (bilateral filter, percentile stretch, pixel subtraction).
 */
@Injectable()
export class ImagePreprocessorService {
  private readonly logger = new Logger(ImagePreprocessorService.name);

  /** Cap either dimension at this value before preprocessing. */
  private static readonly MAX_DIMENSION = 2000;

  /** Bilateral filter params (match Python reference). */
  private static readonly BF_DIAMETER    = 9;
  private static readonly BF_SIGMA_COLOR = 20;
  private static readonly BF_SIGMA_SPACE = 20;

  async preprocess(inputBuffer: Buffer): Promise<Buffer> {
    const start = Date.now();

    // ── 0. Downscale if needed ──────────────────────────────────────────────
    const resizedBuffer = await sharp(inputBuffer)
      .resize(
        ImagePreprocessorService.MAX_DIMENSION,
        ImagePreprocessorService.MAX_DIMENSION,
        { fit: 'inside', withoutEnlargement: true },
      )
      .grayscale()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const { data: grayData, info } = resizedBuffer;
    const w = info.width;
    const h = info.height;
    const pixels = new Uint8Array(grayData.buffer, grayData.byteOffset, grayData.byteLength);

    // ── 1. Background subtraction ───────────────────────────────────────────
    // sigma ≈ 151 / 6 ≈ 25  (approximates the 151×151 Gaussian kernel)
    const blurredRaw = await sharp(Buffer.from(pixels), {
      raw: { width: w, height: h, channels: 1 },
    })
      .blur(25)
      .raw()
      .toBuffer();

    const blurred    = new Uint8Array(blurredRaw);
    const normalized = new Uint8Array(w * h);
    for (let i = 0; i < pixels.length; i++) {
      // clip-at-zero saturating subtract: background - gray
      normalized[i] = blurred[i] > pixels[i] ? blurred[i] - pixels[i] : 0;
    }

    // ── 2. Contrast stretch + invert ────────────────────────────────────────
    const [p2, p98] = this.percentiles(normalized, 2, 98);
    const range     = Math.max(1, p98 - p2);
    const stretched = new Uint8Array(w * h);
    for (let i = 0; i < normalized.length; i++) {
      const val      = Math.round(((normalized[i] - p2) / range) * 255);
      stretched[i]   = 255 - Math.max(0, Math.min(255, val)); // clamp + invert
    }

    // ── 3. Bilateral filter ─────────────────────────────────────────────────
    const denoised = this.bilateralFilter(stretched, w, h);

    // ── 4. Sharpen (3×3 kernel via sharp) ───────────────────────────────────
    // Kernel scaled ×10 to stay integer: [ 0, -5, 0, -5, 30, -5, 0, -5, 0 ] / 10
    const result = await sharp(Buffer.from(denoised), {
      raw: { width: w, height: h, channels: 1 },
    })
      .convolve({
        width: 3, height: 3,
        kernel: [0, -5, 0, -5, 30, -5, 0, -5, 0],
        scale: 10,
      })
      .png()
      .toBuffer();

    this.logger.debug(
      `Preprocessing complete: ${w}×${h}px in ${Date.now() - start}ms`,
    );
    return result;
  }

  // ─── Private helpers ──────────────────────────────────────────────────────

  private percentiles(data: Uint8Array, p1: number, p2: number): [number, number] {
    // Sort a copy so we don't mutate the input
    const sorted = data.slice().sort();
    return [
      sorted[Math.floor((p1 / 100) * (sorted.length - 1))],
      sorted[Math.floor((p2 / 100) * (sorted.length - 1))],
    ];
  }

  /**
   * Pure-JS bilateral filter.
   *
   * Precomputes:
   *   - spatialWeights[d×d]  — Gaussian based on pixel distance (constant per run)
   *   - rangeWeights[256]    — Gaussian based on intensity difference (lookup table)
   *
   * This avoids Math.exp() inside the inner loop, making it fast enough for
   * typical document images at ≤ 2000×2000 px (< 1 s on modern hardware).
   */
  private bilateralFilter(pixels: Uint8Array, w: number, h: number): Uint8Array {
    const d         = ImagePreprocessorService.BF_DIAMETER;
    const sColor    = ImagePreprocessorService.BF_SIGMA_COLOR;
    const sSpace    = ImagePreprocessorService.BF_SIGMA_SPACE;
    const radius    = Math.floor(d / 2);
    const sColor2   = 2 * sColor * sColor;
    const sSpace2   = 2 * sSpace * sSpace;

    // Range weight lookup: index = |intensityDiff| ∈ [0, 255]
    const rangeW = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      rangeW[i] = Math.exp(-(i * i) / sColor2);
    }

    // Spatial weight table: index = (dy+radius)*d + (dx+radius)
    const spatialW = new Float32Array(d * d);
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        spatialW[(dy + radius) * d + (dx + radius)] =
          Math.exp(-(dx * dx + dy * dy) / sSpace2);
      }
    }

    const result = new Uint8Array(w * h);

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const center    = pixels[y * w + x];
        let sum         = 0;
        let weightSum   = 0;

        for (let dy = -radius; dy <= radius; dy++) {
          for (let dx = -radius; dx <= radius; dx++) {
            const ny       = Math.max(0, Math.min(h - 1, y + dy));
            const nx       = Math.max(0, Math.min(w - 1, x + dx));
            const neighbor = pixels[ny * w + nx];
            const diff     = center > neighbor ? center - neighbor : neighbor - center;
            const weight   = spatialW[(dy + radius) * d + (dx + radius)] * rangeW[diff];
            sum           += neighbor * weight;
            weightSum     += weight;
          }
        }

        result[y * w + x] = weightSum > 0 ? Math.round(sum / weightSum) : center;
      }
    }

    return result;
  }
}
