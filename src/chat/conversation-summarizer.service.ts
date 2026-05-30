import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AIMessage, BaseMessage, HumanMessage, SystemMessage } from '@langchain/core/messages';
import { ChatSessionEntity } from './entities/chat-session.entity';
import { ChatMessageEntity } from './entities/chat-message.entity';
import { LangchainService } from '../shared/llm/langchain.service';
import { UsageTrackingService } from '../usage/usage-tracking.service';
import { UsageEventType } from '../usage/entities/usage-event.entity';
import { AppConfigService } from '../config/config.service';

@Injectable()
export class ConversationSummarizerService {
  private readonly logger = new Logger(ConversationSummarizerService.name);

  private readonly MESSAGE_THRESHOLD = 20;
  private readonly RECENT_WINDOW_SIZE = 6;

  constructor(
    @InjectRepository(ChatSessionEntity)
    private readonly sessionRepo: Repository<ChatSessionEntity>,
    @InjectRepository(ChatMessageEntity)
    private readonly messageRepo: Repository<ChatMessageEntity>,
    private readonly langchain: LangchainService,
    private readonly usageTracking: UsageTrackingService,
    private readonly config: AppConfigService,
  ) {}

  /**
   * Returns the message list ready for the LLM.
   * - If history is short enough, returns all messages verbatim.
   * - If history exceeds MESSAGE_THRESHOLD, compresses older messages into an
   *   incremental summary stored on the session row, then returns:
   *   [SystemMessage(summary), ...last RECENT_WINDOW_SIZE messages]
   */
  async prepareHistory(sessionId: string): Promise<BaseMessage[]> {
    const session = await this.sessionRepo.findOneBy({ id: sessionId });
    if (!session) return [];

    const allMessages = await this.messageRepo.find({
      where: { sessionId },
      order: { createdAt: 'ASC' },
    });

    const unsummarized = allMessages.slice(session.summarizedUpToCount);
    const effectiveCount = (session.summary ? 1 : 0) + unsummarized.length;

    // Guard: not enough new messages to justify summarization
    if (effectiveCount <= this.MESSAGE_THRESHOLD || unsummarized.length <= this.RECENT_WINDOW_SIZE) {
      return this.buildContext(session.summary, unsummarized);
    }

    const toSummarize = unsummarized.slice(0, unsummarized.length - this.RECENT_WINDOW_SIZE);
    const toKeep = unsummarized.slice(unsummarized.length - this.RECENT_WINDOW_SIZE);

    const newSummary = await this.summarize(session.summary, toSummarize);

    // Safety guard: never overwrite with empty or malformed output
    if (newSummary && newSummary.length >= 20) {
      session.summary = newSummary;
      session.summarizedUpToCount += toSummarize.length;
      await this.sessionRepo.save(session);
      this.logger.debug(
        `Session ${sessionId}: summarized ${toSummarize.length} messages. ` +
        `Total compressed: ${session.summarizedUpToCount}`,
      );
    } else {
      this.logger.warn(`Session ${sessionId}: summarization returned unusable output, keeping existing summary`);
    }

    return this.buildContext(session.summary, toKeep);
  }

  private async summarize(
    existingSummary: string | null,
    messages: ChatMessageEntity[],
  ): Promise<string> {
    const dialogue = messages
      .map((m) => `${m.role === 'human' ? 'User' : 'Assistant'}: ${m.content}`)
      .join('\n');

    const userPrompt = existingSummary
      ? `Previous summary:\n${existingSummary}\n\nNew messages to incorporate:\n${dialogue}\n\n` +
        `Update the summary. Retain ALL previously known entities and key facts unless explicitly contradicted. ` +
        `Keep it under 150 words.`
      : `Conversation to summarize:\n${dialogue}`;

    const llm = this.langchain.getDefaultModel();
    const response = await llm.invoke([
      new SystemMessage(
        'You compress conversation history for a document assistant. ' +
        'Return EXACTLY 3-5 bullet points in this format:\n' +
        '- User Intent: (what the user is trying to find or accomplish)\n' +
        '- Documents: (document names or topics retrieved)\n' +
        '- Key Facts: (important facts or answers provided)\n' +
        '- Open Questions: (anything unresolved or pending)\n' +
        'Be concise and factual. No filler.',
      ),
      new HumanMessage(userPrompt),
    ]);

    // Track usage (fire-and-forget, orgId looked up from session)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const usage = (response as any).usage_metadata;
    if (usage && messages.length > 0) {
      const session = await this.sessionRepo.findOneBy({ id: messages[0].sessionId });
      if (session?.orgId) {
        this.usageTracking.trackUsage({
          orgId: session.orgId,
          eventType: UsageEventType.SUMMARIZATION,
          inputTokens: usage.input_tokens ?? null,
          outputTokens: usage.output_tokens ?? null,
          totalTokens: usage.total_tokens ?? null,
          model: this.config.llmModel,
          sessionId: session.id,
        });
      }
    }

    return typeof response.content === 'string' ? response.content.trim() : '';
  }

  private buildContext(summary: string | null, messages: ChatMessageEntity[]): BaseMessage[] {
    const result: BaseMessage[] = [];

    if (summary) {
      result.push(
        new SystemMessage(
          `Conversation Memory (compressed):\n${summary}\n---\nRecent conversation:`,
        ),
      );
    }

    for (const m of messages) {
      result.push(m.role === 'human' ? new HumanMessage(m.content) : new AIMessage(m.content));
    }

    return result;
  }
}
