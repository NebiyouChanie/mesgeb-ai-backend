/**
 * Definitive analysis of the Power Geez ToUnicode CMap shift mechanism.
 *
 * Key insight: The CMap assigns 8 Unicode positions per Ethiopic family
 * (including the wa form at position 7). But for certain families, the font
 * only has 7 actual glyphs (no wa form). This causes the CMap to
 * "over-count" by 1 at those family boundaries, shifting all subsequent
 * characters by +1 until the next gap in the glyph ID space re-aligns.
 */
const fs = require('fs');
const zlib = require('zlib');

const pdf = fs.readFileSync('/home/nebiyou/mvp/ቅፅ-21.pdf');
const pdfStr = pdf.toString('latin1');

// Extract all Ethiopic CMap entries
const byGid = new Map();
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
        if (uni >= 0x1200 && uni <= 0x137F && !byGid.has(gid)) byGid.set(gid, uni);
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
          if (uni >= 0x1200 && uni <= 0x137F && !byGid.has(start + i)) byGid.set(start + i, uni);
        }
      }
    }
  }
}

// Filter to main glyph range (0xDE-0x22C), excluding the secondary copies at 0x5E4+
const mainEntries = [...byGid.entries()]
  .filter(([gid]) => gid >= 0xDE && gid <= 0x22C)
  .sort((a, b) => a[0] - b[0]);

console.log('=== SHIFT MECHANISM ANALYSIS ===\n');
console.log('The CMap maps glyph IDs → Unicode. Glyph IDs are sequential within the font.');
console.log('If the CMap over-counts a family (allocates 8 slots where font has 7 glyphs),');
console.log('all subsequent characters shift +1 until a gap re-aligns.\n');

// Build the "true" mapping by checking if each character is in our correction table
// Our corrections: wrong → correct (wrong = what CMap says, correct = what it should be)
const correctionTable = new Map();
// ለ family + bridge (1207-120F, skip 120E)
[0x1207,0x1208,0x1209,0x120A,0x120B,0x120C,0x120D,0x120F].forEach(c => correctionTable.set(c, c+1));
// ሐ family (1210-1217)
for (let i = 0x1210; i <= 0x1217; i++) correctionTable.set(i, i+1);
// ሣ→ሳ
correctionTable.set(0x1223, 0x1233);
// ዐ family (12CF-12D7)
for (let i = 0x12CF; i <= 0x12D7; i++) correctionTable.set(i, i+1);
// ደ family (12EF-12F7)
for (let i = 0x12EF; i <= 0x12F7; i++) correctionTable.set(i, i+1);
// ፈ family (1347-134F)
for (let i = 0x1347; i <= 0x134F; i++) correctionTable.set(i, i+1);

// Now walk through the CMap and check each entry
let shiftedCount = 0;
let correctCount = 0;
let missedCount = 0; // chars that MIGHT be shifted but aren't in our table

// Track which families are empirically shifted
const shiftedFamilies = new Set();
const correctFamilies = new Set();

for (const [gid, cmapUni] of mainEntries) {
  const correction = correctionTable.get(cmapUni);
  const family = Math.floor((cmapUni - 0x1200) / 8);
  const order = (cmapUni - 0x1200) % 8;

  if (correction) {
    shiftedFamilies.add(family);
    shiftedCount++;
  } else {
    correctFamilies.add(family);
    correctCount++;
  }
}

console.log(`Characters in CMap: ${mainEntries.length}`);
console.log(`In our correction table (shifted): ${shiftedCount}`);
console.log(`Not corrected (assumed correct): ${correctCount}\n`);

// Show full mapping with shift status
console.log('=== FULL GLYPH MAP (main range) ===\n');
console.log('Glyph  CMap→   Char  Corrected→  Status');
console.log('─'.repeat(60));

let currentFamily = -1;
for (const [gid, cmapUni] of mainEntries) {
  const family = Math.floor((cmapUni - 0x1200) / 8);
  const order = (cmapUni - 0x1200) % 8;
  const correction = correctionTable.get(cmapUni);

  if (family !== currentFamily) {
    console.log(''); // blank line between families
    currentFamily = family;
  }

  const corrStr = correction
    ? `→ ${String.fromCodePoint(correction)} (U+${correction.toString(16).toUpperCase()})`
    : '';
  const status = correction ? '⚠ SHIFTED' : '✓ correct';

  console.log(
    `0x${gid.toString(16).toUpperCase().padStart(3,'0')}  U+${cmapUni.toString(16).toUpperCase()}  ` +
    `${String.fromCodePoint(cmapUni)}   ${corrStr.padEnd(20)} ${status}`
  );
}

// Identify families that overlap between shifted and correct
const overlap = [...shiftedFamilies].filter(f => correctFamilies.has(f));
if (overlap.length > 0) {
  console.log('\n⚠ Families with MIXED status (some chars shifted, some not):');
  for (const f of overlap) {
    const base = 0x1200 + f * 8;
    console.log(`  Family ${f}: base U+${base.toString(16).toUpperCase()} (${String.fromCodePoint(base)})`);
  }
}

// Check for potentially missed corrections:
// Are there characters extracted as wa forms (order 7) that we're NOT correcting?
console.log('\n=== WA FORMS (order 7) IN CMAP ===');
console.log('These are 8th-order characters. High frequency in extracted text = likely shifted.\n');

for (const [gid, cmapUni] of mainEntries) {
  const order = (cmapUni - 0x1200) % 8;
  if (order !== 7) continue;
  const correction = correctionTable.get(cmapUni);
  const status = correction ? 'CORRECTED' : 'not corrected';
  console.log(
    `  Glyph 0x${gid.toString(16).toUpperCase()} → ${String.fromCodePoint(cmapUni)} (U+${cmapUni.toString(16).toUpperCase()}) — ${status}`
  );
}
