import { ToolMessage } from '@langchain/core/messages';
import { DynamicStructuredTool, tool } from '@langchain/core/tools';
import { Injectable, Logger } from '@nestjs/common';
import { RunnableConfig } from '@langchain/core/runnables';
import { z } from 'zod';
import { randomUUID } from 'crypto';

import { AgentConfigurable, AnswerSource, DocumentDraft } from '../state';

// ─── Result type ──────────────────────────────────────────────────────────────

export interface DraftDocumentHandlerResult {
  toolMessage: ToolMessage;
  sources: AnswerSource[];
  draft: DocumentDraft;
}

// ─── Block schemas ────────────────────────────────────────────────────────────
// Flattened (no z.lazy / $ref) because Gemini rejects JSON Schema $ref/$defs.
// Max one level of nesting: row → column → inner blocks.

const FormattingSchema = z.object({
  bold: z.boolean().optional(),
  underline: z.boolean().optional(),
  italic: z.boolean().optional(),
  alignment: z.enum(['left', 'center', 'right', 'justified']).optional(),
  indentMm: z.number().optional(),
  fontSize: z.number().optional(),
  color: z.string().optional(),
}).optional().describe('Visual formatting for this block.');

/** Inner block — used inside row columns. No further nesting. */
const InnerBlockSchema = z.object({
  type: z.string().describe('Block type: orgName, reference, date, recipient, subject, salutation, paragraph, bulletList, numberedList, closing, signature, cc, horizontalRule, spacer, table.'),
  content: z.string().optional().default('').describe('Plain text content. NO Markdown (no #, **, *, ---). Leave empty for horizontalRule/spacer.'),
  formatting: FormattingSchema,
  items: z.array(z.object({ content: z.string() })).optional().describe('For bulletList/numberedList: list items.'),
  rows: z.array(z.array(z.object({ content: z.string() }))).optional().describe('For table blocks: rows of cells.'),
});

/** Top-level block — can be a simple block or a row with columns of inner blocks. */
const TopBlockSchema = z.object({
  type: z.string().describe('Block type: row, orgName, reference, date, recipient, subject, salutation, paragraph, bulletList, numberedList, closing, signature, cc, horizontalRule, spacer, table.'),
  content: z.string().optional().default('').describe('Plain text content. NO Markdown. Leave empty for row/horizontalRule/spacer.'),
  formatting: FormattingSchema,
  items: z.array(z.object({ content: z.string() })).optional().describe('For bulletList/numberedList: list items.'),
  rows: z.array(z.array(z.object({ content: z.string() }))).optional().describe('For table blocks: rows of cells.'),
  columns: z.array(z.object({
    widthPercent: z.number().describe('Column width as percentage (columns should sum to 100).'),
    blocks: z.array(InnerBlockSchema).describe('Blocks stacked vertically in this column.'),
  })).optional().describe('For row blocks only: side-by-side columns with nested blocks.'),
});

const StyleSchema = z.object({
  brandColor: z.string().optional().describe('Accent color as hex (e.g. "1B2A4A"), omit for black.'),
  bodyFontSize: z.number().optional().default(12),
  lineSpacing: z.enum(['single', '1.5', 'double']).optional().default('1.5'),
  margins: z.object({
    top: z.number().default(25),
    right: z.number().default(25),
    bottom: z.number().default(25),
    left: z.number().default(25),
  }).optional(),
  bodyAlignment: z.enum(['left', 'justified']).optional().default('left'),
}).optional().describe('Document-level style. Omit to use the default house style.');

const DraftDocumentSchema = z.object({
  draftId: z.string().optional().describe(
    'Reuse the existing draftId when refining a previously drafted document. Omit for a new document.',
  ),
  documentType: z.string().min(1).describe('Document type: letter, memo, contract, report, proposal, etc.'),
  title: z.string().min(1).describe('Title of the document.'),
  blocks: z.array(TopBlockSchema).min(1).describe(
    'Ordered array of structured blocks. Each has a type, plain text content (NO Markdown), and formatting. ' +
    'Use type "row" with columns for side-by-side layout. Use "bulletList" with items array for lists. ' +
    'Use "horizontalRule" for dividers.',
  ),
  style: StyleSchema,
  templateDocId: z.string().optional().describe('docId of the template used, if any.'),
});

export type DraftDocumentInput = z.infer<typeof DraftDocumentSchema>;

// ─── Tool ─────────────────────────────────────────────────────────────────────

@Injectable()
export class DraftDocumentTool {
  private readonly logger = new Logger(DraftDocumentTool.name);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tool: DynamicStructuredTool = tool(
    async (): Promise<string> => {
      this.logger.warn('draft_document tool invoked directly — should be called via handle()');
      return '';
    },
    {
      name: 'draft_document',
      description:
        'Generate or refine a structured document draft (memos, contracts, reports, proposals — NOT letters). ' +
        'For letters, use draft_letter instead. The draft is rendered in a preview panel. ' +
        'You MUST provide structured blocks (NOT Markdown). Each block has a type (orgName, recipient, ' +
        'subject, paragraph, bulletList, closing, signature, horizontalRule, row, etc.) and plain text ' +
        'content. Use type "row" with columns for side-by-side layout (e.g. letterhead). ' +
        'NEVER use Markdown syntax (#, **, *, ---, ```) in any block content.',
      schema: DraftDocumentSchema,
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ) as unknown as DynamicStructuredTool;

  async handle(
    input: DraftDocumentInput,
    toolCallId: string,
    config: RunnableConfig,
  ): Promise<DraftDocumentHandlerResult> {
    const configurable = config?.configurable as AgentConfigurable | undefined;
    const existingDraft = configurable?.currentDraft;

    const isRefinement = !!(input.draftId && existingDraft?.draftId === input.draftId);
    const draftId = input.draftId ?? existingDraft?.draftId ?? randomUUID();
    const version = isRefinement ? (existingDraft?.version ?? 0) + 1 : 1;

    this.logger.debug(
      `draft_document: "${input.title}" type=${input.documentType} ` +
      `blocks=${input.blocks.length} draftId=${draftId} v=${version}`,
    );

    const draft: DocumentDraft = {
      draftId,
      documentType: input.documentType,
      title: input.title,
      blocks: input.blocks,
      style: input.style,
      templateDocId: input.templateDocId,
      version,
      status: 'draft',
    };

    return {
      toolMessage: new ToolMessage({
        tool_call_id: toolCallId,
        content:
          `Document draft v${version} rendered in the preview panel. ` +
          `Title: "${input.title}", ${input.blocks.length} blocks. ` +
          `Do not reproduce the content in your answer — it is already visible.`,
      }),
      sources: [],
      draft,
    };
  }
}
