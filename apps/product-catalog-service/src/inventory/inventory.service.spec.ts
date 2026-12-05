import { getModelToken } from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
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
import { Product } from '../schemas/product.schema';
import {
  StockReservation,
  type ReservationItem,
  type ReservationStatus,
} from '../schemas/stock-reservation.schema';
import { InventoryExpiryQueue } from './inventory-expiry.queue';
import { InventoryService } from './inventory.service';

interface MockProductRecord {
  _id: string;
  sku: string;
  slug: string;
  stockQuantity: number;
  reservedQuantity: number;
  isActive: boolean;
}

interface MockReservationRecord {
  _id: string;
  orderId: string;
  items: ReservationItem[];
  status: ReservationStatus;
  expiresAt: Date;
}

interface MockProductModel {
  findOneAndUpdate: jest.Mock<Promise<MockProductRecord | null>, [unknown, unknown, unknown?]>;
  findById: jest.Mock<Promise<MockProductRecord | null>, [string]>;
}

interface MockReservationModel {
  findOne: jest.Mock<Promise<MockReservationRecord | null>, [unknown]>;
  create: jest.Mock<Promise<MockReservationRecord>, [unknown]>;
  findOneAndUpdate: jest.Mock<
    Promise<MockReservationRecord | null>,
    [unknown, unknown, unknown?]
  >;
}

interface MockRabbitMqService {
  publish: jest.Mock<Promise<boolean>, [string, unknown, string?]>;
}

interface MockCatalogCacheService {
  invalidateProduct: jest.Mock<Promise<void>, [string, string?]>;
}

interface MockInventoryExpiryQueue {
  scheduleExpiry: jest.Mock<Promise<void>, [string, number]>;
  cancelExpiry: jest.Mock<Promise<void>, [string]>;
}

