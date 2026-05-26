/**
 * Extract the internal cmap table from Power Geez Unicode2 TTF
 * and map glyph IDs to their correct Unicode codepoints.
 *
 * The cmap table is the font's INTERNAL mapping (glyph → Unicode).
 * This represents the CORRECT mapping — what each glyph actually is.
 * Comparing this against the PDF's ToUnicode CMap reveals exactly
 * which characters the CMap gets wrong.
 */
const opentype = require('opentype.js');
const fs = require('fs');

const fontPath = '/home/nebiyou/mvp/font/PGUNICODE2.TTF';
const buffer = fs.readFileSync(fontPath);
const font = opentype.parse(buffer.buffer);

console.log('Font:', font.names.fontFamily?.en || 'unknown');
console.log('Version:', font.names.version?.en || 'unknown');
console.log('Glyphs:', font.numGlyphs);
console.log('');

// Extract all Ethiopic mappings from the font's cmap
// The cmap maps Unicode codepoint → glyph index
// We need the reverse: glyph index → Unicode codepoint

const glyphToUnicode = new Map(); // glyphIndex → [unicodeCodepoints]

// Iterate all Ethiopic codepoints and see which glyph they map to
for (let cp = 0x1200; cp <= 0x137F; cp++) {
  const glyph = font.charToGlyph(String.fromCodePoint(cp));
  if (glyph && glyph.index > 0) { // index 0 = .notdef
    if (!glyphToUnicode.has(glyph.index)) {
      glyphToUnicode.set(glyph.index, []);
    }
    glyphToUnicode.get(glyph.index).push(cp);
  }
}

// Also check extended Ethiopic ranges
for (let cp = 0x1380; cp <= 0x139F; cp++) {
  const glyph = font.charToGlyph(String.fromCodePoint(cp));
  if (glyph && glyph.index > 0) {
    if (!glyphToUnicode.has(glyph.index)) {
      glyphToUnicode.set(glyph.index, []);
    }
    glyphToUnicode.get(glyph.index).push(cp);
  }
}

// Sort by glyph index
const sorted = [...glyphToUnicode.entries()].sort((a, b) => a[0] - b[0]);

console.log(`=== Font cmap: ${sorted.length} Ethiopic glyphs ===\n`);

// Group by Ethiopic family
const familyNames = {
  0: 'ሀ', 1: 'ለ', 2: 'ሐ', 3: 'መ', 4: 'ሠ', 5: 'ረ', 6: 'ሰ', 7: 'ሸ',
  8: 'ቀ', 10: 'በ', 11: 'ቨ', 12: 'ተ', 13: 'ቸ', 14: 'ኀ', 15: 'ነ',
  16: 'ኘ', 17: 'አ', 18: 'ከ', 20: 'ወ', 21: 'ዐ', 22: 'ዘ', 23: 'ዠ',
  24: 'የ', 25: 'ደ', 27: 'ጀ', 28: 'ገ', 30: 'ጠ', 31: 'ጨ',
  32: 'ጰ', 33: 'ጸ', 34: 'ፀ', 35: 'ፈ', 36: 'ፐ',
};

let currentFamily = -1;
for (const [glyphIdx, codepoints] of sorted) {
  for (const cp of codepoints) {
    const family = Math.floor((cp - 0x1200) / 8);
    const order = (cp - 0x1200) % 8;

    if (family !== currentFamily) {
      const fname = familyNames[family] || `?${family}`;
      console.log(`\n── ${fname} family (${family}) ──`);
      currentFamily = family;
    }

    const char = String.fromCodePoint(cp);
    const orderName = ['base', '2nd', '3rd', '4th', '5th', '6th', '7th', 'wa'][order];
    console.log(
      `  Glyph ${glyphIdx.toString().padStart(3)} → U+${cp.toString(16).toUpperCase()} ${char} (${orderName})`
    );
  }
}

// Now the critical comparison: build what the font says vs what a +1 shifted CMap would say
console.log('\n\n=== BUILDING CORRECTION TABLE FROM FONT CMAP ===\n');
console.log('For each glyph in sequence, if the font cmap says glyph N = char X,');
console.log('but a +1 shifted CMap would extract char X-1, then X-1 → X is a correction.\n');

// Build glyph sequence: the font's actual ordering
const glyphSequence = sorted.flatMap(([idx, cps]) =>
  cps.map(cp => ({ glyphIdx: idx, unicode: cp }))
).sort((a, b) => a.glyphIdx - b.glyphIdx);

// Show the complete glyph→unicode mapping
console.log('GlyphIdx | Font says (correct) | Char');
console.log('---------|---------------------|-----');
for (const { glyphIdx, unicode } of glyphSequence) {
  console.log(
    `  ${glyphIdx.toString().padStart(4)} | U+${unicode.toString(16).toUpperCase().padStart(4, '0')} | ${String.fromCodePoint(unicode)}`
  );
}

// Count how many glyphs per family (to detect wa forms)
console.log('\n\n=== GLYPHS PER FAMILY ===');
const familyGlyphCounts = new Map();
for (const { unicode } of glyphSequence) {
  const family = Math.floor((unicode - 0x1200) / 8);
  familyGlyphCounts.set(family, (familyGlyphCounts.get(family) || 0) + 1);
}

for (const [family, count] of [...familyGlyphCounts.entries()].sort((a, b) => a[0] - b[0])) {
  const fname = familyNames[family] || `?${family}`;
  const hasWa = count === 8 ? '(has wa form)' : `(${count} orders)`;
  console.log(`  ${fname} (${family}): ${count} glyphs ${hasWa}`);
}
