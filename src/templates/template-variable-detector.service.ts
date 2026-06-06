import { Injectable, Logger } from '@nestjs/common';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';

import { LangchainService } from '../shared/llm/langchain.service';
import type {
  ExtractedTemplate,
  StructureElement,
  TemplateBlock,
  RowBlock,
} from './types/template.types';

const VARIABLE_DETECTION_PROMPT = `You are analyzing a document template to identify which parts are FIXED boilerplate text (same in every instance) and which are VARIABLE content (changes each time the document is used).

For each block listed below, determine if its content is fixed or variable.

For variable blocks, provide:
- variableName: a camelCase identifier (e.g. "recipientName", "referenceNumber", "subjectText", "bodyContent")
- variablePrompt: a clear human-readable question to ask the user (e.g. "What is the recipient's full name and title?")

Common patterns:
- Organization names, addresses → FIXED (same org every time)
- Dates, reference/file numbers → VARIABLE
- Recipient name, address, title → VARIABLE
- Subject line text → VARIABLE
- Greeting/salutation → usually FIXED ("Dear Sir/Madam") or VARIABLE (specific name)
- Body paragraphs → often VARIABLE (the main content changes per document)
- Closing phrase ("Respectfully,") → FIXED
- Signature name/title → usually FIXED (same person signs) but mark as VARIABLE if the document could be signed by different people
- Horizontal rules, spacers → FIXED (structural elements)
- List items → depends on content: if they describe requirements/conditions specific to a case, VARIABLE

For blocks with MIXED content (some boilerplate text with variable parts embedded), mark the block as variable and explain in variablePrompt which parts to fill in.

Output ONLY valid JSON — an array of objects:
[
  { "path": "structure[0].columns[0].blocks[0]", "isVariable": false },
  { "path": "structure[1]", "isVariable": true, "variableName": "recipientName", "variablePrompt": "Full name and title of the recipient" },
  ...
]

Use "structure[N]" for top-level blocks and "structure[N].columns[C].blocks[B]" for blocks inside row columns.`;

interface VariableAnnotation {
  path: string;
  isVariable: boolean;
  variableName?: string;
  variablePrompt?: string;
}

@Injectable()
export class TemplateVariableDetectorService {
  private readonly logger = new Logger(TemplateVariableDetectorService.name);

  constructor(private readonly langchainService: LangchainService) {}

  /**
   * Annotates an extracted template's blocks with fixed/variable markers.
   * Uses the default text LLM (cheaper than VLM) since this operates on
   * the already-extracted text, not on images.
   */
  async detect(template: ExtractedTemplate): Promise<ExtractedTemplate> {
    const blockSummary = this.buildBlockSummary(template.structure);

    this.logger.debug(`Variable detection: ${blockSummary.length} chars of block summary`);

    const model = this.langchainService.getDefaultModel();
    const response = await model.invoke([
      new SystemMessage(VARIABLE_DETECTION_PROMPT),
      new HumanMessage(
        `Document type: ${template.documentType}\nLanguage: ${template.language}\n\n` +
        `Blocks to analyze:\n${blockSummary}`,
      ),
    ]);

    const raw = response.content.toString();

    console.log('═══ VARIABLE DETECTOR: RAW LLM RESPONSE ═══');
    console.log(raw);
    console.log('═══ END VARIABLE DETECTOR RESPONSE ═══');

    const annotations = this.parseAnnotations(raw);

    this.logger.log(`Variable detection: ${annotations.length} annotations, ${annotations.filter(a => a.isVariable).length} variables`);

    const result = this.applyAnnotations(template, annotations);

    // Fallback: if detection returned zero variables, apply sensible defaults
    // based on block type — these types are almost always variable.
    const varCount = this.countVariables(result.structure);
    if (varCount === 0) {
      this.logger.warn('Variable detection returned 0 variables — applying type-based defaults');
      this.applyDefaultVariables(result.structure);
    }

    return result;
  }

  // ─── Private helpers ────────────────────────────────────────────────────────

  private buildBlockSummary(structure: StructureElement[]): string {
    const lines: string[] = [];

    for (let i = 0; i < structure.length; i++) {
      const el = structure[i];
      if (el.type === 'row') {
        for (let c = 0; c < el.columns.length; c++) {
          for (let b = 0; b < el.columns[c].blocks.length; b++) {
            const block = el.columns[c].blocks[b];
            const path = `structure[${i}].columns[${c}].blocks[${b}]`;
            lines.push(`${path} | type=${block.type} | content="${this.truncate(block.content, 200)}"`);
            if (block.items) {
              block.items.forEach((item, idx) => {
                lines.push(`  item[${idx}]: "${this.truncate(item.content, 100)}"`);
              });
            }
          }
        }
      } else {
        const path = `structure[${i}]`;
        lines.push(`${path} | type=${el.type} | content="${this.truncate(el.content, 200)}"`);
        if (el.items) {
          el.items.forEach((item, idx) => {
            lines.push(`  item[${idx}]: "${this.truncate(item.content, 100)}"`);
          });
        }
      }
    }

    return lines.join('\n');
  }

