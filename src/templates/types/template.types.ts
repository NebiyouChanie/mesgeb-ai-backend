// ─── Block formatting ─────────────────────────────────────────────────────────

export interface BlockFormatting {
  bold?: boolean;
  underline?: boolean;
  italic?: boolean;
  alignment?: 'left' | 'center' | 'right' | 'justified';
  /** Indentation from left margin in mm */
  indentMm?: number;
  /** Font size override in points (if different from body default) */
  fontSize?: number;
  /** Text color as hex (omit for black) */
  color?: string;
}

// ─── Block types ──────────────────────────────────────────────────────────────

export type SingleBlockType =
  | 'orgName'         // organization name text (often large, bold, bilingual)
  | 'reference'       // reference/file number
  | 'date'            // date field
  | 'recipient'       // recipient name/address block
  | 'subject'         // subject line
  | 'salutation'      // greeting
  | 'paragraph'       // body paragraph
  | 'bulletList'      // unordered list
  | 'numberedList'    // ordered list
  | 'closing'         // closing phrase
  | 'signature'       // signature block (name, title, org)
  | 'cc'              // CC line
  | 'horizontalRule'  // divider line (rendered as paragraph bottom-border)
  | 'table'           // tabular data
  | 'spacer';         // intentional vertical space

/**
 * A single content block — one vertical unit in the document.
 */
export interface TemplateBlock {
  type: SingleBlockType;
  content: string;
  isVariable: boolean;
  variableName?: string;
  variablePrompt?: string;
  formatting: BlockFormatting;
  /** For list blocks: the list items */
  items?: Array<{
    content: string;
    isVariable: boolean;
    variableName?: string;
  }>;
  /** For table blocks: rows and cells */
  rows?: Array<Array<{
    content: string;
    isVariable: boolean;
  }>>;
}

/**
 * A column within a row — holds one or more vertically stacked blocks.
 * The column's widthPercent determines how much horizontal space it takes.
 */
export interface RowColumn {
  widthPercent: number;
  blocks: TemplateBlock[];
}

/**
 * A row block — expresses side-by-side (horizontal) layout.
 *
 * Rendered as a borderless table in the DOCX body. This is how the
 * two-column header works: left column has the org name / letterhead
 * position, right column has the reference number and date.
 */
export interface RowBlock {
  type: 'row';
  columns: RowColumn[];
}

/**
 * A top-level structure element — either a single block or a row
 * containing side-by-side columns.
 */
export type StructureElement = TemplateBlock | RowBlock;

// ─── Letterhead position ──────────────────────────────────────────────────────

export interface LetterheadPosition {
  /** Where the letterhead/logo was detected in the source document */
  region: 'header-left' | 'header-center' | 'header-right';
  /**
   * Which row block and column contains the letterhead position.
   * At generation time, if the user provides a logo image, it is placed here.
   * If not, the row renders cleanly without it.
   */
  rowIndex: number;
  columnIndex: number;
}

// ─── Document-level style ─────────────────────────────────────────────────────

export interface TemplateStyle {
  /** Brand/accent color as hex, e.g. "1B2A4A" */
  brandColor?: string;
  /** Body text size in points */
  bodyFontSize: number;
  /** Heading font size in points */
  headingFontSize?: number;
  /** Line spacing — "single", "1.5", "double" */
  lineSpacing: string;
  /** Page margins in mm */
  margins: { top: number; right: number; bottom: number; left: number };
  /** Primary alignment for body paragraphs */
  bodyAlignment: 'left' | 'justified' | 'center' | 'right';
}

// ─── Complete extracted template ──────────────────────────────────────────────

export interface ExtractedTemplate {
  language: 'am' | 'en' | 'am+en';
  documentType: string;
  /** Whether a letterhead/logo position was detected (image provided at generation time) */
  letterheadPosition: LetterheadPosition | null;
  style: TemplateStyle;
  /** Ordered list of structure elements — blocks and row-groups */
  structure: StructureElement[];
}
