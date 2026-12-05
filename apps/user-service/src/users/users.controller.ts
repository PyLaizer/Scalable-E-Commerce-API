import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  USER_ROLES,
  type AuthenticatedUser,
  type PaginatedResponse,
} from '@ecommerce/contracts';
import { CurrentUser } from '../common/current-user.decorator';
import { GatewayAuthGuard } from '../common/gateway-auth.guard';
import { Roles } from '../common/roles.decorator';
import { RolesGuard } from '../common/roles.guard';
import { ChangePasswordDto } from './dto/change-password.dto';
import { CreateAddressDto } from './dto/create-address.dto';
import { ListUsersQueryDto } from './dto/list-users-query.dto';
import { UpdateAddressDto } from './dto/update-address.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UsersService } from './users.service';
import type { SanitizedUser, ShippingAddressEntity } from './users.types';

@ApiTags('Users')
@ApiBearerAuth()
@UseGuards(GatewayAuthGuard, RolesGuard)
@Controller('api/v1/users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get('me')
  @ApiOperation({ summary: 'Get authenticated user profile' })
  @ApiResponse({ status: 200, description: 'User profile returned' })
  getProfile(@CurrentUser() user: AuthenticatedUser): Promise<SanitizedUser> {
    return this.usersService.getProfile(user.userId);
  }

  @Patch('me')
  @ApiOperation({ summary: 'Update authenticated user profile' })
  @ApiResponse({ status: 200, description: 'User profile updated' })
  updateProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateProfileDto,
  ): Promise<SanitizedUser> {
    return this.usersService.updateProfile(user.userId, dto);
  }

  @Patch('me/password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Change password and revoke all active sessions' })
  @ApiResponse({ status: 200, description: 'Password changed' })
  @ApiResponse({ status: 401, description: 'Current password is incorrect' })
  changePassword(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ChangePasswordDto,
  ): Promise<{ message: string }> {
    return this.usersService.changePassword(user.userId, dto);
  }

  @Get('me/addresses')
  @ApiOperation({ summary: 'List shipping addresses for the authenticated user' })
  @ApiResponse({ status: 200, description: 'Shipping addresses returned' })
  listAddresses(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ShippingAddressEntity[]> {
    return this.usersService.listAddresses(user.userId);
  }

  @Post('me/addresses')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a new shipping address' })
  @ApiResponse({ status: 201, description: 'Shipping address created' })
  createAddress(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateAddressDto,
  ): Promise<ShippingAddressEntity> {
    return this.usersService.createAddress(user.userId, dto);
  }

  @Patch('me/addresses/:id')
  @ApiOperation({ summary: 'Update an existing shipping address' })
  @ApiResponse({ status: 200, description: 'Shipping address updated' })
  @ApiResponse({ status: 404, description: 'Shipping address not found' })
  updateAddress(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) addressId: string,
    @Body() dto: UpdateAddressDto,
  ): Promise<ShippingAddressEntity> {
    return this.usersService.updateAddress(user.userId, addressId, dto);
  }

  @Delete('me/addresses/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete a shipping address' })
  @ApiResponse({ status: 200, description: 'Shipping address deleted' })
  @ApiResponse({ status: 404, description: 'Shipping address not found' })
  deleteAddress(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) addressId: string,
  ): Promise<{ message: string }> {
    return this.usersService.deleteAddress(user.userId, addressId);
  }

  @Get()
  @Roles(USER_ROLES.ADMIN)
  @ApiOperation({ summary: 'List all users (Admin only)' })
  @ApiResponse({ status: 200, description: 'Paginated list of users' })
  @ApiResponse({ status: 403, description: 'Admin role required' })
  listUsers(
    @Query() query: ListUsersQueryDto,
  ): Promise<PaginatedResponse<SanitizedUser>> {
    return this.usersService.listUsers(query.page, query.limit);
  }
}
