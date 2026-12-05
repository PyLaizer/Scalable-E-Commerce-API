import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { RabbitMqService } from '@ecommerce/common';
import {
  ROUTING_KEYS,
  type OrderCreatedPayload,
  type StockReleasedPayload,
  type StockReservationFailedPayload,
  type StockReservedPayload,
} from '@ecommerce/contracts';
import { CatalogCacheService } from '../cache/catalog-cache.service';
import { CATALOG_CONFIG, type CatalogConfig } from '../config/catalog.config';
import { Product, type ProductDocument } from '../schemas/product.schema';
import {
  StockReservation,
  type ReservationItem,
  type StockReservationDocument,
} from '../schemas/stock-reservation.schema';
import { InventoryExpiryQueue } from './inventory-expiry.queue';

interface ReservedItemRecord {
  productId: string;
  sku: string;
  slug?: string;
  quantity: number;
}

@Injectable()
export class InventoryService {
  private readonly logger = new Logger(InventoryService.name);

  constructor(
    @InjectModel(Product.name)
    private readonly productModel: Model<ProductDocument>,
    @InjectModel(StockReservation.name)
    private readonly reservationModel: Model<StockReservationDocument>,
    private readonly rabbitMqService: RabbitMqService,
    private readonly catalogCacheService: CatalogCacheService,
    private readonly expiryQueue: InventoryExpiryQueue,
    @Inject(CATALOG_CONFIG)
    private readonly config: CatalogConfig,
  ) {}

  async reserveStockForOrder(
    payload: OrderCreatedPayload,
    correlationId?: string,
  ): Promise<void> {
    const existingReservation = await this.reservationModel.findOne({
      orderId: payload.orderId,
    });

    if (
      existingReservation !== null &&
      (existingReservation.status === 'RESERVED' ||
        existingReservation.status === 'COMMITTED')
    ) {
      this.logger.log(
        `Reservation already exists for order "${payload.orderId}" with status "${existingReservation.status}"; skipping duplicate reserve`,
      );
      return;
    }

    const reservedSoFar: ReservedItemRecord[] = [];

    for (const item of payload.items) {
      const updatedProduct = await this.productModel.findOneAndUpdate(
        {
          _id: item.productId,
          isActive: true,
          $expr: {
            $gte: [{ $subtract: ['$stockQuantity', '$reservedQuantity'] }, item.quantity],
          },
        },
        { $inc: { reservedQuantity: item.quantity } },
        { new: true },
      );

      if (updatedProduct === null) {
        for (const reserved of reservedSoFar) {
          await this.productModel.findOneAndUpdate(
            { _id: reserved.productId },
            { $inc: { reservedQuantity: -reserved.quantity } },
            { new: true },
          );
          await this.catalogCacheService.invalidateProduct(
            reserved.productId,
            reserved.slug,
          );
        }

        const failedProduct = await this.productModel.findById(item.productId);
        const availableQuantity =
          failedProduct !== null && failedProduct.isActive
            ? Math.max(0, failedProduct.stockQuantity - failedProduct.reservedQuantity)
            : 0;

        const failedPayload: StockReservationFailedPayload = {
          orderId: payload.orderId,
          reason: `Insufficient stock for SKU ${item.sku}`,
          failedItems: [
            {
              productId: item.productId,
              sku: item.sku,
              requestedQuantity: item.quantity,
              availableQuantity,
            },
          ],
        };

        await this.rabbitMqService.publish(
          ROUTING_KEYS.STOCK_RESERVATION_FAILED,
          failedPayload,
          correlationId,
        );
        return;
      }

      reservedSoFar.push({
        productId: item.productId,
        sku: item.sku,
        slug: updatedProduct.slug,
        quantity: item.quantity,
      });
    }

    const reservationItems: ReservationItem[] = payload.items.map((item) => ({
      productId: item.productId,
      sku: item.sku,
      quantity: item.quantity,
    }));

    const reservation = await this.reservationModel.create({
      orderId: payload.orderId,
      items: reservationItems,
      status: 'RESERVED',
      expiresAt: new Date(Date.now() + this.config.stockReservationTtlMs),
    });

    for (const reserved of reservedSoFar) {
      await this.catalogCacheService.invalidateProduct(reserved.productId, reserved.slug);
    }

    await this.expiryQueue.scheduleExpiry(
      payload.orderId,
      this.config.stockReservationTtlMs,
    );

    const reservedPayload: StockReservedPayload = {
      orderId: payload.orderId,
      reservationId: String(reservation._id),
      items: reservationItems,
      reservedAt: new Date().toISOString(),
    };

    await this.rabbitMqService.publish(
      ROUTING_KEYS.STOCK_RESERVED,
      reservedPayload,
      correlationId,
    );
  }

  async commitReservation(orderId: string): Promise<void> {
    const reservation = await this.reservationModel.findOneAndUpdate(
      { orderId, status: 'RESERVED' },
      { $set: { status: 'COMMITTED' } },
      { new: true },
    );

    if (reservation === null) {
      this.logger.log(
        `No active RESERVED stock reservation found for order "${orderId}"; skipping commit`,
      );
      return;
    }

    for (const item of reservation.items) {
      const updatedProduct = await this.productModel.findOneAndUpdate(
        { _id: item.productId },
        {
          $inc: {
            stockQuantity: -item.quantity,
            reservedQuantity: -item.quantity,
          },
        },
        { new: true },
      );

      await this.catalogCacheService.invalidateProduct(
        item.productId,
        updatedProduct?.slug,
      );
    }

    await this.expiryQueue.cancelExpiry(orderId);
  }

  async releaseReservation(
    orderId: string,
    reason: string,
    targetStatus: 'RELEASED' | 'EXPIRED' = 'RELEASED',
    correlationId?: string,
  ): Promise<void> {
    const reservation = await this.reservationModel.findOneAndUpdate(
      { orderId, status: 'RESERVED' },
      { $set: { status: targetStatus } },
      { new: true },
    );

    if (reservation === null) {
      this.logger.log(
        `No active RESERVED stock reservation found for order "${orderId}"; skipping release (${targetStatus})`,
      );
      return;
    }

    for (const item of reservation.items) {
      const updatedProduct = await this.productModel.findOneAndUpdate(
        { _id: item.productId },
        { $inc: { reservedQuantity: -item.quantity } },
        { new: true },
      );

      await this.catalogCacheService.invalidateProduct(
        item.productId,
        updatedProduct?.slug,
      );
    }

    if (targetStatus === 'RELEASED') {
      await this.expiryQueue.cancelExpiry(orderId);
    }

    const releasedPayload: StockReleasedPayload = {
      orderId,
      reservationId: String(reservation._id),
      reason,
      releasedAt: new Date().toISOString(),
    };

    await this.rabbitMqService.publish(
      ROUTING_KEYS.STOCK_RELEASED,
      releasedPayload,
      correlationId,
    );
  }
}
