import { Module } from '@nestjs/common';
import { AgentService } from './agent.service';
import { AgentController } from './agent.controller';
import { SharedModule } from '../shared/shared.module';
import { VectorstoreModule } from '../vectorstore/vectorstore.module';
import { DocumentsModule } from '../documents/documents.module';
import { ChatModule } from '../chat/chat.module';

@Module({
  imports: [SharedModule, VectorstoreModule, DocumentsModule, ChatModule],
  controllers: [AgentController],
  providers: [AgentService],
  exports: [AgentService],
})
export class AgentModule {}
