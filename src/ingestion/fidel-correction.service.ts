import { Injectable, Logger } from '@nestjs/common';

/**
 * Corrects systematically shifted Ethiopic Unicode characters produced by
 * Power Geez font CMap errors in PDF text extraction.
 *
 * Different Power Geez font versions can produce different shift patterns,
 * so the system supports multiple **correction profiles**. Each profile has:
 *   - A fingerprint: specific wrong→correct pairs to look for in the text
 *   - A correction table: the full character substitution map
 *   - A validation step: confirms the correction actually improved the text
 *
 * When a document is ingested, each profile's fingerprint is tested against
 * the extracted text. The best-matching profile is applied, then validated.
 * If validation fails (wrong profile), the text is left uncorrected and a
 * warning is logged.
 */

// ─── Types ───────────────────────────────────────────────────────────────────

export interface CorrectionProfile {
  /** Human-readable name for logging */
  name: string;
  /** Codepoints that are near-impossible in correct Amharic but frequent in
   *  text produced by this specific font variant. Used for detection. */
  signatureChars: number[];
  /** Wrong codepoint → correct codepoint. Applied as single-pass substitution. */
  table: Map<number, number>;
  /**
   * Known-correct Amharic words that MUST appear after correction if the
   * profile is correct. Each string should be a common word that the shifted
   * font would mangle. If none of these appear post-correction, the profile
   * is a bad match.
   */
  validationWords: string[];
}

// ─── Profile: Power Geez +1 shift (ቅፅ-21 variant) ──────────────────────────

function buildPowerGeezPlus1Table(): Map<number, number> {
  const table = new Map<number, number>();

  // ── ለ family + bridging wa forms (U+1207–120F) — all +1 ──────────────
  // Complete: every order confirmed from thousands of occurrences.
  table.set(0x1207, 0x1208); // [C] ሇ → ለ  (wa of ሀ → base of ለ)
  table.set(0x1208, 0x1209); // [C] ለ → ሉ
  table.set(0x1209, 0x120a); // [C] ሉ → ሊ
  table.set(0x120a, 0x120b); // [C] ሊ → ላ
  table.set(0x120b, 0x120c); // [C] ላ → ሌ
  table.set(0x120c, 0x120d); // [C] ሌ → ል
  table.set(0x120d, 0x120e); // [C] ል → ሎ
  table.set(0x120e, 0x120f); // [C] ሎ → ሏ  (CMap analysis confirmed: glyph EC is ሏ, not ሎ)
  table.set(0x120f, 0x1210); // [C] ሏ → ሐ  (wa of ለ → base of ሐ)

  // ── ሐ family (U+1210–1217) — all +1 ──────────────────────────────────
  table.set(0x1210, 0x1211); // [P] ሐ → ሑ
  table.set(0x1211, 0x1212); // [P] ሑ → ሒ
  table.set(0x1212, 0x1213); // [P] ሒ → ሓ
  table.set(0x1213, 0x1214); // [C] ሓ → ሔ
  table.set(0x1214, 0x1215); // [C] ሔ → ሕ
  table.set(0x1215, 0x1216); // [P] ሕ → ሖ
  table.set(0x1216, 0x1217); // [P] ሖ → ሗ
  table.set(0x1217, 0x1218); // [P] ሗ → መ  (wa of ሐ → base of መ)

  // ── ሠ family — special +16 (ሠ→ሰ family mapping) ──────────────────────
  // Only ሣ→ሳ is confirmed. The ሠ family also appears CORRECTLY in
  // traditional legal spellings (ሠራተኛ, ሥራ), so we do NOT blindly shift
  // the entire family. Only the one confirmed entry is included.
  table.set(0x1223, 0x1233); // [C] ሣ → ሳ  (+16)

  // ── ዐ family + bridging wa (U+12CF–12D7) — all +1 ────────────────────
  table.set(0x12cf, 0x12d0); // [P] ዏ → ዐ  (wa of ወ → base of ዐ)
  table.set(0x12d0, 0x12d1); // [P] ዐ → ዑ
  table.set(0x12d1, 0x12d2); // [P] ዑ → ዒ
  table.set(0x12d2, 0x12d3); // [C] ዒ → ዓ  (ዒ.ም → ዓ.ም)
  table.set(0x12d3, 0x12d4); // [P] ዓ → ዔ
  table.set(0x12d4, 0x12d5); // [C] ዔ → ዕ  (ዔቃ → ዕቃ)
  table.set(0x12d5, 0x12d6); // [P] ዕ → ዖ
  table.set(0x12d6, 0x12d7); // [P] ዖ → ዗
  table.set(0x12d7, 0x12d8); // [P] ዗ → ዘ  (wa of ዐ → base of ዘ)

  // ── ደ family + bridging wa (U+12EF–12F7) — all +1 ────────────────────
  table.set(0x12ef, 0x12f0); // [C] ዯ → ደ  (wa of የ → base of ደ)
  table.set(0x12f0, 0x12f1); // [P] ደ → ዱ
  table.set(0x12f1, 0x12f2); // [C] ዱ → ዲ
  table.set(0x12f2, 0x12f3); // [C] ዲ → ዳ
  table.set(0x12f3, 0x12f4); // [C] ዳ → ዴ
  table.set(0x12f4, 0x12f5); // [C] ዴ → ድ
  table.set(0x12f5, 0x12f6); // [P] ድ → ዶ  (ድ/ር → ዶ/ር confirmed)
  table.set(0x12f6, 0x12f7); // [P] ዶ → ዷ
  table.set(0x12f7, 0x12f8); // [P] ዷ → ዸ  (wa of ደ → Ethiopic Extended)

  // ── ገ→ጐ boundary (U+130F) — single +1 ────────────────────────────────
  // Font cmap confirms: glyph 469 = ጐ (U+1310), but CMap says ጏ (U+130F)
  table.set(0x130f, 0x1310); // [F] ጏ → ጐ  (wa of ገ → base of ጐ sub-family)

  // ── ፈ family + bridging wa (U+1347–134F) — all +1 ────────────────────
  table.set(0x1347, 0x1348); // [C] ፇ → ፈ  (wa of ፀ → base of ፈ)
  table.set(0x1348, 0x1349); // [P] ፈ → ፉ
  table.set(0x1349, 0x134a); // [P] ፉ → ፊ
  table.set(0x134a, 0x134b); // [C] ፊ → ፋ
  table.set(0x134b, 0x134c); // [C] ፋ → ፌ
  table.set(0x134c, 0x134d); // [C] ፌ → ፍ
  table.set(0x134d, 0x134e); // [P] ፍ → ፎ
  table.set(0x134e, 0x134f); // [P] ፎ → ፏ
  table.set(0x134f, 0x1350); // [C] ፏ → ፐ  (wa of ፈ → base of ፐ)

  return table;
}

