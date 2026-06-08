import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe } from '@nestjs/common';
import { AppModule } from './app.module';
import { AppConfigService } from './config/config.service';
import compression from 'compression';
import * as fs from 'fs';
import * as path from 'path';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  // Enable NestJS shutdown hooks — triggers OnModuleDestroy / OnApplicationShutdown
  // on SIGTERM and SIGINT so services can flush buffers and drain queues.
  app.enableShutdownHooks();

  // Compress all responses (JSON, static assets, etc.)
  app.use(compression());

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      // Needed so nested DTOs (e.g. ConfirmReviewDto.pages) are class instances and validate.
      transform: true,
    }),
  );

  // Validate config on startup — fail fast before accepting any requests
  const config = app.get(AppConfigService);
  config.validate();

  // Ensure upload directory exists
  fs.mkdirSync(config.uploadDir, { recursive: true });
  fs.mkdirSync(config.filesStorageDir, { recursive: true });
  fs.mkdirSync(config.filesTempDir, { recursive: true });

  app.enableCors();
  app.useStaticAssets(path.join(process.cwd(), '..', 'frontend'));

  await app.listen(3000);
  console.log('Knowledge MVP running on http://localhost:3000');

  // Hard timeout: if graceful shutdown takes > 30s, force exit.
  const forceExit = () => {
    setTimeout(() => {
      console.error('Graceful shutdown timed out — forcing exit');
      process.exit(1);
    }, 30_000).unref();
  };
  process.on('SIGTERM', forceExit);
  process.on('SIGINT', forceExit);
}

bootstrap();