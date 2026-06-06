import { Injectable, Logger } from '@nestjs/common';
import {
  Document,
  Packer,
  Paragraph,
  TextRun,
  ImageRun,
  AlignmentType,
  TableRow,
  TableCell,
  Table,
  WidthType,
  BorderStyle,
  LevelFormat,
  VerticalAlign,
} from 'docx';

import type {
  ExtractedTemplate,
  StructureElement,
  TemplateBlock,
  RowBlock,
  TemplateStyle,
  BlockFormatting,
  LetterheadPosition,
} from '../templates/types/template.types';

// ─── Constants ────────────────────────────────────────────────────────────────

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

/** Default style used when no template is provided (LLM free-form drafts). */
const DEFAULT_STYLE: TemplateStyle = {
  bodyFontSize: 12,
  lineSpacing: '1.5',
  margins: { top: 25, right: 25, bottom: 25, left: 25 },
  bodyAlignment: 'left',
};

/** Block types that should NEVER get justified alignment — short-line blocks. */
const NEVER_JUSTIFY = new Set([
  'orgName', 'reference', 'date', 'recipient', 'subject',
  'salutation', 'closing', 'signature', 'cc', 'horizontalRule', 'spacer',
]);

function mmToTwip(mm: number): number {
  return Math.round(mm * 56.69);
}

function toAlignment(a?: string): (typeof AlignmentType)[keyof typeof AlignmentType] {
  switch (a) {
    case 'left': return AlignmentType.LEFT;
    case 'center': return AlignmentType.CENTER;
    case 'right': return AlignmentType.RIGHT;
    case 'justified': return AlignmentType.JUSTIFIED;
    default: return AlignmentType.LEFT;
  }
}

function lineSpacingTwips(ls: string): number {
  switch (ls) {
    case '1.5': return 360;
    case 'double': return 480;
    default: return 240;
  }
}

// ─── Export options ───────────────────────────────────────────────────────────

export interface RenderOptions {
  title: string;
  structure: StructureElement[];
  style?: TemplateStyle;
  letterheadPosition?: LetterheadPosition | null;
  logoImage?: Buffer;
}

// ─── Service ──────────────────────────────────────────────────────────────────

@Injectable()
export class DocumentExportService {
  private readonly logger = new Logger(DocumentExportService.name);

  /**
   * Single rendering path: takes structured IR (StructureElement[]) + style
   * and produces a DOCX buffer. Used for both template-based and free-form drafts.
   */
  async render(options: RenderOptions): Promise<Buffer> {
    const { title, structure, logoImage } = options;
    const style = options.style ?? DEFAULT_STYLE;
    const letterheadPos = options.letterheadPosition ?? null;
    const accent = (style.brandColor ?? '000000').replace('#', '');
    const lineSp = lineSpacingTwips(style.lineSpacing);

    const children: (Paragraph | Table)[] = [];

    for (let i = 0; i < structure.length; i++) {
      const el = structure[i];

      if (el.type === 'row') {
        children.push(this.renderRow(el, style, letterheadPos?.rowIndex === i ? letterheadPos : null, logoImage));
        // Auto-insert horizontal rule after a row block (header separator)
        children.push(new Paragraph({
          spacing: { before: 60, after: 200 },
          border: { bottom: { style: BorderStyle.SINGLE, size: 10, color: accent, space: 1 } },
          children: [new TextRun('')],
        }));
      } else if (el.type === 'horizontalRule') {
        children.push(new Paragraph({
          spacing: { before: 60, after: 200 },
          border: { bottom: { style: BorderStyle.SINGLE, size: 10, color: accent, space: 1 } },
          children: [new TextRun('')],
        }));
      } else if (el.type === 'bulletList' || el.type === 'numberedList') {
        children.push(...this.renderList(el, style, lineSp));
      } else if (el.type === 'spacer') {
        children.push(new Paragraph({ spacing: { before: 200, after: 200 } }));
      } else if (el.type === 'table') {
        if (el.rows && el.rows.length > 0) {
          children.push(this.renderTable(el, style));
        }
      } else {
        children.push(this.renderBlock(el, style, lineSp));
      }
    }

    const doc = new Document({
      title,
      numbering: {
        config: [{
          reference: 'bullets',
          levels: [{
            level: 0,
            format: LevelFormat.BULLET,
            text: '\u2022',
            alignment: AlignmentType.LEFT,
            style: { run: { font: FONT } },
          }],
        }],
      },
      styles: {
        default: {
          document: {
            run: { font: FONT, size: style.bodyFontSize * 2 },
          },
        },
      },
      sections: [{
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
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        children: children as any[],
      }],
    });

    const buffer = await Packer.toBuffer(doc);
    this.logger.debug(`DOCX rendered: "${title}", ${buffer.length} bytes, ${structure.length} elements`);
    return buffer as Buffer;
  }

