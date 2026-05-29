import { Controller, Get } from '@nestjs/common';
import { AppService } from './app.service';
import { OrgOptional } from './auth/org-optional.decorator';

@OrgOptional()
@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get()
  getHello(): string {
    return this.appService.getHello();
  }
}