const POWER_GEEZ_PLUS1: CorrectionProfile = {
  name: 'power_geez_plus1',
  // wa forms that are near-impossible in correct Amharic
  signatureChars: [
    0x1207, // ሇ — wa of ሀ (most distinctive: appears ~10K times in ቅፅ-21)
    0x1347, // ፇ — wa of ፀ
    0x12ef, // ዯ — wa of የ
    0x120f, // ሏ — wa of ለ
    0x12cf, // ዏ — wa of ወ
  ],
  table: buildPowerGeezPlus1Table(),
  // Common words that should appear after correction. If the shift pattern is
  // different, these won't form correctly and we'll know the profile is wrong.
  validationWords: [
    'ስለ',    // "about/because" — ስሇ→ስለ (most common, appears in every legal text)
    'ለ',     // "for/to" — ሇ→ለ (preposition, extremely frequent)
    'ደ',     // base of ደ family — ዯ→ደ
    'ፈ',     // base of ፈ family — ፇ→ፈ
    'ውሳኔ',  // "decision" — ውሣኔ→ውሳኔ (legal term)
    'ጉዳይ',  // "case/matter" — ጉዲይ→ጉዳይ
  ],
};

// ─── Profile registry ────────────────────────────────────────────────────────
//
// WHY ONLY ONE PROFILE?
//
// No public catalog of Power Geez CMap shift patterns exists. The shift is
// caused by the PDF generator (print driver, Word export, etc.), not just
// the font — so the same font can produce different shifts depending on
// how the PDF was created. Each new variant must be empirically discovered
// from an actual PDF, aligned against known-correct Amharic, and validated.
//
// Power Geez has 3 Unicode font files (Unicode1/2/3), 4+ legacy fonts
// (Ge'ez-1/2/3/Numbers), and ~10 software versions (2003–2017). Combined
// with multiple PDF generators, the number of possible shift patterns is
// large. But in practice, most Ethiopian legal PDFs use the same toolchain,
// so a small number of profiles should cover the majority of documents.
//
// TO ADD A NEW PROFILE:
// 1. Run `diagnose(extractedText)` on the new PDF to see which families
//    are shifted and by how much.
// 2. Build the correction table from the diagnostic output + manual
//    alignment of known words.
// 3. Define a CorrectionProfile with unique signatureChars and
//    validationWords, then add it to the PROFILES array below.
//
// See also: geezorg/DocxConverter (legacy encoding maps),
//           SIL wsresources/scripts/Ethi/legacy (TECkit .map files)

const PROFILES: CorrectionProfile[] = [POWER_GEEZ_PLUS1];

// ─── Service ─────────────────────────────────────────────────────────────────

/** Minimum signature hits in a 10K-char sample to consider a profile a match. */
const SIGNATURE_THRESHOLD = 3;

/** Minimum validation words found after correction to accept the result. */
const VALIDATION_THRESHOLD = 2;

@Injectable()
export class FidelCorrectionService {
  private readonly logger = new Logger(FidelCorrectionService.name);

