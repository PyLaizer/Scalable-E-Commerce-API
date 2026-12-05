import { All, Controller, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Response } from 'express';
import type { AuthenticatedRequest } from '../auth/authenticated-request.type';
import { ProxyService } from './proxy.service';

@ApiExcludeController()
@Controller('api/v1')
export class ProxyController {
  constructor(private readonly proxyService: ProxyService) {}

  @All()
  async proxyRoot(@Req() req: AuthenticatedRequest, @Res() res: Response): Promise<void> {
    await this.proxyService.forward(req, res);
  }

  @All('*path')
  async proxyWildcard(@Req() req: AuthenticatedRequest, @Res() res: Response): Promise<void> {
    await this.proxyService.forward(req, res);
  }
}
