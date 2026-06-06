import { Injectable, Logger } from '@nestjs/common';
import {
  Document,
  Packer,
  Paragraph,
  TextRun,
  ImageRun,
  HeadingLevel,
  AlignmentType,
  TableRow,
  TableCell,
  Table,
  WidthType,
  BorderStyle,
} from 'docx';

import type { DocumentDraftMetadata } from './graph/state';
import type {
  ExtractedTemplate,
  StructureElement,
  TemplateBlock,
  RowBlock,
  TemplateStyle,
  BlockFormatting,
  LetterheadPosition,
} from '../templates/types/template.types';

// ─── Shared constants ─────────────────────────────────────────────────────────

const FONT = 'Nyala';

const NONE_BORDER = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
const NO_BORDERS = {
  top: NONE_BORDER,
  bottom: NONE_BORDER,
  left: NONE_BORDER,
  right: NONE_BORDER,
  insideHorizontal: NONE_BORDER,
  insideVertical: NONE_BORDER,
};

/** Convert millimeters to twips (1 mm = ~56.7 twips). */
function mmToTwip(mm: number): number {
  return Math.round(mm * 56.7);
}

/** Map alignment string to docx AlignmentType. */
function toAlignment(a?: string): (typeof AlignmentType)[keyof typeof AlignmentType] | undefined {
  switch (a) {
    case 'left': return AlignmentType.LEFT;
    case 'center': return AlignmentType.CENTER;
    case 'right': return AlignmentType.RIGHT;
    case 'justified': return AlignmentType.JUSTIFIED;
    default: return undefined;
  }
}

/** Map line spacing string to docx spacing value (in twips). */
function lineSpacingValue(ls: string): number {
  switch (ls) {
    case '1.5': return 360;   // 1.5 lines
    case 'double': return 480; // double
    default: return 240;       // single
  }
}

// ─── Types ────────────────────────────────────────────────────────────────────

interface ExportOptions {
  title: string;
  content: string;
  metadata?: DocumentDraftMetadata;
}

export interface TemplateExportOptions {
  template: ExtractedTemplate;
  filledBlocks: StructureElement[];
  title: string;
  /** Optional logo image as a Buffer (PNG/JPG). Placed at the letterhead position. */
  logoImage?: Buffer;
}

/** Simple regex-based Markdown token. */
interface MdToken {
  type: 'heading' | 'paragraph' | 'list-item' | 'table' | 'hr' | 'blank';
  level?: number;
  ordered?: boolean;
  text?: string;
  rows?: string[][];
}

// ─── Service ──────────────────────────────────────────────────────────────────

@Injectable()
export class DocumentExportService {
  private readonly logger = new Logger(DocumentExportService.name);

  // ═══════════════════════════════════════════════════════════════════════════
  // Path 1: Markdown-based export (existing, for non-template drafts)
  // ═══════════════════════════════════════════════════════════════════════════

  async generateDocx(options: ExportOptions): Promise<Buffer> {
    const { title, content } = options;

    const tokens = this.tokenize(content);
    const children = this.tokensToDocxElements(tokens);

    const doc = new Document({
      styles: {
        default: {
          document: {
            run: { font: FONT, size: 24 },
          },
        },
      },
      sections: [
        {
          properties: {
            page: {
              margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 },
            },
          },
          children,
        },
      ],
    });

    const buffer = await Packer.toBuffer(doc);
    this.logger.debug(`DOCX generated (markdown): "${title}", ${buffer.length} bytes`);
    return buffer as Buffer;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Path 2: Template-based export (structured blocks with formatting)
  // ═══════════════════════════════════════════════════════════════════════════

