import { SystemMessage, HumanMessage, ToolMessage } from '@langchain/core/messages';
import { DynamicStructuredTool, tool } from '@langchain/core/tools';
import { Injectable, Logger } from '@nestjs/common';
import { RunnableConfig } from '@langchain/core/runnables';
import { z } from 'zod';
import { randomUUID } from 'crypto';

import { AgentConfigurable, AnswerSource, DocumentDraft, DocumentDraftBlock } from '../state';
import { OrgAdminService } from '../../../organizations/org-admin.service';
import { LangchainService } from '../../../shared/llm/langchain.service';
import { EthiopianCalendarService } from '../../../shared/ethiopian-calendar.service';
import {
  getLetterSchema,
  describeAvailableLetterTypes,
  type LetterSchema,
} from './letter-schemas';
import {
  CULTURAL_REFINER_PROMPT,
  buildCulturalRefinerUserMessage,
} from './cultural-refiner.prompt';

// ─── Result type ──────────────────────────────────────────────────────────────

export interface DraftLetterHandlerResult {
  toolMessage: ToolMessage;
  sources: AnswerSource[];
  draft: DocumentDraft;
}

// ─── Block schemas ────────────────────────────────────────────────────────────

const FormattingSchema = z.object({
  bold: z.boolean().optional(),
  underline: z.boolean().optional(),
  italic: z.boolean().optional(),
  alignment: z.enum(['left', 'center', 'right', 'justified']).optional(),
  indentMm: z.number().optional(),
  fontSize: z.number().optional(),
  color: z.string().optional(),
}).optional().describe('Visual formatting for this block.');

const InnerBlockSchema = z.object({
  type: z.string().describe('Block type: referenceNumber, date, recipient, subjectLine, salutation, paragraph, bulletList, numberedList, closing, signatory, cc, horizontalRule, spacer.'),
  content: z.string().optional().default('').describe('Plain text content. NO Markdown (no #, **, *, ---). Leave empty for horizontalRule/spacer.'),
  formatting: FormattingSchema,
  items: z.array(z.object({ content: z.string() })).optional().describe('For bulletList/numberedList: list items.'),
  rows: z.array(z.array(z.object({ content: z.string() }))).optional().describe('For table blocks: rows of cells.'),
});

const TopBlockSchema = z.object({
  type: z.string().describe('Block type: referenceNumber, date, recipient, subjectLine, salutation, paragraph, bulletList, numberedList, closing, signatory, cc, horizontalRule, spacer. Do NOT use orgName — the letterhead is applied automatically.'),
  content: z.string().optional().default('').describe('Plain text content. NO Markdown. Leave empty for horizontalRule/spacer.'),
  formatting: FormattingSchema,
  items: z.array(z.object({ content: z.string() })).optional().describe('For bulletList/numberedList: list items.'),
  rows: z.array(z.array(z.object({ content: z.string() }))).optional().describe('For table blocks: rows of cells.'),
  columns: z.array(z.object({
    widthPercent: z.number().describe('Column width as percentage (columns should sum to 100).'),
    blocks: z.array(InnerBlockSchema).describe('Blocks stacked vertically in this column.'),
  })).optional().describe('For row blocks only: side-by-side columns with nested blocks.'),
});

const StyleSchema = z.object({
  brandColor: z.string().optional().describe('Accent color as hex (e.g. "1B2A4A"), defaults to org brand color.'),
  bodyFontSize: z.number().optional().default(12),
  lineSpacing: z.enum(['single', '1.5', 'double']).optional().default('1.5'),
  margins: z.object({
    top: z.number().default(25),
    right: z.number().default(25),
    bottom: z.number().default(25),
    left: z.number().default(25),
  }).optional(),
  bodyAlignment: z.enum(['left', 'justified']).optional().default('left'),
}).optional().describe('Document-level style. Omit for org defaults.');

