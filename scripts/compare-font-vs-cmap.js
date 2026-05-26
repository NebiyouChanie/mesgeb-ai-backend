/**
 * DEFINITIVE COMPARISON: Font internal cmap vs PDF ToUnicode CMap
 *
 * Font cmap = ground truth (what each glyph actually IS)
 * PDF ToUnicode CMap = what the PDF claims each glyph is (potentially wrong)
 *
 * Any mismatch = a correction entry we need.
 */
const opentype = require('opentype.js');
const fs = require('fs');
const zlib = require('zlib');

// ─── 1. Load font cmap (ground truth) ──────────────────────────────────────

const fontBuffer = fs.readFileSync('/home/nebiyou/mvp/font/PGUNICODE2.TTF');
const font = opentype.parse(fontBuffer.buffer);

// Build glyphIndex → correct Unicode
const fontGlyphToUnicode = new Map();
for (let cp = 0x1200; cp <= 0x137F; cp++) {
  const glyph = font.charToGlyph(String.fromCodePoint(cp));
  if (glyph && glyph.index > 0) {
    // If multiple codepoints map to same glyph, keep the first
    if (!fontGlyphToUnicode.has(glyph.index)) {
      fontGlyphToUnicode.set(glyph.index, cp);
    }
  }
}

console.log(`Font cmap: ${fontGlyphToUnicode.size} Ethiopic glyph mappings\n`);

// ─── 2. Load PDF ToUnicode CMap ─────────────────────────────────────────────

const pdf = fs.readFileSync('/home/nebiyou/mvp/ቅፅ-21.pdf');
const pdfStr = pdf.toString('latin1');

const cmapGlyphToUnicode = new Map();
const tuRegex = /\/ToUnicode\s+(\d+)\s+(\d+)\s+R/g;
let m;
const uniqueRefs = new Set();
while ((m = tuRegex.exec(pdfStr)) !== null) uniqueRefs.add(parseInt(m[1]));

for (const objNum of uniqueRefs) {
  const objStart = pdfStr.indexOf(objNum + ' 0 obj');
  if (objStart === -1) continue;
  const streamStart = pdfStr.indexOf('stream', objStart);
  const endstreamPos = pdfStr.indexOf('endstream', streamStart);
  if (streamStart === -1 || endstreamPos === -1) continue;
  let dataStart = streamStart + 6;
  if (pdf[dataStart] === 0x0d) dataStart++;
  if (pdf[dataStart] === 0x0a) dataStart++;
  const streamData = pdf.slice(dataStart, endstreamPos);
  let text;
  try { text = zlib.inflateSync(streamData).toString('utf8'); } catch(e) { text = streamData.toString('utf8'); }
  if (!text.includes('beginbf')) continue;

  const bfcharRegex = /(\d+)\s+beginbfchar\n([\s\S]*?)endbfchar/g;
  while ((m = bfcharRegex.exec(text)) !== null) {
    for (const line of m[2].trim().split('\n')) {
      const parts = line.match(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/);
      if (parts) {
        const gid = parseInt(parts[1], 16);
        const uni = parseInt(parts[2], 16);
        if (uni >= 0x1200 && uni <= 0x137F && !cmapGlyphToUnicode.has(gid))
          cmapGlyphToUnicode.set(gid, uni);
      }
    }
  }
  const bfrangeRegex = /(\d+)\s+beginbfrange\n([\s\S]*?)endbfrange/g;
  while ((m = bfrangeRegex.exec(text)) !== null) {
    for (const line of m[2].trim().split('\n')) {
      const parts = line.match(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/);
      if (parts) {
        const start = parseInt(parts[1], 16);
        const end = parseInt(parts[2], 16);
        const dst = parseInt(parts[3], 16);
        for (let i = 0; i <= end - start; i++) {
          const uni = dst + i;
          if (uni >= 0x1200 && uni <= 0x137F && !cmapGlyphToUnicode.has(start + i))
            cmapGlyphToUnicode.set(start + i, uni);
        }
      }
    }
  }
}

console.log(`PDF CMap: ${cmapGlyphToUnicode.size} Ethiopic glyph mappings\n`);

// ─── 3. Compare: find all mismatches ────────────────────────────────────────

console.log('=== MISMATCHES: PDF CMap vs Font Truth ===\n');
console.log('GlyphID | CMap says (wrong) | Font says (correct) | Shift');
console.log('--------|-------------------|----------------------|------');

