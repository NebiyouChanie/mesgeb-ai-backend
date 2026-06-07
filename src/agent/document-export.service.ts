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
import type { OrganizationProfile } from '../organizations/org-profile.types';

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
  /** Organization profile — if present, the renderer builds the branded header and drops LLM header blocks. */
  profile?: OrganizationProfile;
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
    const { title, structure, logoImage, profile } = options;
    const style = options.style ?? DEFAULT_STYLE;
    const letterheadPos = options.letterheadPosition ?? null;
    const accent = (profile?.brandColor ?? style.brandColor ?? '000000').replace('#', '');
    const lineSp = lineSpacingTwips(style.lineSpacing);

    const children: (Paragraph | Table)[] = [];

    // If organization profile exists, build the branded header and prepend it.
    if (profile && this.hasProfileContent(profile)) {
      children.push(...this.buildProfileHeader(profile, accent));
    }

    // When a profile is active, unconditionally drop header-type blocks from the
    // LLM's output — the profile is the single source of truth for the header.
    const HEADER_BLOCK_TYPES = new Set(['orgName', 'reference', 'date']);
    const dropHeaderBlocks = profile && this.hasProfileContent(profile);

    // Filter structure: remove LLM row blocks that look like headers (first row)
    // and standalone header-type blocks when profile is active.
    let filteredStructure = [...structure];
    if (dropHeaderBlocks) {
      // Drop the first row block (LLM's attempt at a header) if present
      if (filteredStructure.length > 0 && filteredStructure[0].type === 'row') {
        filteredStructure = filteredStructure.slice(1);
        // Also drop a horizontalRule immediately after the removed row
        if (filteredStructure.length > 0 && filteredStructure[0].type === 'horizontalRule') {
          filteredStructure = filteredStructure.slice(1);
        }
      }
      // Drop standalone orgName blocks
      filteredStructure = filteredStructure.filter(
        (el) => el.type !== 'orgName',
      );
    }

    for (let i = 0; i < filteredStructure.length; i++) {
      const el = filteredStructure[i];

      if (el.type === 'row') {
        children.push(this.renderRow(el, style, letterheadPos?.rowIndex === i ? letterheadPos : null, profile?.logoImage, profile?.logoMaxWidth));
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
    logoMaxWidth?: number | null,
  ): Table {
    const lineSp = lineSpacingTwips(style.lineSpacing);

    const cells = row.columns.map((col, colIdx) => {
      const colChildren: Paragraph[] = [];

      // Place logo if this is the letterhead column
      if (letterheadPos && letterheadPos.columnIndex === colIdx && logoImage) {
        const w = logoMaxWidth ?? 120;
        colChildren.push(new Paragraph({
          spacing: { after: 120 },
          children: [new ImageRun({
            data: logoImage,
            transformation: { width: w, height: w },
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

  // ─── Organization profile header builder ──────────────────────────────────

  private hasProfileContent(profile: OrganizationProfile): boolean {
    return !!(profile.nameAmharic || profile.nameEnglish || profile.logoImage);
  }

  /** Default max logo dimensions in pixels. */
  private static readonly LOGO_DEFAULT_W = 140;
  private static readonly LOGO_DEFAULT_H = 100;

  private logoImageRun(profile: OrganizationProfile): ImageRun | null {
    if (!profile.logoImage) return null;
    // Use custom width if set, otherwise default; height scales proportionally
    const w = profile.logoMaxWidth ?? DocumentExportService.LOGO_DEFAULT_W;
    const ratio = DocumentExportService.LOGO_DEFAULT_H / DocumentExportService.LOGO_DEFAULT_W;
    const h = Math.round(w * ratio);
    return new ImageRun({
      data: profile.logoImage,
      transformation: { width: w, height: h },
      type: 'png',
    });
  }

  private buildContactLines(profile: OrganizationProfile): string[] {
    const lines: string[] = [];
    if (profile.phone) lines.push(`Tel: ${profile.phone}`);
    if (profile.fax) lines.push(`Fax: ${profile.fax}`);
    if (profile.poBox) lines.push(`P.O.Box: ${profile.poBox}`);
    if (profile.email) lines.push(`Email: ${profile.email}`);
    if (profile.website) lines.push(`Web: ${profile.website}`);
    if (profile.address) lines.push(profile.address);
    if (profile.swiftCode) lines.push(`SWIFT: ${profile.swiftCode}`);
    for (const ef of profile.extraFields ?? []) {
      lines.push(`${ef.label}: ${ef.value}`);
    }
    return lines;
  }

  private contactParagraphs(profile: OrganizationProfile, alignment: (typeof AlignmentType)[keyof typeof AlignmentType], fontSize: number): Paragraph[] {
    return this.buildContactLines(profile).map((line) =>
      new Paragraph({
        alignment,
        spacing: { after: 20 },
        children: [new TextRun({ text: line, font: FONT, size: fontSize })],
      }),
    );
  }

  private orgNameParagraphs(profile: OrganizationProfile, accent: string, alignment: (typeof AlignmentType)[keyof typeof AlignmentType]): Paragraph[] {
    const paras: Paragraph[] = [];
    if (profile.nameAmharic) {
      paras.push(new Paragraph({
        alignment,
        spacing: { after: 20 },
        children: [new TextRun({ text: profile.nameAmharic, font: FONT, bold: true, size: 28, color: accent })],
      }));
    }
    if (profile.nameEnglish) {
      paras.push(new Paragraph({
        alignment,
        spacing: { after: 20 },
        children: [new TextRun({ text: profile.nameEnglish, font: FONT, bold: true, size: 22, color: accent })],
      }));
    }
    return paras;
  }

  /**
   * Builds the branded header as docx elements (Table + rule).
   * Returns an array of elements to prepend to the document.
   */
  private buildProfileHeader(profile: OrganizationProfile, accent: string): (Paragraph | Table)[] {
    const result: (Paragraph | Table)[] = [];
    const logo = this.logoImageRun(profile);
    const showName = profile.showOrgName !== false;   // default true
    const showCont = profile.showContacts !== false;  // default true

    switch (profile.headerLayout) {
      case 'logo-center-contacts-sides': {
        // 3-column: contacts left | logo + name center | contacts right
        const contactLines = showCont ? this.buildContactLines(profile) : [];
        const half = Math.ceil(contactLines.length / 2);
        const leftLines = contactLines.slice(0, half);
        const rightLines = contactLines.slice(half);

        const leftCell = new TableCell({
          width: { size: 30, type: WidthType.PERCENTAGE },
          borders: { top: NONE_BORDER, bottom: NONE_BORDER, left: NONE_BORDER, right: NONE_BORDER },
          verticalAlign: VerticalAlign.TOP,
          children: leftLines.map((line) =>
            new Paragraph({ alignment: AlignmentType.LEFT, spacing: { after: 20 }, children: [new TextRun({ text: line, font: FONT, size: 18 })] }),
          ).concat(leftLines.length === 0 ? [new Paragraph({})] : []),
        });

        const centerChildren: Paragraph[] = [];
        if (logo) {
          centerChildren.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 40 }, children: [logo] }));
        }
        if (showName) {
          centerChildren.push(...this.orgNameParagraphs(profile, accent, AlignmentType.CENTER));
        }

        const centerCell = new TableCell({
          width: { size: 40, type: WidthType.PERCENTAGE },
          borders: { top: NONE_BORDER, bottom: NONE_BORDER, left: NONE_BORDER, right: NONE_BORDER },
          verticalAlign: VerticalAlign.TOP,
          children: centerChildren.length > 0 ? centerChildren : [new Paragraph({})],
        });

        const rightCell = new TableCell({
          width: { size: 30, type: WidthType.PERCENTAGE },
          borders: { top: NONE_BORDER, bottom: NONE_BORDER, left: NONE_BORDER, right: NONE_BORDER },
          verticalAlign: VerticalAlign.TOP,
          children: rightLines.map((line) =>
            new Paragraph({ alignment: AlignmentType.RIGHT, spacing: { after: 20 }, children: [new TextRun({ text: line, font: FONT, size: 18 })] }),
          ).concat(rightLines.length === 0 ? [new Paragraph({})] : []),
        });

        result.push(new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          borders: NO_BORDERS,
          rows: [new TableRow({ children: [leftCell, centerCell, rightCell] })],
        }));
        break;
      }

      case 'logo-left-contacts-right': {
        // 2-column: logo left | name + contacts right
        const leftChildren: Paragraph[] = [];
        if (logo) {
          leftChildren.push(new Paragraph({ alignment: AlignmentType.LEFT, children: [logo] }));
        }
        if (leftChildren.length === 0) leftChildren.push(new Paragraph({}));

        const rightChildren: Paragraph[] = [];
        if (showName) {
          rightChildren.push(...this.orgNameParagraphs(profile, accent, AlignmentType.LEFT));
        }
        if (showCont) {
          rightChildren.push(...this.contactParagraphs(profile, AlignmentType.LEFT, 18));
        }
        if (rightChildren.length === 0) rightChildren.push(new Paragraph({}));

        const hasLogo = !!logo;
        result.push(new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          borders: NO_BORDERS,
          rows: [new TableRow({
            children: [
              ...(hasLogo ? [new TableCell({
                width: { size: 25, type: WidthType.PERCENTAGE },
                borders: { top: NONE_BORDER, bottom: NONE_BORDER, left: NONE_BORDER, right: NONE_BORDER },
                verticalAlign: VerticalAlign.CENTER,
                children: leftChildren,
              })] : []),
              new TableCell({
                width: { size: hasLogo ? 75 : 100, type: WidthType.PERCENTAGE },
                borders: { top: NONE_BORDER, bottom: NONE_BORDER, left: NONE_BORDER, right: NONE_BORDER },
                verticalAlign: VerticalAlign.TOP,
                children: rightChildren,
              }),
            ],
          })],
        }));
        break;
      }

      case 'logo-left-only': {
        // 2-column minimal: logo left | name right (or logo only if name hidden)
        const leftChildren: Paragraph[] = [];
        if (logo) {
          leftChildren.push(new Paragraph({ alignment: AlignmentType.LEFT, children: [logo] }));
        }
        if (leftChildren.length === 0) leftChildren.push(new Paragraph({}));

        const rightChildren = showName
          ? this.orgNameParagraphs(profile, accent, AlignmentType.LEFT)
          : [];
        if (rightChildren.length === 0) rightChildren.push(new Paragraph({}));

        const hasLogo = !!logo;
        const showRightCol = showName;
        result.push(new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          borders: NO_BORDERS,
          rows: [new TableRow({
            children: [
              ...(hasLogo ? [new TableCell({
                width: { size: showRightCol ? 20 : 100, type: WidthType.PERCENTAGE },
                borders: { top: NONE_BORDER, bottom: NONE_BORDER, left: NONE_BORDER, right: NONE_BORDER },
                verticalAlign: VerticalAlign.CENTER,
                children: leftChildren,
              })] : []),
              ...(showRightCol ? [new TableCell({
                width: { size: hasLogo ? 80 : 100, type: WidthType.PERCENTAGE },
                borders: { top: NONE_BORDER, bottom: NONE_BORDER, left: NONE_BORDER, right: NONE_BORDER },
                verticalAlign: VerticalAlign.CENTER,
                children: rightChildren,
              })] : []),
            ],
          })],
        }));
        break;
      }
    }

    // Brand color rule under the header
    result.push(new Paragraph({
      spacing: { before: 60, after: 200 },
      border: { bottom: { style: BorderStyle.SINGLE, size: 10, color: accent, space: 1 } },
      children: [new TextRun('')],
    }));

    return result;
  }
}
