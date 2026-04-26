import { ToolMessage } from '@langchain/core/messages';
import { DynamicStructuredTool, tool } from '@langchain/core/tools';
import { Injectable, Logger } from '@nestjs/common';
import { RunnableConfig } from '@langchain/core/runnables';
import { z } from 'zod';

import { AgentConfigurable } from '../state';
import { EmbeddingService } from '../../../shared/llm/embedding.service';
import { WeaviateService } from '../../../vectorstore/weaviate.service';

// ─── Result type ──────────────────────────────────────────────────────────────

export interface FindDocumentHandlerResult {
  toolMessage: ToolMessage;
  // find_document resolves document IDs, not content chunks — no chunk sources
  sources: never[];
}

// ─── Tool input schema ────────────────────────────────────────────────────────

const FindDocumentSchema = z.object({
  name: z
    .string()
    .min(1)
    .describe(
      'The document name or description to search for. Can be partial, approximate, or ' +
        'descriptive — e.g. "lion security proposal", "marketing plan", "nebiyou internship report march".',
    ),
});

export type FindDocumentInput = z.infer<typeof FindDocumentSchema>;

// ─── Constants ────────────────────────────────────────────────────────────────

/** How many candidate documents to return to the LLM for disambiguation. */
const MAX_CANDIDATES = 5;

/**
 * Hybrid alpha: 0.6 slightly favours BM25 (keyword) over semantic vector.
 * Document name lookup benefits more from exact keyword matching than
 * pure semantic similarity.
 */
const HYBRID_ALPHA = 0.6;

// ─── Tool ─────────────────────────────────────────────────────────────────────

@Injectable()
export class FindDocumentTool {
  private readonly logger = new Logger(FindDocumentTool.name);

