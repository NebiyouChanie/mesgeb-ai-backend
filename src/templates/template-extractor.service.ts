import { Injectable, Logger } from '@nestjs/common';
import { HumanMessage } from '@langchain/core/messages';
import * as fs from 'fs';
import * as path from 'path';
import { fromPath } from 'pdf2pic';

import { LangchainService } from '../shared/llm/langchain.service';
import { AppConfigService } from '../config/config.service';
import type {
  ExtractedTemplate,
  StructureElement,
  TemplateBlock,
  RowBlock,
  TemplateStyle,
  LetterheadPosition,
  BlockFormatting,
} from './types/template.types';

// ─── Prompt ───────────────────────────────────────────────────────────────────

const TEMPLATE_EXTRACTION_PROMPT = `You are a document structure analyzer. Examine this document image and produce a JSON description of its visual layout, formatting, and content blocks.

Your goal is to capture the STRUCTURE and FORMATTING needed to recreate this document, not just transcribe its text.

## Analysis rules

1. Scan the page TOP TO BOTTOM. Identify every distinct visual region.

2. For regions that sit SIDE BY SIDE horizontally (e.g. a logo on the left with reference info on the right, or a two-column header), group them into a ROW with columns. Each column has a widthPercent (estimates summing to 100) and contains one or more stacked blocks.

3. For regions that span the full width, emit them as standalone blocks.

4. For each block, identify its TYPE from this list:
   orgName, reference, date, recipient, subject, salutation, paragraph,
   bulletList, numberedList, closing, signature, cc, horizontalRule, table, spacer

5. For each block, capture FORMATTING:
   - bold: true/false
   - underline: true/false
   - italic: true/false
   - alignment: "left" | "center" | "right" | "justified"
   - indentMm: approximate indent from the left margin in millimeters (0 if none)
   - fontSize: approximate font size in points (estimate relative to body text)
   - color: text color as hex if not black (e.g. "1B2A4A" for navy), omit if standard black

6. For Amharic text, transcribe the Fidel characters exactly as they appear.

7. CRITICAL — Visual elements (logos, emblems, seals, stamps, signatures):
   - NEVER emit bracket strings like [LOGO:], [STAMP:], [SIGNATURE:], [SEAL:], or any [BRACKET] notation.
   - Logos, emblems, coats of arms: emit a block with type "spacer" and content "" (empty string).
     These are optional image placeholders — an image may be provided at generation time.
     Report the position in the top-level "letterheadPosition" field.
   - Signatures: emit a block with type "signature" and content set to the signer's name/title
     if readable, or "" if not. Never describe the visual appearance of a signature.
   - Stamps/seals: emit a block with type "spacer" and content "". These are physical artifacts
     that cannot be reproduced digitally — skip them silently.

8. For bullet/numbered lists, put items in the "items" array, not in "content".

9. For horizontal lines/dividers, emit type "horizontalRule" with empty content.

## Document-level style

Estimate these global properties:
- brandColor: the dominant non-black color (as hex), or null if none
- bodyFontSize: estimated body text size in points (e.g. 12)
- headingFontSize: estimated heading/title size in points (e.g. 16)
- lineSpacing: "single", "1.5", or "double"
- margins: estimated page margins in mm { top, right, bottom, left }
- bodyAlignment: the predominant body text alignment

## Output format

Return ONLY valid JSON (no markdown fences, no commentary) matching this structure:

{
  "language": "am" | "en" | "am+en",
  "documentType": "letter" | "memo" | "contract" | "report" | etc.,
  "letterheadPosition": {
    "region": "header-left" | "header-center" | "header-right",
    "rowIndex": 0,
    "columnIndex": 0
  } | null,
  "style": {
    "brandColor": "hex" | null,
    "bodyFontSize": number,
    "headingFontSize": number | null,
    "lineSpacing": "single" | "1.5" | "double",
    "margins": { "top": number, "right": number, "bottom": number, "left": number },
    "bodyAlignment": "left" | "justified" | "center" | "right"
  },
  "structure": [
    {
      "type": "row",
      "columns": [
        {
          "widthPercent": 60,
          "blocks": [
            { "type": "spacer", "content": "", "formatting": {} },
            { "type": "orgName", "content": "Organization Name", "formatting": { "bold": true, "fontSize": 16 } }
          ]
        },
        {
          "widthPercent": 40,
          "blocks": [
            { "type": "reference", "content": "Ref: 001/2016", "formatting": {} },
            { "type": "date", "content": "January 1, 2024", "formatting": {} }
          ]
        }
      ]
    },
    { "type": "horizontalRule", "content": "", "formatting": { "color": "1B2A4A" } },
    { "type": "recipient", "content": "To: ...", "formatting": {} },
    { "type": "subject", "content": "Re: ...", "formatting": { "bold": true, "underline": true } },
    { "type": "paragraph", "content": "Body text...", "formatting": { "alignment": "justified" } },
    { "type": "closing", "content": "Respectfully,", "formatting": {} },
    { "type": "signature", "content": "Name and Title", "formatting": { "alignment": "center" } }
  ]
}`;

