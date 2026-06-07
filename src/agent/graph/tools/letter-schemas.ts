// ─── Schema-driven letter templates ──────────────────────────────────────────
// Each schema defines the strict structural blocks for a document type.
// The LLM fills only content fields; the skeleton is pre-built by the tool.

export interface SchemaBlock {
  /** Block type matching the document IR block types. */
  type: string;
  /** Whether this block must be present in the final output. */
  required: boolean;
  /** Placeholder text shown to the LLM as a hint for what to write. */
  placeholder?: string;
  /** Display label (e.g. "ጉዳዩ፦", "ግልባጭ"). */
  label?: string;
  /** Content template — "{content}" is replaced with the LLM's text. */
  format?: string;
  /** Minimum number of blocks of this type (for paragraphs). */
  minCount?: number;
  /** Default formatting applied to this block. */
  defaultFormatting?: {
    bold?: boolean;
    underline?: boolean;
    alignment?: string;
    fontSize?: number;
    color?: string;
  };
}

export interface LetterSchema {
  /** Machine key used in tool calls. */
  documentType: string;
  /** Human-readable Amharic name. */
  nameAmharic: string;
  /** Human-readable English name. */
  nameEnglish: string;
  /** Ordered list of structural blocks. */
  blocks: SchemaBlock[];
  /** Default language for this document type. */
  defaultLanguage?: 'am' | 'en' | 'am+en';
}

// ─── Schema registry ─────────────────────────────────────────────────────────

