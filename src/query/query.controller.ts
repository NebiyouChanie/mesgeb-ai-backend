import { Controller, Get, Query } from '@nestjs/common';
import { GetAuth } from '../auth/get-auth.decorator';
import type { AuthInfo } from '../auth/auth.types';
import { RequirePermission } from '../auth/require-permission.decorator';
import { Permission } from '../auth/permissions';
import { QueryService } from './query.service';

@RequirePermission(Permission.VIEW)
@Controller('search')
export class QueryController {
  constructor(private readonly queryService: QueryService) {}

  @Get()
  async search(
    @GetAuth() auth: AuthInfo,
    @Query('q') q?: string,
    @Query('isAiSearch') isAiSearchRaw?: string,
    @Query('offset') offsetRaw?: string,
    @Query('limit') limitRaw?: string,
    @Query('tags') tagsRaw?: string,
    @Query('documentType') documentType?: string,
    @Query('detectedLanguage') detectedLanguage?: string,
  ) {
    const isAiSearch = isAiSearchRaw === 'true';
    const offset = Math.max(0, parseInt(offsetRaw ?? '0', 10) || 0);
    const limit = Math.min(100, Math.max(1, parseInt(limitRaw ?? '20', 10) || 20));
    const tags = tagsRaw
      ? tagsRaw.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean)
      : undefined;

    return this.queryService.queryDocuments(auth, {
      q: q?.trim() || undefined,
      isAiSearch,
      offset,
      limit,
      filters: { tags, documentType, detectedLanguage },
    });
  }
}