// ─── Service ──────────────────────────────────────────────────────────────────

@Injectable()
export class TemplateExtractorService {
  private readonly logger = new Logger(TemplateExtractorService.name);

  constructor(
    private readonly langchainService: LangchainService,
    private readonly config: AppConfigService,
  ) {}

  /**
   * Extract template structure from a document file.
   * Converts the first page to an image and sends it to the VLM
   * with a structure-extraction prompt.
   */
  async extract(filePath: string, mimeType: string): Promise<ExtractedTemplate> {
    const imageDataUrl = await this.getFirstPageImage(filePath, mimeType);

    this.logger.log(`Template extraction: sending page image to VLM`);

    const model = this.langchainService.getVisionModel();
    const response = await model.invoke([
      new HumanMessage({
        content: [
          { type: 'text', text: TEMPLATE_EXTRACTION_PROMPT },
          { type: 'image_url', image_url: { url: imageDataUrl } },
        ],
      }),
    ]);

    const raw = response.content.toString();
    console.log('═══ TEMPLATE EXTRACTOR: RAW VLM RESPONSE ═══');
    console.log(raw);
    console.log('═══ END RAW VLM RESPONSE ═══');

    const template = this.parseResponse(raw);

    console.log('═══ TEMPLATE EXTRACTOR: PARSED TEMPLATE ═══');
    console.log(JSON.stringify(template, null, 2));
    console.log('═══ END PARSED TEMPLATE ═══');

    return template;
  }

  // ─── Private helpers ────────────────────────────────────────────────────────

  private async getFirstPageImage(filePath: string, mimeType: string): Promise<string> {
    if (mimeType.startsWith('image/')) {
      const raw = fs.readFileSync(filePath);
      return `data:image/png;base64,${raw.toString('base64')}`;
    }

    // PDF → first page image via pdf2pic
    const tempDir = fs.mkdtempSync(path.join('/tmp', 'template-extract-'));
    try {
      const converter = fromPath(filePath, {
        density: 300,     // higher DPI than VLM extractor (200) for better structure analysis
        format: 'png',
        width: 2048,
        height: 2048,
        saveFilename: 'page',
        savePath: tempDir,
      });

      const output = await converter(1, { responseType: 'base64' });
      const base64 = output.base64 ?? '';
      return `data:image/png;base64,${base64}`;
    } finally {
      // Clean up temp dir
      try {
        const files = fs.readdirSync(tempDir);
        for (const f of files) fs.unlinkSync(path.join(tempDir, f));
        fs.rmdirSync(tempDir);
      } catch { /* best-effort cleanup */ }
    }
  }

  private parseResponse(raw: string): ExtractedTemplate {
    // Extract JSON from response (may have markdown fences)
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      throw new Error('Template extraction: VLM response did not contain valid JSON');
    }

    const parsed = JSON.parse(jsonMatch[0]);

    // Validate and normalize the structure
    const template: ExtractedTemplate = {
      language: this.normalizeLanguage(parsed.language),
      documentType: typeof parsed.documentType === 'string' ? parsed.documentType : 'letter',
      letterheadPosition: this.normalizeLetterheadPosition(parsed.letterheadPosition),
      style: this.normalizeStyle(parsed.style),
      structure: this.normalizeStructure(parsed.structure),
    };

    this.logger.log(
      `Template extracted: type=${template.documentType} lang=${template.language} ` +
      `blocks=${template.structure.length} letterhead=${!!template.letterheadPosition}`,
    );

