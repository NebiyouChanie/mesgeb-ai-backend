import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { OrgOptional } from './auth/org-optional.decorator';
import { WeaviateService } from './vectorstore/weaviate.service';

/** Rate-limit health checks to avoid hammering DB/Weaviate on every probe. */
const HEALTHZ_MAX_UPDATE_RATE_MSEC = 5_000;
const START_AT = Date.now();

interface HealthzDto {
  status: boolean;
  uptime: number;
  checks: {
    db: boolean;
    weaviate: boolean;
    rss: number;
  };
}

@OrgOptional()
@Controller('health')
export class HealthzController {
  private lastRun = 0;
  private lastResp: HealthzDto | null = null;

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    private readonly weaviateService: WeaviateService,
  ) {}

  @Get()
  async healthz(@Res() res: { status: (code: number) => { json: (body: HealthzDto) => void } }) {
    if (!this.lastResp || Date.now() - this.lastRun > HEALTHZ_MAX_UPDATE_RATE_MSEC) {
      this.lastResp = await this.runCheck();
      this.lastRun = Date.now();
    }

    res.status(this.lastResp.status ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE).json(this.lastResp);
  }

  private async runCheck(): Promise<HealthzDto> {
    const [db, weaviate] = await Promise.all([
      this.wrap(() => this.checkDb()),
      this.wrap(() => this.checkWeaviate()),
    ]);

    const mem = process.memoryUsage();

    return {
      status: db && weaviate,
      uptime: Math.round((Date.now() - START_AT) / 1000),
      checks: {
        db,
        weaviate,
        rss: Math.round(mem.rss / 1_048_576),
      },
    };
  }

  private async wrap(fn: () => Promise<boolean>): Promise<boolean> {
    try {
      return await fn();
    } catch {
      return false;
    }
  }

  private async checkDb(): Promise<boolean> {
    await this.dataSource.query('SELECT 1');
    return true;
  }

  private async checkWeaviate(): Promise<boolean> {
    return this.weaviateService.ping();
  }
}
