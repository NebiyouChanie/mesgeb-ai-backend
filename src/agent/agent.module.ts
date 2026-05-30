import { Module } from '@nestjs/common';
import { AgentService } from './agent.service';
import { AgentController } from './agent.controller';
import { AgentGraphBuilder } from './graph/graph';
import { GeneralistNode } from './graph/nodes/generalist.node';
import { ToolExecutionNode } from './graph/nodes/tool-execution.node';
import { SearchDocumentsTool } from './graph/tools/search-documents.tool';
import { GenerateReportTool } from './graph/tools/generate-report.tool';
import { FindDocumentTool } from './graph/tools/find-document.tool';
import { PlotChartTool } from './graph/tools/plot-chart.tool';
import { FinalAnswerTool } from './graph/tools/final-answer.tool';
import { SharedModule } from '../shared/shared.module';
import { VectorstoreModule } from '../vectorstore/vectorstore.module';
import { DocumentsModule } from '../documents/documents.module';
import { ChatModule } from '../chat/chat.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { UsageLimitGuard } from '../auth/usage-limit.guard';
@Module({
  imports: [SharedModule, VectorstoreModule, DocumentsModule, ChatModule, OrganizationsModule],
  controllers: [AgentController],
  providers: [
    AgentService,
    AgentGraphBuilder,
    GeneralistNode,
    ToolExecutionNode,
    SearchDocumentsTool,
    GenerateReportTool,
    FindDocumentTool,
    PlotChartTool,
    FinalAnswerTool,
    UsageLimitGuard,
  ],
  exports: [AgentService],
})
export class AgentModule {}
