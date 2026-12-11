import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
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
import { USER_ROLES, type AuthenticatedUser } from '@ecommerce/contracts';
import { CORRELATION_ID_HEADER } from '@ecommerce/logger';
import type { AuthenticatedRequest } from '../common/authenticated-request.type';
import { CurrentUser } from '../common/current-user.decorator';
import { GatewayAuthGuard } from '../common/gateway-auth.guard';
import { Roles } from '../common/roles.decorator';
import { RolesGuard } from '../common/roles.guard';
import type { PaymentRecord } from '../ports/payment-repository.port';
import { CreatePaymentIntentDto } from './dto/create-payment-intent.dto';
import { RefundPaymentDto } from './dto/refund-payment.dto';
import { SimulatePaymentDto } from './dto/simulate-payment.dto';
import { PaymentsService, type WebhookResult } from './payments.service';

@ApiTags('Payments')
@Controller('api/v1/payments')
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Post('intents')
  @UseGuards(GatewayAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a payment intent for a STOCK_RESERVED order' })
  @ApiHeader({
    name: 'idempotency-key',
    required: false,
    description:
      'Optional client-supplied idempotency key to prevent duplicate payment intents',
  })
  @ApiResponse({ status: 201, description: 'Payment intent created successfully' })
  @ApiResponse({
    status: 400,
    description: 'Order is not in STOCK_RESERVED status or payload is invalid',
  })
  @ApiResponse({ status: 404, description: 'Order not found' })
  @ApiResponse({ status: 409, description: 'Idempotency key conflict' })
  async createPaymentIntent(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() dto: CreatePaymentIntentDto,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Headers(CORRELATION_ID_HEADER) correlationId?: string,
  ): Promise<PaymentRecord> {
    return this.paymentsService.createPaymentIntent(
      this.requireUser(user),
      dto,
      idempotencyKey?.trim() || undefined,
      correlationId?.trim() || undefined,
    );
  }

  @Get('order/:orderId')
  @UseGuards(GatewayAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get all payments associated with an order' })
  @ApiParam({ name: 'orderId', description: 'Order UUID' })
  @ApiResponse({ status: 200, description: 'List of payments for the order' })
  async getPaymentsByOrderId(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('orderId') orderId: string,
  ): Promise<PaymentRecord[]> {
    return this.paymentsService.getPaymentsByOrderId(
      this.requireUser(user),
      orderId,
    );
  }

  @Get(':id')
  @UseGuards(GatewayAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get payment details by ID' })
  @ApiParam({ name: 'id', description: 'Payment ID' })
  @ApiResponse({ status: 200, description: 'Payment details' })
  @ApiResponse({ status: 404, description: 'Payment not found' })
  async getPaymentById(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id') id: string,
  ): Promise<PaymentRecord> {
    return this.paymentsService.getPaymentById(this.requireUser(user), id);
  }

  @Post('webhook')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Public Stripe/Mock payment provider webhook endpoint',
  })
  @ApiHeader({
    name: 'stripe-signature',
    required: false,
    description: 'Webhook signature header from payment provider',
  })
  @ApiResponse({ status: 200, description: 'Webhook processed' })
  @ApiResponse({ status: 400, description: 'Invalid webhook signature or payload' })
  async handleWebhook(
    @Req() req: AuthenticatedRequest,
    @Headers('stripe-signature') signature?: string,
    @Headers(CORRELATION_ID_HEADER) correlationId?: string,
  ): Promise<WebhookResult> {
    const rawBody =
      req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');

    return this.paymentsService.handleWebhook(
      rawBody,
      signature ?? '',
      correlationId?.trim() || undefined,
    );
  }

  @Post(':id/simulate')
  @UseGuards(GatewayAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Simulate payment outcome (non-production MOCK mode only)',
  })
  @ApiParam({ name: 'id', description: 'Payment ID' })
  @ApiResponse({ status: 200, description: 'Simulated payment outcome recorded' })
  @ApiResponse({
    status: 400,
    description: 'Payment is already in a terminal status',
  })
  @ApiResponse({
    status: 403,
    description: 'Simulation disabled in production or non-MOCK mode',
  })
  @ApiResponse({ status: 404, description: 'Payment not found' })
  async simulateOutcome(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id') id: string,
    @Body() dto: SimulatePaymentDto,
    @Headers(CORRELATION_ID_HEADER) correlationId?: string,
  ): Promise<PaymentRecord> {
    return this.paymentsService.simulateOutcome(
      this.requireUser(user),
      id,
      dto,
      correlationId?.trim() || undefined,
    );
  }

  @Post(':id/refund')
  @UseGuards(GatewayAuthGuard, RolesGuard)
  @Roles(USER_ROLES.ADMIN)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Admin: refund a succeeded payment' })
  @ApiParam({ name: 'id', description: 'Payment ID' })
  @ApiResponse({ status: 200, description: 'Payment refunded successfully' })
  @ApiResponse({
    status: 400,
    description: 'Payment is not SUCCEEDED or refund amount exceeds payment amount',
  })
  @ApiResponse({ status: 403, description: 'Admin role required' })
  @ApiResponse({ status: 404, description: 'Payment not found' })
  async refundPayment(
    @CurrentUser() admin: AuthenticatedUser | undefined,
    @Param('id') id: string,
    @Body() dto: RefundPaymentDto,
  ): Promise<PaymentRecord> {
    return this.paymentsService.refundPayment(this.requireUser(admin), id, dto);
  }

  private requireUser(user: AuthenticatedUser | undefined): AuthenticatedUser {
    if (!user) {
      throw new UnauthorizedException('Authenticated user context is missing');
    }
    return user;
  }
}