    return template;
  }

  private normalizeLanguage(lang: unknown): 'am' | 'en' | 'am+en' {
    if (lang === 'am' || lang === 'en' || lang === 'am+en') return lang;
    return 'am+en';
  }

  private normalizeLetterheadPosition(pos: unknown): LetterheadPosition | null {
    if (!pos || typeof pos !== 'object') return null;
    const p = pos as Record<string, unknown>;
    const validRegions = new Set(['header-left', 'header-center', 'header-right']);
    if (!validRegions.has(p.region as string)) return null;
    return {
      region: p.region as LetterheadPosition['region'],
      rowIndex: typeof p.rowIndex === 'number' ? p.rowIndex : 0,
      columnIndex: typeof p.columnIndex === 'number' ? p.columnIndex : 0,
    };
  }

  private normalizeStyle(style: unknown): TemplateStyle {
    const s = (style && typeof style === 'object' ? style : {}) as Record<string, unknown>;
    return {
      brandColor: typeof s.brandColor === 'string' ? s.brandColor : undefined,
      bodyFontSize: typeof s.bodyFontSize === 'number' ? s.bodyFontSize : 12,
      headingFontSize: typeof s.headingFontSize === 'number' ? s.headingFontSize : undefined,
      lineSpacing: typeof s.lineSpacing === 'string' ? s.lineSpacing : 'single',
      margins: this.normalizeMargins(s.margins),
      bodyAlignment: this.normalizeAlignment(s.bodyAlignment) ?? 'left',
    };
  }

  private normalizeMargins(m: unknown): TemplateStyle['margins'] {
    if (!m || typeof m !== 'object') return { top: 25, right: 25, bottom: 25, left: 25 };
    const obj = m as Record<string, unknown>;
    return {
      top: typeof obj.top === 'number' ? obj.top : 25,
      right: typeof obj.right === 'number' ? obj.right : 25,
      bottom: typeof obj.bottom === 'number' ? obj.bottom : 25,
      left: typeof obj.left === 'number' ? obj.left : 25,
    };
  }

  private normalizeAlignment(a: unknown): 'left' | 'center' | 'right' | 'justified' | undefined {
    const valid = new Set(['left', 'center', 'right', 'justified']);
    return typeof a === 'string' && valid.has(a) ? a as 'left' | 'center' | 'right' | 'justified' : undefined;
  }

  private normalizeStructure(structure: unknown): StructureElement[] {
    if (!Array.isArray(structure)) return [];

    return structure.map((el: Record<string, unknown>) => {
      if (el.type === 'row' && Array.isArray(el.columns)) {
        return this.normalizeRowBlock(el);
      }
      return this.normalizeSingleBlock(el);
    });
  }

  private normalizeRowBlock(el: Record<string, unknown>): RowBlock {
    const columns = (el.columns as Array<Record<string, unknown>>).map((col) => ({
      widthPercent: typeof col.widthPercent === 'number' ? col.widthPercent : 50,
      blocks: Array.isArray(col.blocks)
        ? col.blocks.map((b: Record<string, unknown>) => this.normalizeSingleBlock(b))
        : [],
    }));
    return { type: 'row', columns };
  }

  private normalizeSingleBlock(el: Record<string, unknown>): TemplateBlock {
    const validTypes = new Set([
      'orgName', 'reference', 'date', 'recipient', 'subject', 'salutation',
      'paragraph', 'bulletList', 'numberedList', 'closing', 'signature',
      'cc', 'horizontalRule', 'table', 'spacer',
    ]);
    const type = validTypes.has(el.type as string) ? el.type as TemplateBlock['type'] : 'paragraph';

    const formatting = this.normalizeFormatting(el.formatting);

    const block: TemplateBlock = {
      type,
      content: this.stripBracketNotation(typeof el.content === 'string' ? el.content : ''),
      isVariable: false,  // set by the variable detector in pass 2
      formatting,
    };

    // List items
    if ((type === 'bulletList' || type === 'numberedList') && Array.isArray(el.items)) {
      block.items = el.items.map((item: Record<string, unknown>) => ({
        content: typeof item.content === 'string' ? item.content : String(item),
        isVariable: false,
      }));
    }

    // Table rows
    if (type === 'table' && Array.isArray(el.rows)) {
      block.rows = el.rows.map((row: unknown[]) =>
        Array.isArray(row)
          ? row.map((cell: unknown) => ({
              content: typeof cell === 'string' ? cell : typeof (cell as Record<string, unknown>)?.content === 'string' ? (cell as Record<string, unknown>).content as string : '',
              isVariable: false,
            }))
          : [],
      );
    }

    return block;
  }

  private normalizeFormatting(f: unknown): BlockFormatting {
    if (!f || typeof f !== 'object') return {};
    const obj = f as Record<string, unknown>;
    const result: BlockFormatting = {};
    if (typeof obj.bold === 'boolean') result.bold = obj.bold;
    if (typeof obj.underline === 'boolean') result.underline = obj.underline;
    if (typeof obj.italic === 'boolean') result.italic = obj.italic;
    if (this.normalizeAlignment(obj.alignment)) result.alignment = this.normalizeAlignment(obj.alignment);
    if (typeof obj.indentMm === 'number') result.indentMm = obj.indentMm;
    if (typeof obj.fontSize === 'number') result.fontSize = obj.fontSize;
    if (typeof obj.color === 'string') result.color = obj.color;
    return result;
  }

  /**
   * Strip bracket notation that the VLM may emit despite prompt instructions.
   * [LOGO: ...], [STAMP: ...], [SIGNATURE: ...], [SEAL: ...], [LETTERHEAD_IMAGE], etc.
   * These are visual artifacts — never text content.
   */
  private stripBracketNotation(text: string): string {
    return text
      .replace(/\[LOGO[:\s][^\]]*\]/gi, '')
      .replace(/\[STAMP[:\s][^\]]*\]/gi, '')
      .replace(/\[SIGNATURE[:\s][^\]]*\]/gi, '')
      .replace(/\[SEAL[:\s][^\]]*\]/gi, '')
      .replace(/\[LETTERHEAD_IMAGE\]/gi, '')
      .replace(/\[HAND_WRITTEN[:\s][^\]]*\]/gi, '')
      .replace(/\[UNCLEAR\]/gi, '')
      .trim();
  }
}
