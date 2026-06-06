import { ToolMessage } from '@langchain/core/messages';
import { DynamicStructuredTool, tool } from '@langchain/core/tools';
import { Injectable, Logger } from '@nestjs/common';
import { RunnableConfig } from '@langchain/core/runnables';
import { z } from 'zod';

import { AnswerSource } from '../state';
import { TemplatesService } from '../../../templates/templates.service';
import type {
  ExtractedTemplate,
  StructureElement,
  TemplateBlock,
  RowBlock,
} from '../../../templates/types/template.types';

// ─── Result type ──────────────────────────────────────────────────────────────

export interface GetTemplateHandlerResult {
  toolMessage: ToolMessage;
  sources: never[];
}

// ─── Tool input schema ────────────────────────────────────────────────────────

const GetTemplateSchema = z.object({
  docId: z
    .string()
    .min(1)
    .describe(
      'The document ID of the template to retrieve. Get this from find_document results ' +
        '(look for documents with type "template").',
    ),
});

export type GetTemplateInput = z.infer<typeof GetTemplateSchema>;

// ─── Tool ─────────────────────────────────────────────────────────────────────

@Injectable()
export class GetTemplateTool {
  private readonly logger = new Logger(GetTemplateTool.name);

  constructor(private readonly templatesService: TemplatesService) {}

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tool: DynamicStructuredTool = tool(
    async (): Promise<string> => {
      this.logger.warn('get_template tool invoked directly — should be called via handle()');
      return '';
    },
    {
      name: 'get_template',
      description:
        'Retrieve the extracted structure of a template document. Returns the template\'s ' +
        'variable fields (what information needs to be gathered from the user), the document ' +
        'layout, and formatting. Use this after find_document locates a template, before ' +
        'drafting the document.',
      schema: GetTemplateSchema,
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ) as unknown as DynamicStructuredTool;

  async handle(
    input: GetTemplateInput,
    toolCallId: string,
    _config: RunnableConfig,
  ): Promise<GetTemplateHandlerResult> {
    this.logger.debug(`get_template: docId="${input.docId}"`);

    const template = await this.templatesService.getTemplate(input.docId);

    if (!template) {
      return {
        toolMessage: new ToolMessage({
          tool_call_id: toolCallId,
          content:
            `No extracted template found for document "${input.docId}". ` +
            'This document may not have been processed as a template yet. ' +
            'You can still draft a document from scratch using draft_document.',
        }),
        sources: [] as never[],
      };
    }

    const summary = this.formatTemplate(template);

    this.logger.debug(
      `get_template: found template with ${template.structure.length} elements`,
    );

    return {
      toolMessage: new ToolMessage({
        tool_call_id: toolCallId,
        content: summary,
      }),
      sources: [] as never[],
    };
  }

  private formatTemplate(template: ExtractedTemplate): string {
    const lines: string[] = [
      `Template structure retrieved:`,
      `  Language: ${template.language}`,
      `  Type: ${template.documentType}`,
      `  Body font size: ${template.style.bodyFontSize}pt`,
      `  Body alignment: ${template.style.bodyAlignment}`,
      template.style.brandColor ? `  Brand color: #${template.style.brandColor}` : '',
      template.letterheadPosition ? `  Letterhead position: ${template.letterheadPosition.region}` : '',
      '',
      '── VARIABLE FIELDS (information to gather from the user) ──',
      '',
    ].filter(Boolean);

    // Collect all variables
    const variables = this.collectVariables(template.structure);
    if (variables.length === 0) {
      lines.push('No variable fields detected — all content is fixed boilerplate.');
    } else {
      variables.forEach((v, i) => {
        lines.push(`${i + 1}. ${v.variableName ?? v.type} (${v.type})`);
        if (v.variablePrompt) {
          lines.push(`   Ask: "${v.variablePrompt}"`);
        }
        if (v.currentContent) {
          lines.push(`   Example from template: "${v.currentContent.slice(0, 100)}${v.currentContent.length > 100 ? '...' : ''}"`);
        }
        lines.push('');
      });
    }

    lines.push('── DOCUMENT STRUCTURE (block order) ──');
    lines.push('');

    for (let i = 0; i < template.structure.length; i++) {
      const el = template.structure[i];
      if (el.type === 'row') {
        lines.push(`[${i}] ROW (side-by-side columns):`);
        for (let c = 0; c < el.columns.length; c++) {
          lines.push(`  Column ${c + 1} (${el.columns[c].widthPercent}%):`);
          for (const block of el.columns[c].blocks) {
            const tag = block.isVariable ? ' [VARIABLE]' : '';
            lines.push(`    - ${block.type}${tag}: "${this.truncate(block.content, 80)}"`);
          }
        }
      } else {
        const tag = el.isVariable ? ' [VARIABLE]' : '';
        const fmtParts: string[] = [];
        if (el.formatting.bold) fmtParts.push('bold');
        if (el.formatting.underline) fmtParts.push('underline');
        if (el.formatting.alignment && el.formatting.alignment !== 'left') fmtParts.push(el.formatting.alignment);
        const fmtStr = fmtParts.length > 0 ? ` (${fmtParts.join(', ')})` : '';
        lines.push(`[${i}] ${el.type}${tag}${fmtStr}: "${this.truncate(el.content, 80)}"`);
      }
    }

    lines.push('');
    lines.push(
      'INSTRUCTIONS: Ask the user for ALL variable fields at once. ' +
      'Once you have the values, call draft_document with the complete filled content ' +
      'following this template\'s structure and formatting.',
    );

    return lines.join('\n');
  }

  private collectVariables(
    structure: StructureElement[],
  ): Array<{ type: string; variableName?: string; variablePrompt?: string; currentContent: string }> {
    const vars: Array<{ type: string; variableName?: string; variablePrompt?: string; currentContent: string }> = [];

    for (const el of structure) {
      if (el.type === 'row') {
        for (const col of el.columns) {
          for (const block of col.blocks) {
            if (block.isVariable) {
              vars.push({
                type: block.type,
                variableName: block.variableName,
                variablePrompt: block.variablePrompt,
                currentContent: block.content,
              });
            }
          }
        }
      } else if (el.isVariable) {
        vars.push({
          type: el.type,
          variableName: el.variableName,
          variablePrompt: el.variablePrompt,
          currentContent: el.content,
        });
      }
    }

    return vars;
  }

  private truncate(text: string, maxLen: number): string {
    if (text.length <= maxLen) return text;
    return text.slice(0, maxLen) + '...';
  }
}
