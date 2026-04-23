import { Module } from '@nestjs/common';
import { QueryController } from './query.controller';
import { QueryService } from './query.service';
import { VectorstoreModule } from '../vectorstore/vectorstore.module';
import { SharedModule } from '../shared/shared.module';

@Module({
  imports: [VectorstoreModule, SharedModule],
  controllers: [QueryController],
  providers: [QueryService],
  exports: [QueryService],
})
export class QueryModule {}
