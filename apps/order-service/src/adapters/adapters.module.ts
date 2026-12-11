import { Global, Module } from '@nestjs/common';
import { CART_SERVICE_PORT } from '../ports/cart-service.port';
import { ORDER_REPOSITORY_PORT } from '../ports/order-repository.port';
import { HttpCartClient } from './http-cart.client';
import { PrismaOrderRepository } from './prisma-order.repository';

@Global()
@Module({
  providers: [
    PrismaOrderRepository,
    HttpCartClient,
    {
      provide: ORDER_REPOSITORY_PORT,
      useExisting: PrismaOrderRepository,
    },
    {
      provide: CART_SERVICE_PORT,
      useExisting: HttpCartClient,
    },
  ],
  exports: [ORDER_REPOSITORY_PORT, CART_SERVICE_PORT],
})
export class AdaptersModule {}
