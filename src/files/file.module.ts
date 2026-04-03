import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppConfigModule } from '../config/config.module';
import { FileEntity } from './entities/file.entity';
import { FileService } from './file.service';

@Module({
  imports: [TypeOrmModule.forFeature([FileEntity]), AppConfigModule],
  providers: [FileService],
  exports: [FileService, TypeOrmModule],
})
export class FileModule {}

