import { Module } from '@nestjs/common';
import { CartEventsConsumer } from './cart-events.consumer';

@Module({
  providers: [CartEventsConsumer],
  exports: [CartEventsConsumer],
})
export class CartEventsModule {}
