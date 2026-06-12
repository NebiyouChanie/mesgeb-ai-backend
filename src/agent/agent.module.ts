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
// import { DraftDocumentTool } from './graph/tools/draft-document.tool';
import { DraftLetterTool } from './graph/tools/draft-letter.tool';
// import { GetTemplateTool } from './graph/tools/get-template.tool';
import { DocumentExportService } from './document-export.service';
import { SharedModule } from '../shared/shared.module';
import { VectorstoreModule } from '../vectorstore/vectorstore.module';
import { DocumentsModule } from '../documents/documents.module';
import { ChatModule } from '../chat/chat.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { TemplatesModule } from '../templates/templates.module';
import { FileModule } from '../files/file.module';
import { IngestionModule } from '../ingestion/ingestion.module';
import { UsageLimitGuard } from '../auth/usage-limit.guard';
@Module({
  imports: [SharedModule, VectorstoreModule, DocumentsModule, ChatModule, OrganizationsModule, TemplatesModule, FileModule, IngestionModule],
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
    // DraftDocumentTool,
    DraftLetterTool,
    // GetTemplateTool,
    FinalAnswerTool,
    DocumentExportService,
    UsageLimitGuard,
  ],
  exports: [AgentService],
})
export class AgentModule {}