const corrections = new Map(); // wrong Unicode → correct Unicode
let matchCount = 0;
let mismatchCount = 0;

// Only compare glyphs in the main range (shared between font and PDF)
for (const [glyphId, cmapUnicode] of [...cmapGlyphToUnicode.entries()].sort((a, b) => a[0] - b[0])) {
  const fontUnicode = fontGlyphToUnicode.get(glyphId);
  if (!fontUnicode) continue; // glyph not in font cmap (shouldn't happen for main range)

  if (cmapUnicode !== fontUnicode) {
    const shift = fontUnicode - cmapUnicode;
    console.log(
      `  ${glyphId.toString().padStart(4)} (0x${glyphId.toString(16).toUpperCase()}) | ` +
      `${String.fromCodePoint(cmapUnicode)} U+${cmapUnicode.toString(16).toUpperCase()} | ` +
      `${String.fromCodePoint(fontUnicode)} U+${fontUnicode.toString(16).toUpperCase()} | ` +
      `${shift > 0 ? '+' : ''}${shift}`
    );
    corrections.set(cmapUnicode, fontUnicode);
    mismatchCount++;
  } else {
    matchCount++;
  }
}

console.log(`\nMatches: ${matchCount}, Mismatches: ${mismatchCount}\n`);

// ─── 4. Generate correction table ───────────────────────────────────────────

console.log('=== GENERATED CORRECTION TABLE ===\n');
console.log('// Copy this into fidel-correction.service.ts');
console.log('// Generated from PGUNICODE2.TTF cmap vs ቅፅ-21.pdf ToUnicode CMap\n');

const sortedCorrections = [...corrections.entries()].sort((a, b) => a[0] - b[0]);
for (const [wrong, correct] of sortedCorrections) {
  const shift = correct - wrong;
  console.log(
    `table.set(0x${wrong.toString(16)}, 0x${correct.toString(16)}); ` +
    `// ${String.fromCodePoint(wrong)} → ${String.fromCodePoint(correct)} (${shift > 0 ? '+' : ''}${shift})`
  );
}

console.log(`\n// Total: ${corrections.size} corrections`);

// ─── 5. Compare with our existing table ─────────────────────────────────────

console.log('\n=== COMPARISON WITH EXISTING CORRECTION TABLE ===\n');

// Our existing corrections
const existing = new Map();
for (let i = 0x1207; i <= 0x120f; i++) existing.set(i, i + 1);
for (let i = 0x1210; i <= 0x1217; i++) existing.set(i, i + 1);
existing.set(0x1223, 0x1233); // ሣ→ሳ
for (let i = 0x12CF; i <= 0x12D7; i++) existing.set(i, i + 1);
for (let i = 0x12EF; i <= 0x12F7; i++) existing.set(i, i + 1);
for (let i = 0x1347; i <= 0x134F; i++) existing.set(i, i + 1);

// Check for entries in font-derived but not in existing
let newEntries = 0;
for (const [wrong, correct] of corrections) {
  if (!existing.has(wrong)) {
    console.log(
      `NEW: ${String.fromCodePoint(wrong)} (U+${wrong.toString(16).toUpperCase()}) → ` +
      `${String.fromCodePoint(correct)} (U+${correct.toString(16).toUpperCase()}) — not in existing table`
    );
    newEntries++;
  } else if (existing.get(wrong) !== correct) {
    console.log(
      `CONFLICT: U+${wrong.toString(16).toUpperCase()} — existing says → U+${existing.get(wrong).toString(16).toUpperCase()}, ` +
      `font says → U+${correct.toString(16).toUpperCase()}`
    );
  }
}

// Check for entries in existing but not in font-derived
let extraEntries = 0;
for (const [wrong, correct] of existing) {
  if (!corrections.has(wrong)) {
    console.log(
      `EXTRA (in our table but not confirmed by font): ` +
      `${String.fromCodePoint(wrong)} (U+${wrong.toString(16).toUpperCase()}) → ` +
      `${String.fromCodePoint(correct)} (U+${correct.toString(16).toUpperCase()})`
    );
    extraEntries++;
  }
}

if (newEntries === 0 && extraEntries === 0) {
  console.log('✓ Perfect match! Our existing table matches the font-derived corrections exactly.');
} else {
  console.log(`\n${newEntries} new entries, ${extraEntries} unconfirmed entries`);
}
