import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { AppModule } from './app.module';
import { AppConfigService } from './config/config.service';
import * as fs from 'fs';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  app.useGlobalPipes(new ValidationPipe({ whitelist: true }));

  // Validate config on startup — fail fast before accepting any requests
  const config = app.get(AppConfigService);
  config.validate();

  // Ensure upload directory exists
  fs.mkdirSync(config.uploadDir, { recursive: true });

  await app.listen(3000);
  console.log('Knowledge MVP running on http://localhost:3000');
}

bootstrap();