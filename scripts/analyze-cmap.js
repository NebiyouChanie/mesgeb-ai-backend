const fs = require('fs');
const zlib = require('zlib');

const pdf = fs.readFileSync('/home/nebiyou/mvp/ቅፅ-21.pdf');
const pdfStr = pdf.toString('latin1');

// Find all ToUnicode object references
const tounicodeRefs = [];
const tuRegex = /\/ToUnicode\s+(\d+)\s+(\d+)\s+R/g;
let m;
while ((m = tuRegex.exec(pdfStr)) !== null) {
  tounicodeRefs.push(parseInt(m[1]));
}
const uniqueRefs = [...new Set(tounicodeRefs)];
console.log('ToUnicode object refs:', uniqueRefs);

// Also find which font each ToUnicode belongs to
const fontRegex = /\/BaseFont\s*\/([^\s\/\]]+)[\s\S]*?\/ToUnicode\s+(\d+)\s+\d+\s+R/g;
const fontMap = {};
while ((m = fontRegex.exec(pdfStr)) !== null) {
  fontMap[m[2]] = m[1];
}
console.log('Font mapping:', fontMap);

// Extract and decompress each CMap stream
const allMappings = [];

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
  try {
    text = zlib.inflateSync(streamData).toString('utf8');
  } catch(e) {
    text = streamData.toString('utf8');
  }

  if (!text.includes('beginbf')) continue;

  const fontName = fontMap[objNum] || 'unknown';
  console.log(`\n=== Object ${objNum} (${fontName}) ===`);

  // Parse beginbfchar entries: <srcCode> <dstCode>
  const bfcharRegex = /(\d+)\s+beginbfchar\n([\s\S]*?)endbfchar/g;
  while ((m = bfcharRegex.exec(text)) !== null) {
    const lines = m[2].trim().split('\n');
    for (const line of lines) {
      const parts = line.match(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/);
      if (parts) {
        const glyphId = parseInt(parts[1], 16);
        const unicode = parseInt(parts[2], 16);
        if (unicode >= 0x1200 && unicode <= 0x137F) {
          allMappings.push({ objNum, fontName, glyphId, unicode, type: 'char' });
        }
      }
    }
  }

  // Parse beginbfrange entries: <start> <end> <dstStart>
  const bfrangeRegex = /(\d+)\s+beginbfrange\n([\s\S]*?)endbfrange/g;
  while ((m = bfrangeRegex.exec(text)) !== null) {
    const lines = m[2].trim().split('\n');
    for (const line of lines) {
      const parts = line.match(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/);
      if (parts) {
        const start = parseInt(parts[1], 16);
        const end = parseInt(parts[2], 16);
        const dstStart = parseInt(parts[3], 16);
        for (let i = 0; i <= end - start; i++) {
          const unicode = dstStart + i;
          if (unicode >= 0x1200 && unicode <= 0x137F) {
            allMappings.push({ objNum, fontName, glyphId: start + i, unicode, type: 'range' });
          }
        }
      }
    }
  }
}

// Sort by unicode codepoint
allMappings.sort((a, b) => a.unicode - b.unicode || a.glyphId - b.glyphId);

console.log(`\n=== All Ethiopic mappings (${allMappings.length} total) ===`);

// Group by Ethiopic family (each family = 8 codepoints)
const families = new Map();
for (const entry of allMappings) {
  const familyIdx = Math.floor((entry.unicode - 0x1200) / 8);
  if (!families.has(familyIdx)) families.set(familyIdx, []);
  families.get(familyIdx).push(entry);
}

// Ethiopic family names (base characters at order 0)
const familyNames = {
  0: 'ሀ', 1: 'ለ', 2: 'ሐ', 3: 'መ', 4: 'ሠ', 5: 'ረ', 6: 'ሰ', 7: 'ሸ',
  8: 'ቀ', 9: 'ቈ', 10: 'በ', 11: 'ቨ', 12: 'ተ', 13: 'ቸ', 14: 'ኀ', 15: 'ነ',
  16: 'ኘ', 17: 'አ', 18: 'ከ', 19: 'ኸ', 20: 'ወ', 21: 'ዐ', 22: 'ዘ', 23: 'ዠ',
  24: 'የ', 25: 'ደ', 26: 'ዸ', 27: 'ጀ', 28: 'ገ', 29: 'ጘ', 30: 'ጠ', 31: 'ጨ',
  32: 'ጰ', 33: 'ጸ', 34: 'ፀ', 35: 'ፈ', 36: 'ፐ',
};

// Analyze each family for shift patterns
console.log('\nFamily | GlyphIDs → Unicode | Shift pattern');
console.log('-------|---------------------|---------------');

for (const [familyIdx, entries] of [...families.entries()].sort((a, b) => a[0] - b[0])) {
  const familyBase = 0x1200 + familyIdx * 8;
  const name = familyNames[familyIdx] || `?${familyIdx}`;

  // Check if glyph IDs are sequential and if there's a consistent offset
  const shifts = entries.map(e => ({
    glyphId: e.glyphId,
    unicode: e.unicode,
    order: e.unicode - familyBase,
    // Expected: if font is correct, glyphId should map sequentially
    // The "shift" is: what the CMap says (unicode) vs what it SHOULD say
  }));

  // Check glyph ID gaps - consecutive glyph IDs should map to consecutive unicode
  let shiftInfo = '';
  if (entries.length >= 2) {
    const glyphDiffs = [];
    const sortedByGlyph = [...entries].sort((a, b) => a.glyphId - b.glyphId);
    for (let i = 1; i < sortedByGlyph.length; i++) {
      const glyphDiff = sortedByGlyph[i].glyphId - sortedByGlyph[i-1].glyphId;
      const uniDiff = sortedByGlyph[i].unicode - sortedByGlyph[i-1].unicode;
      if (glyphDiff !== uniDiff) {
        shiftInfo += ` gap@${sortedByGlyph[i].glyphId.toString(16)}`;
      }
    }
    if (!shiftInfo) shiftInfo = 'sequential';
  }

  const detail = entries.map(e =>
    `${e.glyphId.toString(16).toUpperCase()}→${String.fromCodePoint(e.unicode)}(${e.unicode.toString(16).toUpperCase()})`
  ).join(' ');

  console.log(`${name} (${familyIdx}) | ${detail} | ${shiftInfo}`);
}

// Now the key analysis: look for glyph ID sequences that CROSS family boundaries
// This is the smoking gun for the +1 shift
console.log('\n=== Cross-family boundary analysis ===');
console.log('Looking for glyph ID sequences that should be in one family but map to another...\n');

const sortedAll = [...allMappings].sort((a, b) => a.glyphId - b.glyphId);
for (let i = 1; i < sortedAll.length; i++) {
  const prev = sortedAll[i-1];
  const curr = sortedAll[i];

  // Check if consecutive glyph IDs map to non-consecutive unicode
  if (curr.glyphId === prev.glyphId + 1 && curr.unicode !== prev.unicode + 1) {
    const prevFamily = Math.floor((prev.unicode - 0x1200) / 8);
    const currFamily = Math.floor((curr.unicode - 0x1200) / 8);
    if (prevFamily !== currFamily || Math.abs(curr.unicode - prev.unicode) > 2) {
      console.log(
        `GlyphID ${prev.glyphId.toString(16)}→U+${prev.unicode.toString(16)} (${String.fromCodePoint(prev.unicode)}) ` +
        `THEN ${curr.glyphId.toString(16)}→U+${curr.unicode.toString(16)} (${String.fromCodePoint(curr.unicode)}) ` +
        `[jump: ${curr.unicode - prev.unicode}]`
      );
    }
  }
}
