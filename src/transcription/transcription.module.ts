import { Module } from '@nestjs/common';
import { AppConfigModule } from '../config/config.module';
import { TranscriptionController } from './transcription.controller';

@Module({
  imports: [AppConfigModule],
  controllers: [TranscriptionController],
})
export class TranscriptionModule {}
