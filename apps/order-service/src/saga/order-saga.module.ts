import { Module } from '@nestjs/common';
import { OrderSagaConsumer } from './order-saga.consumer';

@Module({
  providers: [OrderSagaConsumer],
  exports: [OrderSagaConsumer],
})
export class OrderSagaModule {}