describe('InventoryService', () => {
  let service: InventoryService;
  let productModel: MockProductModel;
  let reservationModel: MockReservationModel;
  let rabbitMqService: MockRabbitMqService;
  let catalogCacheService: MockCatalogCacheService;
  let expiryQueue: MockInventoryExpiryQueue;

  const testConfig: Pick<CatalogConfig, 'redisUrl' | 'stockReservationTtlMs' | 'nodeEnv'> = {
    redisUrl: 'redis://localhost:6379',
    stockReservationTtlMs: 900_000,
    nodeEnv: 'test',
  };

  const sampleOrderPayload: OrderCreatedPayload = {
    orderId: 'order-1001',
    userId: 'user-42',
    items: [
      {
        productId: 'prod-1',
        sku: 'SKU-001',
        name: 'Mechanical Keyboard',
        unitPriceCents: 12000,
        quantity: 2,
      },
      {
        productId: 'prod-2',
        sku: 'SKU-002',
        name: 'Ergonomic Mouse',
        unitPriceCents: 6500,
        quantity: 3,
      },
    ],
    totalAmountCents: 43500,
    currency: 'USD',
    shippingAddress: '123 Market St, San Francisco, CA',
  };

  beforeEach(async () => {
    productModel = {
      findOneAndUpdate: jest.fn<Promise<MockProductRecord | null>, [unknown, unknown, unknown?]>(),
      findById: jest.fn<Promise<MockProductRecord | null>, [string]>(),
    };

    reservationModel = {
      findOne: jest.fn<Promise<MockReservationRecord | null>, [unknown]>(),
      create: jest.fn<Promise<MockReservationRecord>, [unknown]>(),
      findOneAndUpdate: jest.fn<
        Promise<MockReservationRecord | null>,
        [unknown, unknown, unknown?]
      >(),
    };

    rabbitMqService = {
      publish: jest.fn<Promise<boolean>, [string, unknown, string?]>().mockResolvedValue(true),
    };

    catalogCacheService = {
      invalidateProduct: jest.fn<Promise<void>, [string, string?]>().mockResolvedValue(undefined),
    };

    expiryQueue = {
      scheduleExpiry: jest.fn<Promise<void>, [string, number]>().mockResolvedValue(undefined),
      cancelExpiry: jest.fn<Promise<void>, [string]>().mockResolvedValue(undefined),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        InventoryService,
        { provide: getModelToken(Product.name), useValue: productModel },
        { provide: getModelToken(StockReservation.name), useValue: reservationModel },
        { provide: RabbitMqService, useValue: rabbitMqService },
        { provide: CatalogCacheService, useValue: catalogCacheService },
        { provide: InventoryExpiryQueue, useValue: expiryQueue },
        { provide: CATALOG_CONFIG, useValue: testConfig },
      ],
    }).compile();

    service = moduleRef.get<InventoryService>(InventoryService);
  });

  describe('reserveStockForOrder', () => {
    it('reserves stock for a multi-item order, creates reservation, invalidates caches, schedules expiry, and publishes STOCK_RESERVED', async () => {
      reservationModel.findOne.mockResolvedValueOnce(null);
      productModel.findOneAndUpdate
        .mockResolvedValueOnce({
          _id: 'prod-1',
          sku: 'SKU-001',
          slug: 'mechanical-keyboard',
          stockQuantity: 10,
          reservedQuantity: 2,
          isActive: true,
        })
        .mockResolvedValueOnce({
          _id: 'prod-2',
          sku: 'SKU-002',
          slug: 'ergonomic-mouse',
          stockQuantity: 15,
          reservedQuantity: 3,
          isActive: true,
        });

      const createdReservation: MockReservationRecord = {
        _id: 'res-500',
        orderId: 'order-1001',
        items: [
          { productId: 'prod-1', sku: 'SKU-001', quantity: 2 },
          { productId: 'prod-2', sku: 'SKU-002', quantity: 3 },
        ],
        status: 'RESERVED',
        expiresAt: new Date(Date.now() + testConfig.stockReservationTtlMs),
      };
      reservationModel.create.mockResolvedValueOnce(createdReservation);

      await service.reserveStockForOrder(sampleOrderPayload, 'corr-123');

      expect(reservationModel.findOne).toHaveBeenCalledWith({ orderId: 'order-1001' });
      expect(productModel.findOneAndUpdate).toHaveBeenCalledTimes(2);
      expect(productModel.findOneAndUpdate).toHaveBeenNthCalledWith(
        1,
        {
          _id: 'prod-1',
          isActive: true,
          $expr: {
            $gte: [{ $subtract: ['$stockQuantity', '$reservedQuantity'] }, 2],
          },
        },
        { $inc: { reservedQuantity: 2 } },
        { new: true },
      );
      expect(productModel.findOneAndUpdate).toHaveBeenNthCalledWith(
        2,
        {
          _id: 'prod-2',
          isActive: true,
          $expr: {
            $gte: [{ $subtract: ['$stockQuantity', '$reservedQuantity'] }, 3],
          },
        },
        { $inc: { reservedQuantity: 3 } },
        { new: true },
      );

      expect(reservationModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          orderId: 'order-1001',
          status: 'RESERVED',
          items: [
            { productId: 'prod-1', sku: 'SKU-001', quantity: 2 },
            { productId: 'prod-2', sku: 'SKU-002', quantity: 3 },
          ],
          expiresAt: expect.any(Date),
        }),
      );

      expect(catalogCacheService.invalidateProduct).toHaveBeenCalledTimes(2);
      expect(catalogCacheService.invalidateProduct).toHaveBeenNthCalledWith(
        1,
        'prod-1',
        'mechanical-keyboard',
      );
      expect(catalogCacheService.invalidateProduct).toHaveBeenNthCalledWith(
        2,
        'prod-2',
        'ergonomic-mouse',
      );

      expect(expiryQueue.scheduleExpiry).toHaveBeenCalledWith(
        'order-1001',
        testConfig.stockReservationTtlMs,
      );

      expect(rabbitMqService.publish).toHaveBeenCalledTimes(1);
      const [routingKey, publishedPayload, correlationId] =
        rabbitMqService.publish.mock.calls[0] ?? [];
      expect(routingKey).toBe(ROUTING_KEYS.STOCK_RESERVED);
      expect(correlationId).toBe('corr-123');

      const typedPayload = publishedPayload as StockReservedPayload;
      expect(typedPayload.orderId).toBe('order-1001');
      expect(typedPayload.reservationId).toBe('res-500');
      expect(typedPayload.items).toEqual([
        { productId: 'prod-1', sku: 'SKU-001', quantity: 2 },
        { productId: 'prod-2', sku: 'SKU-002', quantity: 3 },
      ]);
      expect(typeof typedPayload.reservedAt).toBe('string');
    });

    it('is idempotent when a RESERVED reservation already exists for the orderId', async () => {
      reservationModel.findOne.mockResolvedValueOnce({
        _id: 'res-existing',
        orderId: 'order-1001',
        items: [{ productId: 'prod-1', sku: 'SKU-001', quantity: 2 }],
        status: 'RESERVED',
        expiresAt: new Date(),
      });

      await service.reserveStockForOrder(sampleOrderPayload, 'corr-dup');

      expect(productModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(reservationModel.create).not.toHaveBeenCalled();
      expect(expiryQueue.scheduleExpiry).not.toHaveBeenCalled();
      expect(rabbitMqService.publish).not.toHaveBeenCalled();
    });

    it('is idempotent when a COMMITTED reservation already exists for the orderId', async () => {
      reservationModel.findOne.mockResolvedValueOnce({
        _id: 'res-committed',
        orderId: 'order-1001',
        items: [{ productId: 'prod-1', sku: 'SKU-001', quantity: 2 }],
        status: 'COMMITTED',
        expiresAt: new Date(),
      });

      await service.reserveStockForOrder(sampleOrderPayload, 'corr-dup-2');

      expect(productModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(reservationModel.create).not.toHaveBeenCalled();
      expect(rabbitMqService.publish).not.toHaveBeenCalled();
    });

    it('rolls back previously reserved items and publishes STOCK_RESERVATION_FAILED when a subsequent item lacks stock', async () => {
      reservationModel.findOne.mockResolvedValueOnce(null);
      productModel.findOneAndUpdate
        // First item succeeds
        .mockResolvedValueOnce({
          _id: 'prod-1',
          sku: 'SKU-001',
          slug: 'mechanical-keyboard',
          stockQuantity: 10,
          reservedQuantity: 2,
          isActive: true,
        })
        // Second item fails atomic stock check
        .mockResolvedValueOnce(null)
        // Rollback of first item
        .mockResolvedValueOnce({
          _id: 'prod-1',
          sku: 'SKU-001',
          slug: 'mechanical-keyboard',
          stockQuantity: 10,
          reservedQuantity: 0,
          isActive: true,
        });

      productModel.findById.mockResolvedValueOnce({
        _id: 'prod-2',
        sku: 'SKU-002',
        slug: 'ergonomic-mouse',
        stockQuantity: 5,
        reservedQuantity: 4,
        isActive: true,
      });

      await service.reserveStockForOrder(sampleOrderPayload, 'corr-fail');

      expect(productModel.findOneAndUpdate).toHaveBeenCalledTimes(3);
      expect(productModel.findOneAndUpdate).toHaveBeenNthCalledWith(
        3,
        { _id: 'prod-1' },
        { $inc: { reservedQuantity: -2 } },
        { new: true },
      );

      expect(catalogCacheService.invalidateProduct).toHaveBeenCalledTimes(1);
      expect(catalogCacheService.invalidateProduct).toHaveBeenCalledWith(
        'prod-1',
        'mechanical-keyboard',
      );

      expect(reservationModel.create).not.toHaveBeenCalled();
      expect(expiryQueue.scheduleExpiry).not.toHaveBeenCalled();

      expect(rabbitMqService.publish).toHaveBeenCalledTimes(1);
      const [routingKey, publishedPayload, correlationId] =
        rabbitMqService.publish.mock.calls[0] ?? [];
      expect(routingKey).toBe(ROUTING_KEYS.STOCK_RESERVATION_FAILED);
      expect(correlationId).toBe('corr-fail');

      const typedPayload = publishedPayload as StockReservationFailedPayload;
      expect(typedPayload).toEqual({
        orderId: 'order-1001',
        reason: 'Insufficient stock for SKU SKU-002',
        failedItems: [
          {
            productId: 'prod-2',
            sku: 'SKU-002',
            requestedQuantity: 3,
            availableQuantity: 1,
          },
        ],
      });
    });
  });

  describe('commitReservation', () => {
    it('transitions RESERVED to COMMITTED, decrements stockQuantity and reservedQuantity, invalidates caches, and cancels expiry', async () => {
      reservationModel.findOneAndUpdate.mockResolvedValueOnce({
        _id: 'res-500',
        orderId: 'order-1001',
        items: [
          { productId: 'prod-1', sku: 'SKU-001', quantity: 2 },
          { productId: 'prod-2', sku: 'SKU-002', quantity: 3 },
        ],
        status: 'COMMITTED',
        expiresAt: new Date(),
      });

      productModel.findOneAndUpdate
        .mockResolvedValueOnce({
          _id: 'prod-1',
          sku: 'SKU-001',
          slug: 'mechanical-keyboard',
          stockQuantity: 8,
          reservedQuantity: 0,
          isActive: true,
        })
        .mockResolvedValueOnce({
          _id: 'prod-2',
          sku: 'SKU-002',
          slug: 'ergonomic-mouse',
          stockQuantity: 12,
          reservedQuantity: 0,
          isActive: true,
        });

      await service.commitReservation('order-1001');

      expect(reservationModel.findOneAndUpdate).toHaveBeenCalledWith(
        { orderId: 'order-1001', status: 'RESERVED' },
        { $set: { status: 'COMMITTED' } },
        { new: true },
      );

      expect(productModel.findOneAndUpdate).toHaveBeenCalledTimes(2);
      expect(productModel.findOneAndUpdate).toHaveBeenNthCalledWith(
        1,
        { _id: 'prod-1' },
        { $inc: { stockQuantity: -2, reservedQuantity: -2 } },
        { new: true },
      );
      expect(productModel.findOneAndUpdate).toHaveBeenNthCalledWith(
        2,
        { _id: 'prod-2' },
        { $inc: { stockQuantity: -3, reservedQuantity: -3 } },
        { new: true },
      );

      expect(catalogCacheService.invalidateProduct).toHaveBeenCalledTimes(2);
      expect(catalogCacheService.invalidateProduct).toHaveBeenNthCalledWith(
        1,
        'prod-1',
        'mechanical-keyboard',
      );
      expect(catalogCacheService.invalidateProduct).toHaveBeenNthCalledWith(
        2,
        'prod-2',
        'ergonomic-mouse',
      );

      expect(expiryQueue.cancelExpiry).toHaveBeenCalledWith('order-1001');
    });

    it('is idempotent if reservation is already committed or released', async () => {
      reservationModel.findOneAndUpdate.mockResolvedValueOnce(null);

      await service.commitReservation('order-1001');

      expect(productModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(catalogCacheService.invalidateProduct).not.toHaveBeenCalled();
      expect(expiryQueue.cancelExpiry).not.toHaveBeenCalled();
    });
  });

  describe('releaseReservation', () => {
    it('transitions RESERVED to RELEASED, decrements reservedQuantity, cancels expiry, and publishes STOCK_RELEASED', async () => {
      reservationModel.findOneAndUpdate.mockResolvedValueOnce({
        _id: 'res-500',
        orderId: 'order-1001',
        items: [
          { productId: 'prod-1', sku: 'SKU-001', quantity: 2 },
          { productId: 'prod-2', sku: 'SKU-002', quantity: 3 },
        ],
        status: 'RELEASED',
        expiresAt: new Date(),
      });

      productModel.findOneAndUpdate
        .mockResolvedValueOnce({
          _id: 'prod-1',
          sku: 'SKU-001',
          slug: 'mechanical-keyboard',
          stockQuantity: 10,
          reservedQuantity: 0,
          isActive: true,
        })
        .mockResolvedValueOnce({
          _id: 'prod-2',
          sku: 'SKU-002',
          slug: 'ergonomic-mouse',
          stockQuantity: 15,
          reservedQuantity: 0,
          isActive: true,
        });

      await service.releaseReservation('order-1001', 'Payment declined', 'RELEASED', 'corr-rel');

      expect(reservationModel.findOneAndUpdate).toHaveBeenCalledWith(
        { orderId: 'order-1001', status: 'RESERVED' },
        { $set: { status: 'RELEASED' } },
        { new: true },
      );

      expect(productModel.findOneAndUpdate).toHaveBeenCalledTimes(2);
      expect(productModel.findOneAndUpdate).toHaveBeenNthCalledWith(
        1,
        { _id: 'prod-1' },
        { $inc: { reservedQuantity: -2 } },
        { new: true },
      );
      expect(productModel.findOneAndUpdate).toHaveBeenNthCalledWith(
        2,
        { _id: 'prod-2' },
        { $inc: { reservedQuantity: -3 } },
        { new: true },
      );

      expect(catalogCacheService.invalidateProduct).toHaveBeenCalledTimes(2);
      expect(expiryQueue.cancelExpiry).toHaveBeenCalledWith('order-1001');

      expect(rabbitMqService.publish).toHaveBeenCalledTimes(1);
      const [routingKey, publishedPayload, correlationId] =
        rabbitMqService.publish.mock.calls[0] ?? [];
      expect(routingKey).toBe(ROUTING_KEYS.STOCK_RELEASED);
      expect(correlationId).toBe('corr-rel');

      const typedPayload = publishedPayload as StockReleasedPayload;
      expect(typedPayload.orderId).toBe('order-1001');
      expect(typedPayload.reservationId).toBe('res-500');
      expect(typedPayload.reason).toBe('Payment declined');
      expect(typeof typedPayload.releasedAt).toBe('string');
    });

    it('transitions RESERVED to EXPIRED, decrements reservedQuantity, skips cancelExpiry, and publishes STOCK_RELEASED', async () => {
      reservationModel.findOneAndUpdate.mockResolvedValueOnce({
        _id: 'res-500',
        orderId: 'order-1001',
        items: [{ productId: 'prod-1', sku: 'SKU-001', quantity: 2 }],
        status: 'EXPIRED',
        expiresAt: new Date(),
      });

      productModel.findOneAndUpdate.mockResolvedValueOnce({
        _id: 'prod-1',
        sku: 'SKU-001',
        slug: 'mechanical-keyboard',
        stockQuantity: 10,
        reservedQuantity: 0,
        isActive: true,
      });

      await service.releaseReservation('order-1001', 'Reservation expired', 'EXPIRED');

      expect(reservationModel.findOneAndUpdate).toHaveBeenCalledWith(
        { orderId: 'order-1001', status: 'RESERVED' },
        { $set: { status: 'EXPIRED' } },
        { new: true },
      );

      expect(productModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: 'prod-1' },
        { $inc: { reservedQuantity: -2 } },
        { new: true },
      );
      expect(catalogCacheService.invalidateProduct).toHaveBeenCalledWith(
        'prod-1',
        'mechanical-keyboard',
      );
      expect(expiryQueue.cancelExpiry).not.toHaveBeenCalled();

      expect(rabbitMqService.publish).toHaveBeenCalledTimes(1);
      const [routingKey, publishedPayload] = rabbitMqService.publish.mock.calls[0] ?? [];
      expect(routingKey).toBe(ROUTING_KEYS.STOCK_RELEASED);
      const typedPayload = publishedPayload as StockReleasedPayload;
      expect(typedPayload.orderId).toBe('order-1001');
      expect(typedPayload.reservationId).toBe('res-500');
      expect(typedPayload.reason).toBe('Reservation expired');
    });

    it('is idempotent when no active RESERVED reservation exists', async () => {
      reservationModel.findOneAndUpdate.mockResolvedValueOnce(null);

      await service.releaseReservation('order-1001', 'Order cancelled');

      expect(productModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(catalogCacheService.invalidateProduct).not.toHaveBeenCalled();
      expect(expiryQueue.cancelExpiry).not.toHaveBeenCalled();
      expect(rabbitMqService.publish).not.toHaveBeenCalled();
    });
  });
});
