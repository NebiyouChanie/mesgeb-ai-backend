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

// ─── Tool input schema ────────────────────────────────────────────────────────

const DraftDocumentSchema = z.object({
  draftId: z
    .string()
    .optional()
    .describe(
      'Reuse the existing draftId when refining a previously drafted document. ' +
        'Omit when creating a brand-new document — a fresh ID will be assigned.',
    ),
  documentType: z
    .string()
    .min(1)
    .describe('Type of document: letter, contract, memo, report, proposal, policy, cv, template, etc.'),
  title: z.string().min(1).describe('Title of the document.'),
  content: z
    .string()
    .min(1)
    .describe(
      'Full document content in Markdown format. Use proper heading hierarchy, paragraphs, and lists. ' +
        'For Amharic documents, write the content in Amharic. ' +
        'On refinement, provide the COMPLETE updated content — not a diff.',
    ),
  templateDocId: z
    .string()
    .optional()
    .describe('docId of the template document used as reference, if any.'),
  metadata: z
    .object({
      language: z.enum(['am', 'en', 'am+en']).optional().describe('Document language.'),
      date: z.string().optional().describe('Date to display on the document (e.g. "2024-03-15").'),
      recipientName: z.string().optional().describe('Name of the recipient, if applicable.'),
      senderName: z.string().optional().describe('Name of the sender/author, if applicable.'),
    })
    .optional()
    .describe('Document metadata for formatting.'),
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
        'Generate or refine a document draft for the user. The draft is rendered in a preview ' +
        'panel for the user to review. On refinement, reuse the same draftId and provide the ' +
        'complete updated content. The user can then request further changes or export the document.',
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

    // Determine if this is a refinement or a new draft
    const isRefinement = !!(input.draftId && existingDraft?.draftId === input.draftId);
    const draftId = input.draftId ?? existingDraft?.draftId ?? randomUUID();
    const version = isRefinement ? (existingDraft?.version ?? 0) + 1 : 1;

    this.logger.debug(
      `draft_document: "${input.title}" type=${input.documentType} ` +
        `draftId=${draftId} version=${version} refinement=${isRefinement}`,
    );

    const draft: DocumentDraft = {
      draftId,
      documentType: input.documentType,
      title: input.title,
      content: input.content,
      templateDocId: input.templateDocId,
      metadata: input.metadata,
      version,
      status: 'draft',
    };

    return {
      toolMessage: new ToolMessage({
        tool_call_id: toolCallId,
        content:
          `Document draft v${version} has been generated and is displayed to the user in the preview panel. ` +
          `Title: "${input.title}". Type: ${input.documentType}. ` +
          `The user can now review it and request changes, or export it as a DOCX file. ` +
          `Do not reproduce the full document content in your answer — it is already visible in the panel.`,
      }),
      sources: [],
      draft,
    };
  }
}