const SCHEMAS: Record<string, LetterSchema> = {

  // ── Warning Notice ───────────────────────────────────────────────────────
  warning_notice: {
    documentType: 'warning_notice',
    nameAmharic: 'የማስጠንቀቂያ ደብዳቤ',
    nameEnglish: 'Warning Notice',
    defaultLanguage: 'am',
    blocks: [
      {
        type: 'referenceNumber', required: true,
        placeholder: 'የደብዳቤ ቁጥር (ለምሳሌ፦ ድርጅት/ክፍል/መስመር/ዓ.ም)',
        label: 'ቁጥር',
        defaultFormatting: { alignment: 'left' },
      },
      {
        type: 'date', required: true,
        placeholder: 'ቀን (በኢትዮጵያ ዘመን አቆጣጠር)',
        label: 'ቀን',
        defaultFormatting: { alignment: 'right' },
      },
      {
        type: 'recipient', required: true,
        placeholder: 'ማዕረግ፣ ሙሉ ስም እና ተቋም ይፃፉ',
        label: 'ለ',
        defaultFormatting: { bold: true },
      },
      {
        type: 'subjectLine', required: true,
        placeholder: 'የደብዳቤው አርእስት (ለምሳሌ፦ የማስጠንቀቂያ ማስታወቂያ)',
        label: 'ጉዳዩ፦',
        format: 'ጉዳዩ፦ {content}',
        defaultFormatting: { bold: true, underline: true },
      },
      {
        type: 'salutation', required: true,
        placeholder: 'ሰላምታ (ለምሳሌ፦ እጅግ የተከበራችሁ...)',
        label: 'ሰላምታ',
      },
      {
        type: 'paragraph', required: true, minCount: 1,
        placeholder: 'የደብዳቤው ዋና ይዘት፤ የማስጠንቀቂያው ምክንያት፣ የተስተዋሉ ችግሮች፣ የሚጠበቀው እርማት እና ቀጣይ እርምጃዎች',
        defaultFormatting: { alignment: 'justified' },
      },
      {
        type: 'closing', required: true,
        placeholder: 'መዝጊያ ሰላምታ (ለምሳሌ፦ ከሰላምታ ጋር / ከከበረ ሰላምታ ጋር)',
        label: 'ከሰላምታ ጋር',
      },
      {
        type: 'signatory', required: true,
        placeholder: 'የላኪው ሙሉ ስም፣ የስራ መደብ እና ተቋም',
        label: 'ፊርማ',
        defaultFormatting: { bold: true, alignment: 'center' },
      },
      {
        type: 'cc', required: false,
        placeholder: 'የግልባጭ ተቀባዮች ዝርዝር',
        label: 'ግልባጭ፦',
      },
    ],
  },

  // ── Employment Verification Letter ─────────────────────────────────────────
  employment_verification: {
    documentType: 'employment_verification',
    nameAmharic: 'የሥራ ማረጋገጫ ደብዳቤ',
    nameEnglish: 'Employment Verification Letter',
    defaultLanguage: 'am+en',
    blocks: [
      {
        type: 'referenceNumber', required: true,
        placeholder: 'የደብዳቤ ቁጥር',
        label: 'ቁጥር',
        defaultFormatting: { alignment: 'left' },
      },
      {
        type: 'date', required: true,
        placeholder: 'ቀን',
        label: 'ቀን',
        defaultFormatting: { alignment: 'right' },
      },
      {
        type: 'recipient', required: true,
        placeholder: 'የተቀባዩ ማዕረግ፣ ስም እና ተቋም',
        label: 'ለ',
        defaultFormatting: { bold: true },
      },
      {
        type: 'subjectLine', required: true,
        placeholder: 'የደብዳቤው ጉዳይ (ለምሳሌ፦ የሥራ ማረጋገጫ)',
        label: 'ጉዳዩ፦',
        format: 'ጉዳዩ፦ {content}',
        defaultFormatting: { bold: true, underline: true },
      },
      {
        type: 'salutation', required: true,
        placeholder: 'ሰላምታ',
        label: 'ሰላምታ',
      },
      {
        type: 'paragraph', required: true, minCount: 2,
        placeholder: 'የማረጋገጫው ይዘት፤ የሰራተኛው ሙሉ ስም፣ የስራ መደብ፣ የአገልግሎት ጊዜ፣ ደሞዝ እና ሌላ አስፈላጊ መረጃ',
        defaultFormatting: { alignment: 'justified' },
      },
      {
        type: 'closing', required: true,
        placeholder: 'መዝጊያ ሰላምታ',
        label: 'ከሰላምታ ጋር',
      },
      {
        type: 'signatory', required: true,
        placeholder: 'የሚያረጋግጠው ሰው ስም እና የስራ መደብ',
        label: 'ፊርማ',
        defaultFormatting: { bold: true, alignment: 'center' },
      },
      {
        type: 'cc', required: false,
        placeholder: 'ግልባጭ',
        label: 'ግልባጭ፦',
      },
    ],
  },

  // ── Request for Quotation ──────────────────────────────────────────────────
  request_for_quotation: {
    documentType: 'request_for_quotation',
    nameAmharic: 'የዋጋ ጥቅስ ጥያቄ ደብዳቤ',
    nameEnglish: 'Request for Quotation',
    defaultLanguage: 'am+en',
    blocks: [
      {
        type: 'referenceNumber', required: true,
        placeholder: 'የደብዳቤ ቁጥር',
        label: 'ቁጥር',
        defaultFormatting: { alignment: 'left' },
      },
      {
        type: 'date', required: true,
        placeholder: 'ቀን',
        label: 'ቀን',
        defaultFormatting: { alignment: 'right' },
      },
      {
        type: 'recipient', required: true,
        placeholder: 'የአቅራቢው ተቋም ስም እና አድራሻ',
        label: 'ለ',
        defaultFormatting: { bold: true },
      },
      {
        type: 'subjectLine', required: true,
        placeholder: 'የጥያቄው ጉዳይ (ለምሳሌ፦ የቢሮ ዕቃዎች የዋጋ ጥቅስ ጥያቄ)',
        label: 'ጉዳዩ፦',
        format: 'ጉዳዩ፦ {content}',
        defaultFormatting: { bold: true, underline: true },
      },
      {
        type: 'salutation', required: true,
        placeholder: 'ሰላምታ',
        label: 'ሰላምታ',
      },
      {
        type: 'paragraph', required: true, minCount: 1,
        placeholder: 'የጥያቄው መግለጫ፤ የሚፈለጉ ዕቃዎች ወይም አገልግሎቶች ዝርዝር፣ መስፈርቶች፣ ብዛት፣ የማስረከቢያ ቀን እና የጨረታ ማስረከቢያ ቀን',
        defaultFormatting: { alignment: 'justified' },
      },
      {
        type: 'closing', required: true,
        placeholder: 'መዝጊያ ሰላምታ',
        label: 'ከሰላምታ ጋር',
      },
      {
        type: 'signatory', required: true,
        placeholder: 'የጥያቄ አቅራቢው ስም እና የስራ መደብ',
        label: 'ፊርማ',
        defaultFormatting: { bold: true, alignment: 'center' },
      },
      {
        type: 'cc', required: false,
        placeholder: 'ግልባጭ',
        label: 'ግልባጭ፦',
      },
    ],
  },

  // ── Internal Memo ──────────────────────────────────────────────────────────
  internal_memo: {
    documentType: 'internal_memo',
    nameAmharic: 'የውስጥ ማስታወሻ',
    nameEnglish: 'Internal Memorandum',
    defaultLanguage: 'am',
    blocks: [
      {
        type: 'referenceNumber', required: true,
        placeholder: 'የማስታወሻ ቁጥር',
        label: 'ቁጥር',
        defaultFormatting: { alignment: 'left' },
      },
      {
        type: 'date', required: true,
        placeholder: 'ቀን',
        label: 'ቀን',
        defaultFormatting: { alignment: 'right' },
      },
      {
        type: 'recipient', required: true,
        placeholder: 'ለ፦ የተቀባዩ ማዕረግ እና ስም',
        label: 'ለ',
        defaultFormatting: { bold: true },
      },
      {
        type: 'subjectLine', required: true,
        placeholder: 'የማስታወሻው ጉዳይ',
        label: 'ጉዳዩ፦',
        format: 'ጉዳዩ፦ {content}',
        defaultFormatting: { bold: true, underline: true },
      },
      {
        type: 'paragraph', required: true, minCount: 1,
        placeholder: 'የማስታወሻው ይዘት፤ ማብራሪያ ወይም መመሪያ',
        defaultFormatting: { alignment: 'justified' },
      },
      {
        type: 'closing', required: true,
        placeholder: 'መዝጊያ ሰላምታ',
        label: 'ከሰላምታ ጋር',
      },
      {
        type: 'signatory', required: true,
        placeholder: 'የላኪው ስም እና የስራ መደብ',
        label: 'ፊርማ',
        defaultFormatting: { bold: true, alignment: 'center' },
      },
      {
        type: 'cc', required: false,
        placeholder: 'ግልባጭ',
        label: 'ግልባጭ፦',
      },
    ],
  },

  // ── Request for Cooperation ────────────────────────────────────────────────
  request_for_cooperation: {
    documentType: 'request_for_cooperation',
    nameAmharic: 'የትብብር ደብዳቤ',
    nameEnglish: 'Request for Cooperation',
    defaultLanguage: 'am',
    blocks: [
      {
        type: 'referenceNumber', required: true,
        placeholder: 'የደብዳቤ ቁጥር',
        label: 'ቁጥር',
        defaultFormatting: { alignment: 'left' },
      },
      {
        type: 'date', required: true,
        placeholder: 'ቀን',
        label: 'ቀን',
        defaultFormatting: { alignment: 'right' },
      },
      {
        type: 'recipient', required: true,
        placeholder: 'የተቀባዩ ማዕረግ፣ ሙሉ ስም እና ተቋም',
        label: 'ለ',
        defaultFormatting: { bold: true },
      },
      {
        type: 'subjectLine', required: true,
        placeholder: 'የትብብሩ ጉዳይ',
        label: 'ጉዳዩ፦',
        format: 'ጉዳዩ፦ {content}',
        defaultFormatting: { bold: true, underline: true },
      },
      {
        type: 'salutation', required: true,
        placeholder: 'ሰላምታ',
        label: 'ሰላምታ',
      },
      {
        type: 'paragraph', required: true, minCount: 1,
        placeholder: 'የትብብር ጥያቄው ዝርዝር፤ የትብብሩ አላማ፣ የሚጠበቀው ድጋፍ፣ የጊዜ ገደብ እና የተጠሪ ሰው',
        defaultFormatting: { alignment: 'justified' },
      },
      {
        type: 'closing', required: true,
        placeholder: 'መዝጊያ ሰላምታ',
        label: 'ከሰላምታ ጋር',
      },
      {
        type: 'signatory', required: true,
        placeholder: 'የላኪው ስም እና የስራ መደብ',
        label: 'ፊርማ',
        defaultFormatting: { bold: true, alignment: 'center' },
      },
      {
        type: 'cc', required: false,
        placeholder: 'ግልባጭ',
        label: 'ግልባጭ፦',
      },
    ],
  },

  // ── General Formal Letter (fallback) ───────────────────────────────────────
  general_letter: {
    documentType: 'general_letter',
    nameAmharic: 'ደብዳቤ',
    nameEnglish: 'Formal Letter',
    defaultLanguage: 'am',
    blocks: [
      {
        type: 'referenceNumber', required: false,
        placeholder: 'የደብዳቤ ቁጥር',
        label: 'ቁጥር',
        defaultFormatting: { alignment: 'left' },
      },
      {
        type: 'date', required: true,
        placeholder: 'ቀን',
        label: 'ቀን',
        defaultFormatting: { alignment: 'right' },
      },
      {
        type: 'recipient', required: true,
        placeholder: 'ማዕረግ፣ ስም እና ተቋም',
        label: 'ለ',
        defaultFormatting: { bold: true },
      },
      {
        type: 'subjectLine', required: true,
        placeholder: 'የደብዳቤው ጉዳይ',
        label: 'ጉዳዩ፦',
        format: 'ጉዳዩ፦ {content}',
        defaultFormatting: { bold: true, underline: true },
      },
      {
        type: 'salutation', required: true,
        placeholder: 'ሰላምታ',
        label: 'ሰላምታ',
      },
      {
        type: 'paragraph', required: true, minCount: 1,
        placeholder: 'የደብዳቤው ዋና ይዘት',
        defaultFormatting: { alignment: 'justified' },
      },
      {
        type: 'closing', required: true,
        placeholder: 'መዝጊያ ሰላምታ',
        label: 'ከሰላምታ ጋር',
      },
      {
        type: 'signatory', required: true,
        placeholder: 'ስም እና የስራ መደብ',
        label: 'ፊርማ',
        defaultFormatting: { bold: true, alignment: 'center' },
      },
      {
        type: 'cc', required: false,
        placeholder: 'ግልባጭ',
        label: 'ግልባጭ፦',
      },
    ],
  },
};

// ─── Public API ───────────────────────────────────────────────────────────────

/** Returns all available letter type keys. */
export function getLetterTypeKeys(): string[] {
  return Object.keys(SCHEMAS);
}

/** Returns the schema for a given document type, or the general_letter fallback. */
export function getLetterSchema(documentType: string): LetterSchema {
  return SCHEMAS[documentType] ?? SCHEMAS['general_letter'];
}

/** Returns a human-readable list of available letter types for the LLM prompt. */
export function describeAvailableLetterTypes(): string {
  return Object.values(SCHEMAS)
    .map((s) => `- **${s.documentType}**: ${s.nameAmharic} (${s.nameEnglish})`)
    .join('\n');
}
