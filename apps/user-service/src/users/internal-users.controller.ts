import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { UsersService } from './users.service';
import type { SanitizedUser } from './users.types';

/**
 * Internal service-to-service contact lookup endpoint (blocked at the public API Gateway).
 */
@ApiExcludeController()
@Controller('api/v1/users/internal')
export class InternalUsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get(':id')
  getInternalUserProfile(
    @Param('id', ParseUUIDPipe) userId: string,
  ): Promise<SanitizedUser> {
    return this.usersService.getProfile(userId);
  }
}
