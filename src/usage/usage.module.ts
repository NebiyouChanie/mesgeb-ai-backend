import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UsageEventEntity } from './entities/usage-event.entity';
import { TenantUsageEntity } from './entities/tenant-usage.entity';
import { UsageTrackingService } from './usage-tracking.service';

@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([UsageEventEntity, TenantUsageEntity]),
  ],
  providers: [UsageTrackingService],
  exports: [UsageTrackingService],
})
export class UsageModule {}
