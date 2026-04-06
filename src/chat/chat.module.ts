import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LangfuseModule } from '../shared/langfuse/langfuse.module';
import { ChatHistoryService } from './chat-history.service';
import { ChatRatingService } from './chat-rating.service';
import { ChatController } from './chat.controller';
import { ChatSessionEntity } from './entities/chat-session.entity';
import { ChatMessageEntity } from './entities/chat-message.entity';
import { ChatRatingEntity } from './entities/chat-rating.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([ChatSessionEntity, ChatMessageEntity, ChatRatingEntity]),
    LangfuseModule,
  ],
  controllers: [ChatController],
  providers: [ChatHistoryService, ChatRatingService],
  exports: [ChatHistoryService, ChatRatingService],
})
export class ChatModule {}