  // ─── Block renderers ────────────────────────────────────────────────────────

  private renderBlock(block: TemplateBlock, style: TemplateStyle, lineSp: number): Paragraph {
    const fmt = block.formatting || {};

    // Alignment: use block-level if set, otherwise body default — but never
    // justify single-line block types (recipient, subject, date, etc.)
    let alignment: (typeof AlignmentType)[keyof typeof AlignmentType];
    if (fmt.alignment) {
      alignment = toAlignment(fmt.alignment);
    } else if (NEVER_JUSTIFY.has(block.type)) {
      alignment = AlignmentType.LEFT;
    } else {
      alignment = toAlignment(style.bodyAlignment);
    }

    return new Paragraph({
      alignment,
      spacing: { line: lineSp, after: 160 },
      indent: fmt.indentMm ? { left: mmToTwip(fmt.indentMm) } : undefined,
      children: this.makeRuns(block.content, fmt, style),
    });
  }

  private renderList(block: TemplateBlock, style: TemplateStyle, lineSp: number): Paragraph[] {
    const fmt = block.formatting || {};
    const items = block.items ?? [{ content: block.content, isVariable: false }];
    const isOrdered = block.type === 'numberedList';

    return items.map((item, idx) => new Paragraph({
      numbering: isOrdered ? undefined : { reference: 'bullets', level: 0 },
      spacing: { line: lineSp, after: 60 },
      indent: {
        left: mmToTwip((fmt.indentMm || 10) + 6),
        hanging: isOrdered ? undefined : 200,
      },
      children: isOrdered
        ? [
            new TextRun({ text: `${idx + 1}. `, font: FONT, size: style.bodyFontSize * 2 }),
            ...this.makeRuns(typeof item === 'string' ? item : item.content, {}, style),
          ]
        : this.makeRuns(typeof item === 'string' ? item : item.content, {}, style),
    }));
  }

  private renderTable(block: TemplateBlock, style: TemplateStyle): Table {
    return new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: (block.rows ?? []).map((row, rowIdx) =>
        new TableRow({
          children: row.map((cell) =>
            new TableCell({
              children: [new Paragraph({
                children: this.makeRuns(
                  cell.content,
                  rowIdx === 0 ? { bold: true } : {},
                  style,
                ),
              })],
            }),
          ),
        }),
      ),
    });
  }

  private renderRow(
    row: RowBlock,
    style: TemplateStyle,
    letterheadPos: LetterheadPosition | null,
    logoImage?: Buffer,
  ): Table {
    const lineSp = lineSpacingTwips(style.lineSpacing);

    const cells = row.columns.map((col, colIdx) => {
      const colChildren: Paragraph[] = [];

      // Place logo if this is the letterhead column
      if (letterheadPos && letterheadPos.columnIndex === colIdx && logoImage) {
        colChildren.push(new Paragraph({
          spacing: { after: 120 },
          children: [new ImageRun({
            data: logoImage,
            transformation: { width: 120, height: 120 },
            type: 'png',
          })],
        }));
      }

      // Render blocks, skip spacers (logo placeholder)
      for (const block of col.blocks) {
        if (block.type === 'spacer') continue;
        const fmt = block.formatting || {};
        colChildren.push(new Paragraph({
          alignment: fmt.alignment ? toAlignment(fmt.alignment) : AlignmentType.LEFT,
          spacing: { after: 40 },
          children: this.makeRuns(block.content, fmt, style),
        }));
      }

      if (colChildren.length === 0) {
        colChildren.push(new Paragraph({}));
      }

      return new TableCell({
        width: { size: col.widthPercent, type: WidthType.PERCENTAGE },
        borders: { top: NONE_BORDER, bottom: NONE_BORDER, left: NONE_BORDER, right: NONE_BORDER },
        verticalAlign: VerticalAlign.TOP,
        children: colChildren,
      });
    });

    return new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      columnWidths: row.columns.map((c) => c.widthPercent * 100),
      borders: NO_BORDERS,
      rows: [new TableRow({ children: cells })],
    });
  }

  // ─── Text runs ──────────────────────────────────────────────────────────────

  /**
   * Turn block text (may contain \n) into TextRuns with formatting.
   */
  private makeRuns(text: string, fmt: BlockFormatting, style: TemplateStyle): TextRun[] {
    if (!text) return [new TextRun({ text: '', font: FONT })];

    const parts = String(text).split('\n');
    return parts.map((line, i) => new TextRun({
      text: line,
      break: i > 0 ? 1 : 0,
      font: FONT,
      bold: !!fmt.bold,
      underline: fmt.underline ? {} : undefined,
      italics: !!fmt.italic,
      color: fmt.color ? fmt.color.replace('#', '') : undefined,
      size: (fmt.fontSize ?? style.bodyFontSize) * 2,
    }));
  }
}