const DraftLetterSchema = z.object({
  draftId: z.string().optional().describe(
    'Reuse the existing draftId when refining a previously drafted letter. Omit for a new letter.',
  ),
  documentSubType: z.string().describe(
    'The letter type key. Available types:\n' +
    describeAvailableLetterTypes() +
    '\n\nUse "general_letter" if the user has not specified a specific type.',
  ),
  title: z.string().min(1).describe('Title of the letter.'),
  language: z.enum(['en', 'am', 'am+en']).optional().describe(
    'Language of the letter body. Defaults to the schema default language.',
  ),
  blocks: z.array(TopBlockSchema).min(1).describe(
    'Ordered array of letter body blocks matching the schema for this documentSubType. ' +
    'Do NOT include orgName or contact detail blocks — the organization letterhead is injected automatically. ' +
    'For Ethiopian letters, include blocks: referenceNumber, date, recipient, subjectLine, salutation, ' +
    'paragraph(s), closing, signatory, cc(optional). ' +
    'For subjectLine, content should NOT include the "ጉዳዩ፦" prefix — it is added automatically.',
  ),
  style: StyleSchema,
});

export type DraftLetterInput = z.infer<typeof DraftLetterSchema>;

// ─── Tool ─────────────────────────────────────────────────────────────────────

@Injectable()
export class DraftLetterTool {
  private readonly logger = new Logger(DraftLetterTool.name);

