import { Controller, Get, Logger, NotFoundException, Param, Post } from '@nestjs/common';
import { GetAuth } from '../auth/get-auth.decorator';
import type { AuthInfo } from '../auth/auth.types';
import { RequirePermission } from '../auth/require-permission.decorator';
import { Permission } from '../auth/permissions';
import { TemplatesService } from './templates.service';

@RequirePermission(Permission.UPLOAD)
@Controller('templates')
export class TemplatesController {
  private readonly logger = new Logger(TemplatesController.name);

  constructor(private readonly templatesService: TemplatesService) {}

  /**
   * Trigger template extraction on an existing document.
   * Runs the two-pass pipeline (VLM structure + variable detection)
   * and saves the result on the document entity.
   */
  @Post(':docId/extract')
  async extract(
    @Param('docId') docId: string,
    @GetAuth() auth: AuthInfo,
  ) {
    const template = await this.templatesService.extractTemplate(docId, auth.orgId);
    return { template };
  }

  /**
   * Get the extracted template for a document.
   */
  @Get(':docId')
  async getTemplate(
    @Param('docId') docId: string,
  ) {
    const template = await this.templatesService.getTemplate(docId);
    if (!template) throw new NotFoundException('No template extracted for this document');
    return { template };
  }
}