  private truncate(text: string, maxLen: number): string {
    if (text.length <= maxLen) return text;
    return text.slice(0, maxLen) + '...';
  }

  private parseAnnotations(raw: string): VariableAnnotation[] {
    const jsonMatch = raw.match(/\[[\s\S]*\]/);
    if (!jsonMatch) {
      this.logger.warn('Variable detection: response did not contain a JSON array');
      return [];
    }

    try {
      const parsed = JSON.parse(jsonMatch[0]);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (a: unknown): a is VariableAnnotation =>
          typeof a === 'object' && a !== null && typeof (a as Record<string, unknown>).path === 'string',
      );
    } catch (e) {
      this.logger.warn(`Variable detection: failed to parse JSON: ${(e as Error).message}`);
      return [];
    }
  }

  private applyAnnotations(
    template: ExtractedTemplate,
    annotations: VariableAnnotation[],
  ): ExtractedTemplate {
    // Deep clone to avoid mutating the input
    const result: ExtractedTemplate = JSON.parse(JSON.stringify(template));

    for (const ann of annotations) {
      const block = this.resolveBlock(result.structure, ann.path);
      if (!block) {
        this.logger.debug(`Variable detection: could not resolve path "${ann.path}"`);
        continue;
      }
      block.isVariable = ann.isVariable;
      if (ann.isVariable) {
        block.variableName = ann.variableName;
        block.variablePrompt = ann.variablePrompt;
      }
    }

    return result;
  }

  /**
   * Resolves a path like "structure[2]" or "structure[0].columns[1].blocks[0]"
   * to the corresponding TemplateBlock in the structure array.
   */
  private resolveBlock(structure: StructureElement[], pathStr: string): TemplateBlock | null {
    // Parse structure[N]
    const topMatch = pathStr.match(/^structure\[(\d+)\]/);
    if (!topMatch) return null;
    const topIdx = parseInt(topMatch[1], 10);
    if (topIdx >= structure.length) return null;

    const el = structure[topIdx];

    // Simple block: structure[N]
    const colMatch = pathStr.match(/\.columns\[(\d+)\]\.blocks\[(\d+)\]/);
    if (!colMatch) {
      return el.type !== 'row' ? el as TemplateBlock : null;
    }

    // Row block: structure[N].columns[C].blocks[B]
    if (el.type !== 'row') return null;
    const colIdx = parseInt(colMatch[1], 10);
    const blockIdx = parseInt(colMatch[2], 10);
    if (colIdx >= el.columns.length) return null;
    if (blockIdx >= el.columns[colIdx].blocks.length) return null;
    return el.columns[colIdx].blocks[blockIdx];
  }

  // ─── Fallback variable detection ──────────────────────────────────────────

  /** Block types that are almost always variable in any template. */
  private static readonly VARIABLE_BY_TYPE: Record<string, { variableName: string; variablePrompt: string }> = {
    recipient: { variableName: 'recipientName', variablePrompt: 'Full name and title of the recipient' },
    date: { variableName: 'date', variablePrompt: 'Date for the document' },
    reference: { variableName: 'referenceNumber', variablePrompt: 'Reference or file number' },
    subject: { variableName: 'subjectText', variablePrompt: 'Subject line text' },
  };

  private countVariables(structure: StructureElement[]): number {
    let count = 0;
    for (const el of structure) {
      if (el.type === 'row') {
        for (const col of el.columns) {
          count += col.blocks.filter((b) => b.isVariable).length;
        }
      } else if (el.isVariable) {
        count++;
      }
    }
    return count;
  }

  /**
   * Applies sensible defaults when the LLM variable detector fails.
   * Marks blocks as variable based on their type.
   */
  private applyDefaultVariables(structure: StructureElement[]): void {
    for (const el of structure) {
      if (el.type === 'row') {
        for (const col of el.columns) {
          for (const block of col.blocks) {
            this.maybeMarkVariable(block);
          }
        }
      } else {
        this.maybeMarkVariable(el as TemplateBlock);
      }
    }
  }

  private maybeMarkVariable(block: TemplateBlock): void {
    const defaults = TemplateVariableDetectorService.VARIABLE_BY_TYPE[block.type];
    if (defaults) {
      block.isVariable = true;
      block.variableName = defaults.variableName;
      block.variablePrompt = defaults.variablePrompt;
    }
    // Body paragraphs and list items are usually variable too
    if (block.type === 'paragraph' && block.content.length > 20) {
      block.isVariable = true;
      block.variableName = 'bodyContent';
      block.variablePrompt = 'Body text for this section';
    }
    if ((block.type === 'bulletList' || block.type === 'numberedList') && block.items && block.items.length > 0) {
      block.isVariable = true;
      block.variableName = 'listItems';
      block.variablePrompt = 'List items for this section';
    }
  }
}
