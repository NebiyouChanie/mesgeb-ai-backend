import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import type { AuthInfo } from '../auth/auth.types';
import { ChatMessageEntity } from './entities/chat-message.entity';
import { ChatSessionEntity } from './entities/chat-session.entity';

@Injectable()
export class ChatHistoryService {
  constructor(
    @InjectRepository(ChatSessionEntity)
    private sessions: Repository<ChatSessionEntity>,
    @InjectRepository(ChatMessageEntity)
    private messages: Repository<ChatMessageEntity>,
  ) {}

  async getOrCreateSession(sessionId: string | undefined, auth: AuthInfo): Promise<string> {
    if (sessionId) {
      const session = await this.sessions.findOneBy({
        id: sessionId,
        userId: auth.userId,
        orgId: auth.orgId ?? IsNull(),
      });
      if (session) return session.id;
    }
    const session = this.sessions.create({ userId: auth.userId, orgId: auth.orgId });
    await this.sessions.save(session);
    return session.id;
  }

  async getRecentMessages(sessionId: string, limit = 6): Promise<ChatMessageEntity[]> {
    return this.messages
      .find({
        where: { sessionId },
        order: { createdAt: 'DESC' },
        take: limit,
      })
      .then((msgs) => msgs.reverse()); // oldest first for LLM context
  }

  /** Full chronological order (oldest first), for rating by message index. */
  async getMessagesChronological(sessionId: string, limit = 500): Promise<ChatMessageEntity[]> {
    return this.messages.find({
      where: { sessionId },
      order: { createdAt: 'ASC' },
      take: limit,
    });
  }

  async assertSessionOwned(sessionId: string, userId: string, orgId: string | null): Promise<void> {
    const session = await this.sessions.findOneBy({ id: sessionId, userId, orgId: orgId ?? IsNull() });
    if (!session) throw new NotFoundException('Session not found');
  }

  async saveMessage(
    sessionId: string,
    role: 'human' | 'ai',
    content: string,
    sources?: object[],
    langfuseTraceId?: string,
    opts?: { unverified?: boolean; documentDraft?: object | null; error?: boolean; fileIds?: string[] },
  ): Promise<void> {
    await this.messages.save(
      this.messages.create({
        sessionId,
        role,
        content,
        sources,
        langfuseTraceId,
        unverified: opts?.unverified ?? false,
        documentDraft: opts?.documentDraft ?? null,
        error: opts?.error ?? false,
        fileIds: opts?.fileIds ?? null,
      }),
    );
  }

  async updateSessionDraft(sessionId: string, draft: object | null): Promise<void> {
    await this.sessions.update({ id: sessionId }, { currentDraft: draft });
  }

  async getSessionDraft(sessionId: string): Promise<object | null> {
    const session = await this.sessions.findOne({
      select: ['currentDraft'],
      where: { id: sessionId },
    });
    return session?.currentDraft ?? null;
  }

  async setScopedDocId(sessionId: string, docId: string): Promise<void> {
    await this.sessions.update({ id: sessionId }, { scopedDocId: docId });
  }

  async getScopedDocId(sessionId: string): Promise<string | null> {
    const session = await this.sessions.findOne({
      select: ['scopedDocId'],
      where: { id: sessionId },
    });
    return session?.scopedDocId ?? null;
  }

  async countMessages(sessionId: string): Promise<number> {
    return this.messages.count({ where: { sessionId } });
  }

  async listSessions(userId: string, orgId: string | null): Promise<Pick<ChatSessionEntity, 'id' | 'title' | 'createdAt'>[]> {
    return this.sessions.find({
      select: ['id', 'title', 'createdAt'],
      where: { userId, orgId: orgId ?? IsNull() },
      order: { createdAt: 'DESC' },
    });
  }

  async setSessionTitle(sessionId: string, title: string): Promise<void> {
    await this.sessions.update({ id: sessionId }, { title });
  }

  async deleteSession(sessionId: string, userId: string, orgId: string | null): Promise<boolean> {
    await this.messages.delete({ sessionId });
    const result = await this.sessions.delete({ id: sessionId, userId, orgId: orgId ?? IsNull() });
    return (result.affected ?? 0) > 0;
  }
}
