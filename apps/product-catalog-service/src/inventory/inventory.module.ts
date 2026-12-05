import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Product, ProductSchema } from '../schemas/product.schema';
import {
  StockReservation,
  StockReservationSchema,
} from '../schemas/stock-reservation.schema';
import { InventoryEventsConsumer } from './inventory-events.consumer';
import { InventoryExpiryQueue } from './inventory-expiry.queue';
import { InventoryService } from './inventory.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Product.name, schema: ProductSchema },
      { name: StockReservation.name, schema: StockReservationSchema },
    ]),
  ],
  providers: [InventoryService, InventoryExpiryQueue, InventoryEventsConsumer],
  exports: [InventoryService, InventoryExpiryQueue, InventoryEventsConsumer],
})
export class InventoryModule {}
