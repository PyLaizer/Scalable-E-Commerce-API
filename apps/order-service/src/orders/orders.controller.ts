import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  USER_ROLES,
  type AuthenticatedUser,
  type PaginatedResponse,
} from '@ecommerce/contracts';
import { CORRELATION_ID_HEADER } from '@ecommerce/logger';
import { CurrentUser } from '../common/current-user.decorator';
import { GatewayAuthGuard } from '../common/gateway-auth.guard';
import { Roles } from '../common/roles.decorator';
import { RolesGuard } from '../common/roles.guard';
import type { OrderRecord } from '../ports/order-repository.port';
import { CancelOrderDto } from './dto/cancel-order.dto';
import { CreateOrderDto } from './dto/create-order.dto';
import { ListOrdersQueryDto } from './dto/list-orders-query.dto';
import { UpdateOrderStatusDto } from './dto/update-order-status.dto';
import { OrdersService } from './orders.service';

@ApiTags('Orders')
@ApiBearerAuth()
@UseGuards(GatewayAuthGuard, RolesGuard)
@Controller('api/v1/orders')
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a new order from the current user cart' })
  @ApiHeader({
    name: 'idempotency-key',
    required: false,
    description: 'Optional client-supplied idempotency key to prevent duplicate orders',
  })
  @ApiResponse({ status: 201, description: 'Order created successfully' })
  @ApiResponse({ status: 400, description: 'Cart is empty or payload is invalid' })
  @ApiResponse({ status: 409, description: 'Idempotency key conflict' })
  @ApiResponse({ status: 503, description: 'Cart prices are stale or unavailable' })
  async createOrder(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() dto: CreateOrderDto,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Headers(CORRELATION_ID_HEADER) correlationId?: string,
  ): Promise<OrderRecord> {
    return this.ordersService.createOrder(
      this.requireUser(user),
      dto,
      idempotencyKey?.trim() || undefined,
      correlationId?.trim() || undefined,
    );
  }

  @Get()
  @ApiOperation({
    summary: 'List orders (customers see own orders; admins see all orders)',
  })
  @ApiResponse({ status: 200, description: 'Paginated list of orders' })
  async listOrders(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query() query: ListOrdersQueryDto,
  ): Promise<PaginatedResponse<OrderRecord>> {
    return this.ordersService.listOrders(this.requireUser(user), query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get order details by ID' })
  @ApiParam({ name: 'id', description: 'Order ID' })
  @ApiResponse({ status: 200, description: 'Order details' })
  @ApiResponse({ status: 404, description: 'Order not found' })
  async getOrderById(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id') id: string,
  ): Promise<OrderRecord> {
    return this.ordersService.getOrderById(this.requireUser(user), id);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel an order' })
  @ApiParam({ name: 'id', description: 'Order ID' })
  @ApiResponse({ status: 200, description: 'Order cancelled successfully' })
  @ApiResponse({ status: 400, description: 'Order cannot be cancelled in its current state' })
  @ApiResponse({ status: 404, description: 'Order not found' })
  @ApiResponse({ status: 409, description: 'Order state changed concurrently' })
  async cancelOrder(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id') id: string,
    @Body() dto: CancelOrderDto,
    @Headers(CORRELATION_ID_HEADER) correlationId?: string,
  ): Promise<OrderRecord> {
    return this.ordersService.cancelOrder(
      this.requireUser(user),
      id,
      dto,
      correlationId?.trim() || undefined,
    );
  }

  @Patch(':id/status')
  @Roles(USER_ROLES.ADMIN)
  @ApiOperation({ summary: 'Admin: transition an order to a new status' })
  @ApiParam({ name: 'id', description: 'Order ID' })
  @ApiResponse({ status: 200, description: 'Order status updated successfully' })
  @ApiResponse({ status: 400, description: 'Invalid transition or missing shipping details' })
  @ApiResponse({ status: 403, description: 'Admin role required' })
  @ApiResponse({ status: 404, description: 'Order not found' })
  @ApiResponse({ status: 409, description: 'Order state changed concurrently' })
  async updateOrderStatus(
    @CurrentUser() admin: AuthenticatedUser | undefined,
    @Param('id') id: string,
    @Body() dto: UpdateOrderStatusDto,
    @Headers(CORRELATION_ID_HEADER) correlationId?: string,
  ): Promise<OrderRecord> {
    return this.ordersService.updateOrderStatus(
      this.requireUser(admin),
      id,
      dto,
      correlationId?.trim() || undefined,
    );
  }

  private requireUser(user: AuthenticatedUser | undefined): AuthenticatedUser {
    if (!user) {
      throw new UnauthorizedException('Authenticated user context is missing');
    }
    return user;
  }
}