  constructor(
    private readonly orgAdminService: OrgAdminService,
    private readonly langchainService: LangchainService,
  ) {}

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tool: DynamicStructuredTool = tool(
    async (): Promise<string> => {
      this.logger.warn('draft_letter tool invoked directly — should be called via handle()');
      return '';
    },
    {
      name: 'draft_letter',
      description:
        'Generate or refine a formal letter using the organization\'s letterhead and a strict schema. ' +
        'The letterhead (org name, contacts, brand color, layout) is applied AUTOMATICALLY. ' +
        'The documentSubType selects the letter schema (warning_notice, employment_verification, etc.). ' +
        'For Ethiopian letters: use subjectLine type with content only (the "ጉዳዩ፦" prefix is auto-added). ' +
        'Available letter types and their required blocks are listed in the documentSubType field. ' +
        'For non-letter documents (memos, reports, proposals) use draft_document instead. ' +
        'NEVER use Markdown syntax in block content.',
      schema: DraftLetterSchema,
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ) as unknown as DynamicStructuredTool;

  async handle(
    input: DraftLetterInput,
    toolCallId: string,
    config: RunnableConfig,
  ): Promise<DraftLetterHandlerResult> {
    const configurable = config?.configurable as AgentConfigurable | undefined;
    const existingDraft = configurable?.currentDraft;

    const isRefinement = !!(input.draftId && existingDraft?.draftId === input.draftId);
    const draftId = input.draftId ?? existingDraft?.draftId ?? randomUUID();
    const version = isRefinement ? (existingDraft?.version ?? 0) + 1 : 1;

    // ── Load schema ──────────────────────────────────────────────────────
    const schema = getLetterSchema(input.documentSubType);
    const language = input.language ?? schema.defaultLanguage ?? 'am';
    const hasAmharic = language === 'am' || language === 'am+en';

    // ── Get org settings & build letterhead ──────────────────────────────
    let letterheadBlocks: DocumentDraftBlock[] = [];
    let orgAccent = '1B2A4A';
    let calendarPref: 'gc' | 'ec' | 'both' = 'ec';

    if (configurable?.orgId) {
      try {
        const settings = await this.orgAdminService.getSettings(configurable.orgId);
        orgAccent = settings.profileBrandColor ?? '1B2A4A';
        calendarPref = (settings.calendarPreference as 'gc' | 'ec' | 'both') ?? 'ec';
        const showName = settings.showOrgName !== false;
        const showCont = settings.showContacts !== false;

        letterheadBlocks = this.buildLetterheadBlocks(settings, orgAccent, showName, showCont);
        this.logger.debug(`draft_letter: injected ${letterheadBlocks.length} letterhead blocks`);
      } catch (err) {
        this.logger.warn(`draft_letter: could not load org settings: ${(err as Error).message}`);
      }
    }

    // ── Process body blocks ──────────────────────────────────────────────
    let bodyBlocks = this.applySchemaDefaults(input.blocks, schema, orgAccent);

    // Apply calendar formatting to date blocks
    bodyBlocks = this.applyCalendarDates(bodyBlocks, calendarPref);

    // Auto-prefix subjectLine with "ጉዳዩ፦" if needed
    bodyBlocks = this.applySubjectLinePrefix(bodyBlocks);

    // ── Cultural refiner (Amharic only) ──────────────────────────────────
    if (hasAmharic) {
      try {
        bodyBlocks = await this.runCulturalRefiner(bodyBlocks, schema.nameAmharic);
      } catch (err) {
        this.logger.warn(`draft_letter: cultural refiner failed, using unrefined blocks: ${(err as Error).message}`);
      }
    }

    // ── Merge and return ─────────────────────────────────────────────────
    const combinedBlocks = [...letterheadBlocks, ...bodyBlocks];

    this.logger.debug(
      `draft_letter: "${input.title}" type=${input.documentSubType} lang=${language} ` +
      `blocks=${combinedBlocks.length} draftId=${draftId} v=${version}`,
    );

    const draft: DocumentDraft = {
      draftId,
      documentType: schema.nameEnglish,
      title: input.title,
      blocks: combinedBlocks,
      style: input.style ?? { brandColor: orgAccent },
      version,
      status: 'draft',
      metadata: { language },
    };

    return {
      toolMessage: new ToolMessage({
        tool_call_id: toolCallId,
        content:
          `${schema.nameAmharic} (${schema.nameEnglish}) draft v${version} rendered in the preview panel. ` +
          `Title: "${input.title}", language=${language}, ${input.blocks.length} body blocks. ` +
          `Letterhead applied: ${letterheadBlocks.length > 0 ? 'yes' : 'no'}. ` +
          `${hasAmharic ? 'Cultural refinement applied.' : ''} ` +
          `Do not reproduce the content in your answer — it is already visible.`,
      }),
      sources: [],
      draft,
    };
  }

  // ─── Letterhead builder ─────────────────────────────────────────────────────

  private buildLetterheadBlocks(
    settings: {
      headerLayout: string;
      nameAmharic?: string | null;
      nameEnglish?: string | null;
      profilePhone?: string | null;
      profileFax?: string | null;
      profilePoBox?: string | null;
      profileEmail?: string | null;
      profileWebsite?: string | null;
      profileAddress?: string | null;
      profileSwiftCode?: string | null;
      profileExtraFields?: { label: string; value: string }[] | null;
    },
    accent: string,
    showName: boolean,
    showCont: boolean,
  ): DocumentDraftBlock[] {
    const blocks: DocumentDraftBlock[] = [];
    const contactLines = showCont ? this.buildContactLines(settings) : [];

    if (settings.headerLayout === 'logo-center-contacts-sides') {
      const half = Math.ceil(contactLines.length / 2);
      blocks.push({
        type: 'row',
        content: '',
        columns: [
          {
            widthPercent: 30,
            blocks: contactLines.slice(0, half).length > 0
              ? contactLines.slice(0, half).map((l) => ({ type: 'paragraph' as const, content: l, formatting: { fontSize: 9 } }))
              : [{ type: 'paragraph' as const, content: '' }],
          },
          {
            widthPercent: 40,
            blocks: showName
              ? [
                  ...(settings.nameAmharic ? [{ type: 'orgName' as const, content: settings.nameAmharic, formatting: { bold: true, color: accent, fontSize: 14 } }] : []),
                  ...(settings.nameEnglish ? [{ type: 'orgName' as const, content: settings.nameEnglish, formatting: { bold: true, color: accent, fontSize: 11 } }] : []),
                ]
              : [{ type: 'paragraph' as const, content: '' }],
          },
          {
            widthPercent: 30,
            blocks: contactLines.slice(half).length > 0
              ? contactLines.slice(half).map((l) => ({ type: 'paragraph' as const, content: l, formatting: { fontSize: 9 } }))
              : [{ type: 'paragraph' as const, content: '' }],
          },
        ],
      });
    } else if (settings.headerLayout === 'logo-left-contacts-right') {
      const rightBlocks: DocumentDraftBlock[] = [];
      if (showName) {
        if (settings.nameAmharic) rightBlocks.push({ type: 'orgName', content: settings.nameAmharic, formatting: { bold: true, color: accent, fontSize: 14 } });
        if (settings.nameEnglish) rightBlocks.push({ type: 'orgName', content: settings.nameEnglish, formatting: { bold: true, color: accent, fontSize: 11 } });
      }
      for (const line of contactLines) {
        rightBlocks.push({ type: 'paragraph', content: line, formatting: { fontSize: 9 } });
      }
      blocks.push({
        type: 'row', content: '',
        columns: [
          { widthPercent: 25, blocks: [{ type: 'paragraph', content: '' }] },
          { widthPercent: 75, blocks: rightBlocks.length > 0 ? rightBlocks : [{ type: 'paragraph', content: '' }] },
        ],
      });
    } else {
      // logo-left-only
      const rightBlocks: DocumentDraftBlock[] = [];
      if (showName) {
        if (settings.nameAmharic) rightBlocks.push({ type: 'orgName', content: settings.nameAmharic, formatting: { bold: true, color: accent, fontSize: 14 } });
        if (settings.nameEnglish) rightBlocks.push({ type: 'orgName', content: settings.nameEnglish, formatting: { bold: true, color: accent, fontSize: 11 } });
      }
      blocks.push({
        type: 'row', content: '',
        columns: [
          { widthPercent: 20, blocks: [{ type: 'paragraph', content: '' }] },
          { widthPercent: 80, blocks: rightBlocks.length > 0 ? rightBlocks : [{ type: 'paragraph', content: '' }] },
        ],
      });
    }

    blocks.push({ type: 'horizontalRule', content: '', formatting: { color: accent } });
    return blocks;
  }

  // ─── Schema defaults ────────────────────────────────────────────────────────

  /** Applies default formatting from the schema to blocks that lack explicit formatting. */
  private applySchemaDefaults(
    blocks: DocumentDraftBlock[],
    schema: LetterSchema,
    _accent: string,
  ): DocumentDraftBlock[] {
    const schemaMap = new Map(schema.blocks.map((sb) => [sb.type, sb]));
    return blocks.map((block) => {
      const sb = schemaMap.get(block.type);
      if (!sb?.defaultFormatting) return block;
      return {
        ...block,
        formatting: {
          ...sb.defaultFormatting,
          ...(block.formatting ?? {}),
        },
      };
    });
  }

  // ─── Calendar date formatting ───────────────────────────────────────────────

  /** Formats all date blocks using the org's calendar preference. */
  private applyCalendarDates(
    blocks: DocumentDraftBlock[],
    preference: 'gc' | 'ec' | 'both',
  ): DocumentDraftBlock[] {
    return blocks.map((block) => {
      if (block.type !== 'date') return block;
      // Only format if content looks like a date or is empty (auto-fill with today)
      const content = block.content?.trim();
      if (!content) {
        return {
          ...block,
          content: EthiopianCalendarService.formatDate(new Date(), preference),
        };
      }
      // If content is already a formatted date string (e.g. "June 6, 2026"), try to parse
      const parsed = new Date(content);
      if (!isNaN(parsed.getTime())) {
        return {
          ...block,
          content: EthiopianCalendarService.formatDate(parsed, preference),
        };
      }
      return block;
    });
  }

  // ─── Subject line prefix ────────────────────────────────────────────────────

  /** Auto-prefixes subjectLine blocks with "ጉዳዩ፦" if the content doesn't already start with it. */
  private applySubjectLinePrefix(blocks: DocumentDraftBlock[]): DocumentDraftBlock[] {
    return blocks.map((block) => {
      if (block.type !== 'subjectLine') return block;
      const content = block.content?.trim() ?? '';
      if (content.startsWith('ጉዳዩ፦') || content.startsWith('ጉዳዩ:')) return block;
      return { ...block, content: `ጉዳዩ፦ ${content}` };
    });
  }

  // ─── Cultural refiner ───────────────────────────────────────────────────────

  /**
   * Runs a second LLM pass to refine Amharic text blocks for cultural appropriateness.
   * Uses the CULTURAL_REFINER_PROMPT system prompt with strict linguistic rules.
   */
  private async runCulturalRefiner(
    blocks: DocumentDraftBlock[],
    documentTypeAmharic: string,
  ): Promise<DocumentDraftBlock[]> {
    // Only refine blocks that contain Amharic content
    const textBlockTypes = new Set(['subjectLine', 'paragraph', 'salutation', 'closing']);
    const hasAmharicText = blocks.some(
      (b) => textBlockTypes.has(b.type) && /[\u1200-\u137F]/.test(b.content),
    );
    if (!hasAmharicText) return blocks;

    const llm = this.langchainService.getDefaultModel();
    const userMsg = buildCulturalRefinerUserMessage(
      JSON.stringify(blocks, null, 2),
      documentTypeAmharic,
    );

    this.logger.debug('draft_letter: running cultural refiner pass');

    const response = await llm.invoke([
      new SystemMessage(CULTURAL_REFINER_PROMPT),
      new HumanMessage(userMsg),
    ]);

    const text = typeof response.content === 'string'
      ? response.content
      : (response.content as any[]).map((c) => c.text ?? '').join('');

    // Extract JSON array from response (may be wrapped in markdown code fences)
    const jsonMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/) ?? text.match(/(\[[\s\S]*\])/);
    const jsonStr = jsonMatch ? jsonMatch[1].trim() : text.trim();

    try {
      const refined: DocumentDraftBlock[] = JSON.parse(jsonStr);
      if (Array.isArray(refined) && refined.length > 0) {
        this.logger.debug(`draft_letter: cultural refiner refined ${refined.length} blocks`);
        return refined;
      }
    } catch (err) {
      this.logger.warn(`draft_letter: failed to parse cultural refiner output: ${(err as Error).message}`);
    }

    return blocks; // fallback: return unrefined blocks
  }

  // ─── Contact lines helper ───────────────────────────────────────────────────

  private buildContactLines(settings: {
    profilePhone?: string | null;
    profileFax?: string | null;
    profilePoBox?: string | null;
    profileEmail?: string | null;
    profileWebsite?: string | null;
    profileAddress?: string | null;
    profileSwiftCode?: string | null;
    profileExtraFields?: { label: string; value: string }[] | null;
  }): string[] {
    const lines: string[] = [];
    if (settings.profilePhone) lines.push(`Tel: ${settings.profilePhone}`);
    if (settings.profileFax) lines.push(`Fax: ${settings.profileFax}`);
    if (settings.profilePoBox) lines.push(`P.O.Box: ${settings.profilePoBox}`);
    if (settings.profileEmail) lines.push(`Email: ${settings.profileEmail}`);
    if (settings.profileWebsite) lines.push(`Web: ${settings.profileWebsite}`);
    if (settings.profileAddress) lines.push(settings.profileAddress);
    if (settings.profileSwiftCode) lines.push(`SWIFT: ${settings.profileSwiftCode}`);
    for (const ef of settings.profileExtraFields ?? []) {
      if (ef.label && ef.value) lines.push(`${ef.label}: ${ef.value}`);
    }
    return lines;
  }
}