  /**
   * The LangChain tool definition bound to the LLM in the generalist node.
   * The dummy handler is intentional — actual execution is done by handle().
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tool: DynamicStructuredTool = tool(
    async (): Promise<string> => {
      this.logger.warn('find_document tool invoked directly — should be called via handle()');
      return '';
    },
    {
      name: 'find_document',
      description:
        'Find documents in the knowledge base by name or description. Returns a ranked list of ' +
        'matching documents with their IDs and metadata. ' +
        'ALWAYS call this before using generate_report or search_documents with a docId, ' +
        'when the user refers to a specific document by name. ' +
        'The search is fuzzy — partial names and approximate descriptions work.',
      schema: FindDocumentSchema,
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ) as unknown as DynamicStructuredTool;

  constructor(
    private readonly embeddingService: EmbeddingService,
    private readonly weaviateService: WeaviateService,
  ) {}

  /**
   * Executes the find_document tool.
   *
   * Flow:
   *   1. Guard: empty allowedFileIds → no accessible documents
   *   2. Build access filter from allowedFileIds (same pattern as chunk search)
   *   3. Embed the query for hybrid search
   *   4. Hybrid search on Doc_documents collection (BM25 + semantic)
   *   5. Format candidates for LLM disambiguation
   *
   * Known limitation: if a document was ingested but syncDocumentWeaviateMetadata()
   * failed, it will not appear here even though its chunks are searchable.
   *
   * @param input      Parsed tool call arguments from the LLM
   * @param toolCallId LangChain tool call ID
   * @param config     LangGraph config carrying AgentConfigurable
   */
  async handle(
    input: FindDocumentInput,
    toolCallId: string,
    config: RunnableConfig,
  ): Promise<FindDocumentHandlerResult> {
    const configurable = config?.configurable as AgentConfigurable | undefined;
    const allowedFileIds = configurable?.allowedFileIds ?? [];

    this.logger.debug(
      `find_document: name="${input.name}", allowedFiles=${allowedFileIds.length}`,
    );

    // Guard: user has no accessible documents at all
    if (allowedFileIds.length === 0) {
      return {
        toolMessage: new ToolMessage({
          tool_call_id: toolCallId,
          content:
            'No documents are accessible for your account. ' +
            'You may not have permission to view any documents yet.',
        }),
        sources: [] as never[],
      };
    }

    try {
      // Build access filter: restrict search to documents this user can access.
      // Uses the same allowedFileIds list that chunk search uses, so access
      // control is consistent across both tools.
      const accessFilter =
        allowedFileIds.length === 1
          ? {
              path: ['docId'],
              operator: 'Equal' as const,
              valueText: allowedFileIds[0],
            }
          : {
              operator: 'Or' as const,
              operands: allowedFileIds.map((id) => ({
                path: ['docId'],
                operator: 'Equal' as const,
                valueText: id,
              })),
            };

      // Embed the query for the semantic side of hybrid search
      const vector = await this.embeddingService.embedText(input.name);

      // Hybrid search on Doc_documents: BM25 + vector on docName^2, tags^1.5,
      // description, documentType. docName is double-boosted so partial name
      // matches rank above purely semantic hits.
      const hits = await this.weaviateService.searchDocumentMetadataByHybrid(
        input.name,
        vector,
        accessFilter,
        HYBRID_ALPHA,
        MAX_CANDIDATES,
      );

      if (hits.length === 0) {
        return {
          toolMessage: new ToolMessage({
            tool_call_id: toolCallId,
            content:
              `No documents found matching "${input.name}". ` +
              'The document may not exist, may not have finished ingestion, ' +
              'or you may not have access to it. ' +
              'Ask the user to check the document name or confirm it has been uploaded.',
          }),
          sources: [] as never[],
        };
      }

      this.logger.debug(
        `find_document: ${hits.length} candidate(s) for "${input.name}"`,
      );

      return {
        toolMessage: new ToolMessage({
          tool_call_id: toolCallId,
          content: this.formatCandidates(hits, input.name),
        }),
        sources: [] as never[],
      };
    } catch (error) {
      this.logger.error(
        `find_document failed: ${(error as Error).message}`,
        (error as Error).stack,
      );

      return {
        toolMessage: new ToolMessage({
          tool_call_id: toolCallId,
          content: `Document search failed: ${(error as Error).message}. Please try again.`,
        }),
        sources: [] as never[],
      };
    }
  }

  // ─── Private helpers ────────────────────────────────────────────────────────

  /**
   * Formats the Weaviate hits into a clear, structured string for the LLM.
   * Includes docId, name, type, description, and tags so the LLM has enough
   * context to pick the right document or ask the user to clarify.
   */
  private formatCandidates(
    hits: Record<string, unknown>[],
    query: string,
  ): string {
    const lines: string[] = [
      `Found ${hits.length} document(s) matching "${query}":`,
      '',
    ];

    hits.forEach((hit, i) => {
      lines.push(`${i + 1}. docId: "${hit['docId'] ?? 'unknown'}"`);
      lines.push(`   Name: ${hit['docName'] ?? 'Untitled'}`);

      if (hit['documentType']) {
        lines.push(`   Type: ${hit['documentType']}`);
      }
      if (hit['description']) {
        const desc = String(hit['description']).trim();
        if (desc) {
          lines.push(`   Description: ${desc.slice(0, 200)}${desc.length > 200 ? '...' : ''}`);
        }
      }
      if (Array.isArray(hit['tags']) && (hit['tags'] as string[]).length > 0) {
        lines.push(`   Tags: ${(hit['tags'] as string[]).join(', ')}`);
      }
      if (hit['detectedLanguage']) {
        lines.push(`   Language: ${hit['detectedLanguage']}`);
      }

      lines.push('');
    });

    lines.push(
      'Use the docId of the best matching document in your next tool call. ' +
        'If the results are ambiguous or multiple documents could match, ask the user to clarify ' +
        'before proceeding with generate_report or search_documents.',
    );

    return lines.join('\n');
  }
}
