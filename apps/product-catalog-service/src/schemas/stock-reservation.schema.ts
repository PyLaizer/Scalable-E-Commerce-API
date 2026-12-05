import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export const RESERVATION_STATUSES = [
  'RESERVED',
  'COMMITTED',
  'RELEASED',
  'EXPIRED',
] as const;

export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

@Schema({ _id: false })
export class ReservationItem {
  @Prop({ required: true })
  productId!: string;

  @Prop({ required: true })
  sku!: string;

  @Prop({ required: true, min: 1 })
  quantity!: number;
}

export const ReservationItemSchema =
  SchemaFactory.createForClass(ReservationItem);

@Schema({ timestamps: true, collection: 'stock_reservations' })
export class StockReservation {
  @Prop({ required: true, unique: true })
  orderId!: string;

  @Prop({ type: [ReservationItemSchema], required: true, default: () => [] })
  items!: ReservationItem[];

  @Prop({
    type: String,
    enum: RESERVATION_STATUSES,
    default: 'RESERVED',
  })
  status!: ReservationStatus;

  @Prop({ required: true, index: true })
  expiresAt!: Date;

  createdAt?: Date;
  updatedAt?: Date;
}

export type StockReservationDocument = HydratedDocument<StockReservation>;

export const StockReservationSchema =
  SchemaFactory.createForClass(StockReservation);
