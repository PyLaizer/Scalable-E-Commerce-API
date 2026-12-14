import { Global, Module } from '@nestjs/common';
import { PAYMENT_CONFIG, type PaymentConfig } from '../config/payment.config';
import { ORDER_SERVICE_PORT } from '../ports/order-service.port';
import {
  PAYMENT_GATEWAY_PORT,
  type PaymentGatewayPort,
} from '../ports/payment-gateway.port';
import { PAYMENT_REPOSITORY_PORT } from '../ports/payment-repository.port';
import { HttpOrderClient } from './http-order.client';
import { MockPaymentAdapter } from './mock-payment.adapter';
import { PrismaPaymentRepository } from './prisma-payment.repository';
import { StripePaymentAdapter } from './stripe-payment.adapter';

@Global()
@Module({
  providers: [
    StripePaymentAdapter,
    MockPaymentAdapter,
    PrismaPaymentRepository,
    HttpOrderClient,
    {
      provide: PAYMENT_GATEWAY_PORT,
      useFactory: (
        config: PaymentConfig,
        stripeAdapter: StripePaymentAdapter,
        mockAdapter: MockPaymentAdapter,
      ): PaymentGatewayPort =>
        config.activeProvider === 'STRIPE' ? stripeAdapter : mockAdapter,
      inject: [PAYMENT_CONFIG, StripePaymentAdapter, MockPaymentAdapter],
    },
    {
      provide: PAYMENT_REPOSITORY_PORT,
      useExisting: PrismaPaymentRepository,
    },
    {
      provide: ORDER_SERVICE_PORT,
      useExisting: HttpOrderClient,
    },
  ],
  exports: [
    PAYMENT_GATEWAY_PORT,
    PAYMENT_REPOSITORY_PORT,
    ORDER_SERVICE_PORT,
  ],
})
export class AdaptersModule {}