  async generateFromTemplate(options: TemplateExportOptions): Promise<Buffer> {
    const { template, filledBlocks, title, logoImage } = options;
    const style = template.style;

    const children = this.structureToDocxElements(
      filledBlocks,
      style,
      template.letterheadPosition,
      logoImage,
    );

    const doc = new Document({
      title,
      styles: {
        default: {
          document: {
            run: {
              font: FONT,
              size: style.bodyFontSize * 2, // half-points
            },
          },
        },
      },
      sections: [
        {
          properties: {
            page: {
              margin: {
                top: mmToTwip(style.margins.top),
                right: mmToTwip(style.margins.right),
                bottom: mmToTwip(style.margins.bottom),
                left: mmToTwip(style.margins.left),
              },
            },
          },
          children,
        },
      ],
    });

    const buffer = await Packer.toBuffer(doc);
    this.logger.debug(`DOCX generated (template): "${title}", ${buffer.length} bytes`);
    return buffer as Buffer;
  }

  // ─── Template structure → docx elements ───────────────────────────────────

  private structureToDocxElements(
    elements: StructureElement[],
    style: TemplateStyle,
    letterheadPos: LetterheadPosition | null,
    logoImage?: Buffer,
  ): (Paragraph | Table)[] {
    const result: (Paragraph | Table)[] = [];

    for (let i = 0; i < elements.length; i++) {
      const el = elements[i];

      if (el.type === 'row') {
        const isLetterheadRow = letterheadPos?.rowIndex === i;
        result.push(this.rowToTable(el, style, isLetterheadRow ? letterheadPos : null, logoImage));
      } else {
        result.push(...this.templateBlockToElements(el, style));
      }
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return result as any[];
  }

  /**
   * Renders a RowBlock as a borderless table — side-by-side columns.
   * This is how the two-column header (org name left, reference/date right) works.
   */
  private rowToTable(
    row: RowBlock,
    style: TemplateStyle,
    letterheadPos: LetterheadPosition | null,
    logoImage?: Buffer,
  ): Table {
    const cells = row.columns.map((col, colIdx) => {
      const children: (Paragraph | Table)[] = [];

      // If this is the letterhead column and a logo was provided, place it first
      if (letterheadPos && letterheadPos.columnIndex === colIdx && logoImage) {
        children.push(new Paragraph({
          spacing: { after: 120 },
          children: [
            new ImageRun({
              data: logoImage,
              transformation: { width: 120, height: 120 },
              type: 'png',
            }),
          ],
        }));
      }

      // Render all blocks in this column
      for (const block of col.blocks) {
        // Skip [LETTERHEAD_IMAGE] placeholder text — the logo is already placed above
        if (block.content === '[LETTERHEAD_IMAGE]' && letterheadPos && letterheadPos.columnIndex === colIdx) {
          continue;
        }
        children.push(...this.templateBlockToElements(block, style));
      }

      // If column is empty (e.g. logo column with no logo and no other blocks), add empty paragraph
      if (children.length === 0) {
        children.push(new Paragraph({}));
      }

      return new TableCell({
        width: { size: col.widthPercent, type: WidthType.PERCENTAGE },
        borders: {
          top: NONE_BORDER,
          bottom: NONE_BORDER,
          left: NONE_BORDER,
          right: NONE_BORDER,
        },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        children: children as any[],
      });
    });

    return new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      borders: NO_BORDERS,
      rows: [new TableRow({ children: cells })],
    });
  }

  /**
   * Converts a single TemplateBlock to one or more docx elements.
   */
  private templateBlockToElements(block: TemplateBlock, style: TemplateStyle): (Paragraph | Table)[] {
    const fmt = block.formatting;
    const alignment = toAlignment(fmt.alignment ?? style.bodyAlignment);
    const fontSize = fmt.fontSize ? fmt.fontSize * 2 : undefined; // half-points
    const color = fmt.color ?? style.brandColor;
    const spacing = { line: lineSpacingValue(style.lineSpacing), after: 120 };

    switch (block.type) {
      case 'horizontalRule':
        return [new Paragraph({
          border: {
            bottom: {
              style: BorderStyle.SINGLE,
              size: 2,
              color: color ?? '000000',
            },
          },
          spacing: { before: 80, after: 80 },
        })];

      case 'spacer':
        return [new Paragraph({ spacing: { before: 200, after: 200 } })];

      case 'bulletList':
      case 'numberedList': {
        const items = block.items ?? [{ content: block.content, isVariable: false }];
        const isOrdered = block.type === 'numberedList';
        return items.map((item, idx) => new Paragraph({
          spacing: { after: 60, line: lineSpacingValue(style.lineSpacing) },
          indent: { left: (fmt.indentMm ? mmToTwip(fmt.indentMm) : 360) },
          alignment,
          children: [
            new TextRun({
              text: isOrdered ? `${idx + 1}. ` : '• ',
              font: FONT,
              size: fontSize,
            }),
            ...this.textRuns(item.content, fmt, color),
          ],
        }));
      }

      case 'table': {
        if (!block.rows || block.rows.length === 0) return [];
        return [new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: block.rows.map((row, rowIdx) =>
            new TableRow({
              children: row.map((cell) =>
                new TableCell({
                  children: [new Paragraph({
                    children: this.textRuns(cell.content, rowIdx === 0 ? { ...fmt, bold: true } : fmt, color),
                  })],
                }),
              ),
            }),
          ),
        })];
      }

      default: {
        // All other block types: orgName, reference, date, recipient, subject,
        // salutation, paragraph, closing, signature, cc
        const lines = block.content.split('\n').filter((l) => l.length > 0);
        if (lines.length === 0) lines.push('');

        return lines.map((line) => new Paragraph({
          alignment,
          spacing,
          indent: fmt.indentMm ? { left: mmToTwip(fmt.indentMm) } : undefined,
          children: this.textRuns(line, fmt, color),
        }));
      }
    }
  }

  /**
   * Creates TextRun(s) for a text string with the given formatting.
   */
  private textRuns(text: string, fmt: BlockFormatting, color?: string): TextRun[] {
    if (!text) return [new TextRun({ text: '', font: FONT })];

    return [new TextRun({
      text,
      font: FONT,
      bold: fmt.bold,
      underline: fmt.underline ? {} : undefined,
      italics: fmt.italic,
      size: fmt.fontSize ? fmt.fontSize * 2 : undefined,
      color: fmt.color ?? color,
    })];
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Markdown tokenizer + converter (existing Path 1 internals)
  // ═══════════════════════════════════════════════════════════════════════════

  private tokenize(markdown: string): MdToken[] {
    const lines = markdown.split('\n');
    const tokens: MdToken[] = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      if (line.trim() === '') {
        tokens.push({ type: 'blank' });
        i++;
        continue;
      }

      if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line.trim())) {
        tokens.push({ type: 'hr' });
        i++;
        continue;
      }

      const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
      if (headingMatch) {
        tokens.push({
          type: 'heading',
          level: headingMatch[1].length,
          text: headingMatch[2].trim(),
        });
        i++;
        continue;
      }

      if (line.trim().startsWith('|') && line.trim().endsWith('|')) {
        const tableLines: string[] = [];
        while (i < lines.length && lines[i].trim().startsWith('|') && lines[i].trim().endsWith('|')) {
          tableLines.push(lines[i]);
          i++;
        }
        const dataRows = tableLines
          .filter((l) => !/^\|[\s\-:|]+\|$/.test(l.trim()))
          .map((l) =>
            l.split('|').slice(1, -1).map((cell) => cell.trim()),
          );
        if (dataRows.length > 0) {
          tokens.push({ type: 'table', rows: dataRows });
        }
        continue;
      }

      const ulMatch = line.match(/^(\s*)[-*+]\s+(.+)$/);
      const olMatch = line.match(/^(\s*)\d+[.)]\s+(.+)$/);
      if (ulMatch) {
        tokens.push({ type: 'list-item', text: ulMatch[2], ordered: false, level: Math.floor(ulMatch[1].length / 2) });
        i++;
        continue;
      }
      if (olMatch) {
        tokens.push({ type: 'list-item', text: olMatch[2], ordered: true, level: Math.floor(olMatch[1].length / 2) });
        i++;
        continue;
      }

      let paragraphText = line;
      i++;
      while (
        i < lines.length &&
        lines[i].trim() !== '' &&
        !lines[i].match(/^#{1,6}\s/) &&
        !lines[i].match(/^(\s*)[-*+]\s+/) &&
        !lines[i].match(/^(\s*)\d+[.)]\s+/) &&
        !(lines[i].trim().startsWith('|') && lines[i].trim().endsWith('|')) &&
        !/^(-{3,}|\*{3,}|_{3,})\s*$/.test(lines[i].trim())
      ) {
        paragraphText += ' ' + lines[i].trim();
        i++;
      }
      tokens.push({ type: 'paragraph', text: paragraphText });
    }

    return tokens;
  }

  private tokensToDocxElements(tokens: MdToken[]): Paragraph[] {
    const elements: (Paragraph | Table)[] = [];

    for (const token of tokens) {
      switch (token.type) {
        case 'heading':
          elements.push(this.createHeading(token.text ?? '', token.level ?? 1));
          break;
        case 'paragraph':
          elements.push(this.createParagraph(token.text ?? ''));
          break;
        case 'list-item':
          elements.push(this.createListItem(token.text ?? '', token.ordered ?? false, token.level ?? 0));
          break;
        case 'table':
          if (token.rows) elements.push(this.createTable(token.rows));
          break;
        case 'hr':
          elements.push(new Paragraph({
            border: { bottom: { style: BorderStyle.SINGLE, size: 1, color: '999999' } },
            spacing: { before: 200, after: 200 },
          }));
          break;
        case 'blank':
          break;
      }
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return elements as any[];
  }

  private createHeading(text: string, level: number): Paragraph {
    const headingMap: Record<number, (typeof HeadingLevel)[keyof typeof HeadingLevel]> = {
      1: HeadingLevel.HEADING_1, 2: HeadingLevel.HEADING_2, 3: HeadingLevel.HEADING_3,
      4: HeadingLevel.HEADING_4, 5: HeadingLevel.HEADING_5, 6: HeadingLevel.HEADING_6,
    };
    return new Paragraph({
      heading: headingMap[level] ?? HeadingLevel.HEADING_1,
      spacing: { before: 240, after: 120 },
      children: this.parseInlineFormatting(text, true),
    });
  }

  private createParagraph(text: string): Paragraph {
    return new Paragraph({
      spacing: { after: 120 },
      children: this.parseInlineFormatting(text),
    });
  }

  private createListItem(text: string, ordered: boolean, level: number): Paragraph {
    const bullet = ordered ? '• ' : '• ';
    const indent = level * 360;
    return new Paragraph({
      spacing: { after: 60 },
      indent: { left: 360 + indent },
      children: [
        new TextRun({ text: bullet, font: FONT }),
        ...this.parseInlineFormatting(text),
      ],
    });
  }

  private createTable(rows: string[][]): Table {
    return new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: rows.map((cells, rowIndex) =>
        new TableRow({
          children: cells.map((cellText) =>
            new TableCell({
              children: [new Paragraph({
                children: this.parseInlineFormatting(cellText, rowIndex === 0),
              })],
            }),
          ),
        }),
      ),
    });
  }

  private parseInlineFormatting(text: string, bold = false): TextRun[] {
    const runs: TextRun[] = [];
    const regex = /(\*\*(.+?)\*\*|\*(.+?)\*|`(.+?)`|([^*`]+))/g;
    let match: RegExpExecArray | null;

    while ((match = regex.exec(text)) !== null) {
      if (match[2]) {
        runs.push(new TextRun({ text: match[2], bold: true, font: FONT }));
      } else if (match[3]) {
        runs.push(new TextRun({ text: match[3], italics: true, font: FONT }));
      } else if (match[4]) {
        runs.push(new TextRun({ text: match[4], font: 'Courier New', size: 22 }));
      } else if (match[5]) {
        runs.push(new TextRun({ text: match[5], bold, font: FONT }));
      }
    }

    if (runs.length === 0) {
      runs.push(new TextRun({ text, bold, font: FONT }));
    }

    return runs;
  }
}