  /**
   * Detects which correction profile (if any) matches the text, applies it,
   * and validates the result. Returns the original text if no profile matches
   * or if validation fails.
   */
  correctIfNeeded(text: string): string {
    if (text.length < 100) return text;

    const sample = text.length > 10_000 ? text.slice(0, 10_000) : text;
    const match = this.detectProfile(sample);

    if (!match) return text;

    const corrected = this.applyTable(text, match.table);

    if (!this.validate(corrected, match)) {
      this.logger.warn(
        `Profile "${match.name}" matched signature but FAILED validation. ` +
          `This PDF may use a different Power Geez variant. Text left uncorrected.`,
      );
      return text;
    }

    return corrected;
  }

  /**
   * Tests each profile's signature against the sample text.
   * Returns the first profile that meets the signature threshold,
   * or null if none match.
   */
  private detectProfile(sample: string): CorrectionProfile | null {
    for (const profile of PROFILES) {
      let hits = 0;
      for (const ch of sample) {
        if (profile.signatureChars.includes(ch.codePointAt(0)!)) {
          hits++;
          if (hits >= SIGNATURE_THRESHOLD) break;
        }
      }

      if (hits >= SIGNATURE_THRESHOLD) {
        this.logger.log(
          `Profile "${profile.name}" detected: ${hits} signature chars in ${sample.length}-char sample`,
        );
        return profile;
      }
    }

    return null;
  }

  /**
   * Applies a correction table to the full text.
   * Single-pass character substitution — O(n) in text length.
   */
  private applyTable(text: string, table: Map<number, number>): string {
    const chars: string[] = [];
    let corrections = 0;

    for (const ch of text) {
      const code = ch.codePointAt(0)!;
      const replacement = table.get(code);
      if (replacement !== undefined) {
        chars.push(String.fromCodePoint(replacement));
        corrections++;
      } else {
        chars.push(ch);
      }
    }

    if (corrections > 0) {
      this.logger.log(`Fidel correction applied: ${corrections} characters corrected`);
    }

    return chars.join('');
  }

  /**
   * Validates that the corrected text contains expected Amharic words.
   * If the wrong correction table was applied, common words would be mangled
   * instead of fixed — this catches that.
   */
  private validate(correctedText: string, profile: CorrectionProfile): boolean {
    const sample =
      correctedText.length > 20_000 ? correctedText.slice(0, 20_000) : correctedText;

    let found = 0;
    for (const word of profile.validationWords) {
      if (sample.includes(word)) {
        found++;
        if (found >= VALIDATION_THRESHOLD) return true;
      }
    }

    this.logger.debug(
      `Validation for "${profile.name}": ${found}/${profile.validationWords.length} words found (need ${VALIDATION_THRESHOLD})`,
    );
    return false;
  }

  /** Number of registered profiles. */
  get profileCount(): number {
    return PROFILES.length;
  }

  // ─── Diagnostic tool for unknown PDFs ────────────────────────────────────

  /**
   * Analyzes extracted text to fingerprint an unknown shift pattern.
   * Useful for building new correction profiles from PDFs that don't match
   * any existing profile.
   *
   * Returns:
   * - Which Ethiopic "wa" forms (8th order) appear and how often — these are
   *   near-impossible in correct Amharic and indicate shifted families.
   * - Per-family character distribution — shows which families have unusual
   *   codepoint concentrations suggesting a shift.
   * - Whether any existing profile matched.
   *
   * Usage: call from a one-off script, not from the ingestion pipeline.
   */
  diagnose(text: string): FidelDiagnostic {
    const sample = text.length > 50_000 ? text.slice(0, 50_000) : text;

    // Count all Ethiopic characters by family
    const familyCounts = new Map<number, Map<number, number>>(); // familyIdx → (order → count)
    let totalEthiopic = 0;

    for (const ch of sample) {
      const code = ch.codePointAt(0)!;
      if (code < 0x1200 || code > 0x137f) continue;
      totalEthiopic++;
      const offset = code - 0x1200;
      const familyIdx = Math.floor(offset / 8);
      const order = offset % 8;
      if (!familyCounts.has(familyIdx)) familyCounts.set(familyIdx, new Map());
      const fam = familyCounts.get(familyIdx)!;
      fam.set(order, (fam.get(order) ?? 0) + 1);
    }

    // Find wa forms (order 7) — these are the strongest shift indicators
    const waForms: { char: string; code: number; family: number; count: number }[] = [];
    for (const [familyIdx, orders] of familyCounts) {
      const waCount = orders.get(7) ?? 0;
      if (waCount > 0) {
        const code = 0x1200 + familyIdx * 8 + 7;
        waForms.push({
          char: String.fromCodePoint(code),
          code,
          family: familyIdx,
          count: waCount,
        });
      }
    }
    waForms.sort((a, b) => b.count - a.count);

    // Check which profile matches
    const matchedProfile = this.detectProfile(sample);

    return {
      totalEthiopic,
      sampleLength: sample.length,
      waForms,
      familyCount: familyCounts.size,
      matchedProfile: matchedProfile?.name ?? null,
    };
  }
}

export interface FidelDiagnostic {
  totalEthiopic: number;
  sampleLength: number;
  waForms: { char: string; code: number; family: number; count: number }[];
  familyCount: number;
  matchedProfile: string | null;
}
