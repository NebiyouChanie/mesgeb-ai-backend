const fs = require('fs');
const zlib = require('zlib');

const pdf = fs.readFileSync('/home/nebiyou/mvp/ቅፅ-21.pdf');
const pdfStr = pdf.toString('latin1');

// Extract all Ethiopic CMap entries (same logic as before)
const allMappings = [];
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
        if (uni >= 0x1200 && uni <= 0x137F) allMappings.push({ gid, uni });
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
          if (uni >= 0x1200 && uni <= 0x137F) allMappings.push({ gid: start + i, uni });
        }
      }
    }
  }
}

// Sort by glyph ID and deduplicate
const byGid = new Map();
for (const e of allMappings) {
  if (!byGid.has(e.gid)) byGid.set(e.gid, e.uni);
}
const sorted = [...byGid.entries()].sort((a, b) => a[0] - b[0]);

console.log('=== Glyph ID → Unicode offset analysis ===\n');
console.log('If CMap is correct, offset (unicode - glyphId) should be constant.');
console.log('Changes in offset indicate where the font\'s glyph ordering disagrees with the CMap.\n');

let prevOffset = null;
let prevGid = null;
let offsetChanges = [];

for (const [gid, uni] of sorted) {
  if (uni < 0x1200 || uni > 0x137F) continue;
  const offset = uni - gid;

  if (prevOffset !== null && offset !== prevOffset) {
    const change = offset - prevOffset;
    offsetChanges.push({ gid, uni, prevGid, change, newOffset: offset, prevOffset });
    console.log(
      `OFFSET CHANGE at glyph 0x${gid.toString(16).toUpperCase()}: ` +
      `0x${prevOffset.toString(16)} → 0x${offset.toString(16)} (${change > 0 ? '+' : ''}${change}) ` +
      `| prev: glyph 0x${prevGid.toString(16)} → U+${byGid.get(prevGid).toString(16).toUpperCase()} (${String.fromCodePoint(byGid.get(prevGid))}) ` +
      `| curr: glyph 0x${gid.toString(16)} → U+${uni.toString(16).toUpperCase()} (${String.fromCodePoint(uni)})`
    );

    // Also note if there's a gap in glyph IDs
    if (gid - prevGid > 1) {
      console.log(`  (gap: ${gid - prevGid - 1} missing glyph IDs between 0x${prevGid.toString(16)} and 0x${gid.toString(16)})`);
    }
  }

  prevOffset = offset;
  prevGid = gid;
}

console.log(`\n=== Summary: ${offsetChanges.length} offset changes found ===\n`);

// Now show the continuous offset zones
console.log('Offset zones:');
let zoneStart = sorted[0];
let currentOffset = sorted[0][1] - sorted[0][0];
for (let i = 1; i < sorted.length; i++) {
  const [gid, uni] = sorted[i];
  if (uni < 0x1200 || uni > 0x137F) continue;
  const offset = uni - gid;
  if (offset !== currentOffset) {
    const [startGid, startUni] = zoneStart;
    console.log(
      `  Offset 0x${currentOffset.toString(16)}: ` +
      `glyphs 0x${startGid.toString(16)}-0x${sorted[i-1][0].toString(16)} ` +
      `→ U+${startUni.toString(16).toUpperCase()}-U+${sorted[i-1][1].toString(16).toUpperCase()} ` +
      `(${String.fromCodePoint(startUni)}…${String.fromCodePoint(sorted[i-1][1])})`
    );
    zoneStart = sorted[i];
    currentOffset = offset;
  }
}
// Print last zone
const [startGid, startUni] = zoneStart;
const lastEntry = sorted[sorted.length - 1];
console.log(
  `  Offset 0x${currentOffset.toString(16)}: ` +
  `glyphs 0x${startGid.toString(16)}-0x${lastEntry[0].toString(16)} ` +
  `→ U+${startUni.toString(16).toUpperCase()}-U+${lastEntry[1].toString(16).toUpperCase()} ` +
  `(${String.fromCodePoint(startUni)}…${String.fromCodePoint(lastEntry[1])})`
);

// Now compare with our correction table
console.log('\n\n=== Comparison with our empirical correction table ===\n');
console.log('Our table says: characters in the CMap at these Unicode values are WRONG.');
console.log('They should be +1 (i.e., the font glyph represents the NEXT character).\n');

// Our correction: wrong → correct
const corrections = new Map();
// ለ family + bridge
for (let i = 0x1207; i <= 0x120F; i++) {
  if (i === 0x120E) continue; // 120E not in table (ሎ is the 7th order, wa=120F goes to next family)
  corrections.set(i, i + 1);
}
// ሐ family
for (let i = 0x1210; i <= 0x1217; i++) corrections.set(i, i + 1);
// ሣ→ሳ special
corrections.set(0x1223, 0x1233);
// ዐ family + bridge
for (let i = 0x12CF; i <= 0x12D7; i++) corrections.set(i, i + 1);
// ደ family + bridge
for (let i = 0x12EF; i <= 0x12F7; i++) corrections.set(i, i + 1);
// ፈ family + bridge
for (let i = 0x1347; i <= 0x134F; i++) corrections.set(i, i + 1);

// For each corrected char, find it in the CMap
for (const [wrong, correct] of [...corrections.entries()].sort((a, b) => a - b)) {
  // Find which glyph ID maps to the 'wrong' unicode
  const entry = allMappings.find(e => e.uni === wrong);
  if (entry) {
    const offset = wrong - entry.gid;
    console.log(
      `  Glyph 0x${entry.gid.toString(16).toUpperCase()} → CMap says ${String.fromCodePoint(wrong)} (U+${wrong.toString(16).toUpperCase()}) ` +
      `| We correct to ${String.fromCodePoint(correct)} (U+${correct.toString(16).toUpperCase()}) ` +
      `| offset=0x${offset.toString(16)}`
    );
  } else {
    console.log(
      `  U+${wrong.toString(16).toUpperCase()} (${String.fromCodePoint(wrong)}) → U+${correct.toString(16).toUpperCase()} (${String.fromCodePoint(correct)}) [not in CMap subset]`
    );
  }
}
