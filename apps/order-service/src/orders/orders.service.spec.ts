import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ROUTING_KEYS,
  USER_ROLES,
  type AuthenticatedUser,
} from '@ecommerce/contracts';
import { ORDER_STATUSES } from '../domain/order-state-machine';
import type {
  CartServicePort,
  CartSnapshot,
} from '../ports/cart-service.port';
import type {
  CreateOrderWithOutboxInput,
  OrderRecord,
  OrderRepositoryPort,
  TransitionOrderWithOutboxInput,
} from '../ports/order-repository.port';
import { OrdersService } from './orders.service';

const CUSTOMER_USER: AuthenticatedUser = {
  userId: 'user-1',
  email: 'jane.doe@example.com',
  role: USER_ROLES.CUSTOMER,
};

const OTHER_CUSTOMER: AuthenticatedUser = {
  userId: 'user-2',
  email: 'john.smith@example.com',
  role: USER_ROLES.CUSTOMER,
};

const ADMIN_USER: AuthenticatedUser = {
  userId: 'admin-1',
  email: 'admin@example.com',
  role: USER_ROLES.ADMIN,
};

const SHIPPING_ADDRESS = {
  fullName: 'Jane Doe',
  line1: '123 Market St',
  line2: 'Suite 400',
  city: 'San Francisco',
  state: 'CA',
  postalCode: '94105',
  country: 'US',
};

function createOrderRecord(overrides: Partial<OrderRecord> = {}): OrderRecord {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    id: 'order-1',
    orderNumber: 'ORD-20260101-ABCDEF',
    userId: CUSTOMER_USER.userId,
    status: ORDER_STATUSES.PENDING,
    totalAmountCents: 6500,
    currency: 'USD',
    shippingAddress: SHIPPING_ADDRESS,
    idempotencyKey: null,
    failureReason: null,
    carrier: null,
    trackingNumber: null,
    createdAt: now,
    updatedAt: now,
    items: [
      {
        id: 'item-1',
        orderId: 'order-1',
        productId: 'prod-1',
        sku: 'SKU-1',
        name: 'Mechanical Keyboard',
        unitPriceCents: 2500,
        quantity: 2,
        lineTotalCents: 5000,
      },
      {
        id: 'item-2',
        orderId: 'order-1',
        productId: 'prod-2',
        sku: 'SKU-2',
        name: 'USB-C Cable',
        unitPriceCents: 1500,
        quantity: 1,
        lineTotalCents: 1500,
      },
    ],
    statusHistory: [],
    ...overrides,
  };
}

function createCartSnapshot(overrides: Partial<CartSnapshot> = {}): CartSnapshot {
  return {
    userId: CUSTOMER_USER.userId,
    items: [
      {
        productId: 'prod-1',
        sku: 'SKU-1',
        name: 'Mechanical Keyboard',
        unitPriceCents: 2500,
        currency: 'USD',
        quantity: 2,
        lineTotalCents: 5000,
      },
      {
        productId: 'prod-2',
        sku: 'SKU-2',
        name: 'USB-C Cable',
        unitPriceCents: 1500,
        currency: 'USD',
        quantity: 1,
        lineTotalCents: 1500,
      },
    ],
    subtotalCents: 6500,
    totalItems: 3,
    currency: 'USD',
    stale: false,
    ...overrides,
  };
}

describe('OrdersService', () => {
  let service: OrdersService;
  let orderRepo: jest.Mocked<OrderRepositoryPort>;
  let cartClient: jest.Mocked<CartServicePort>;

  beforeEach(() => {
    orderRepo = {
      findById: jest.fn(),
      findByIdempotencyKey: jest.fn(),
      listOrders: jest.fn(),
      createOrderWithOutbox: jest.fn(),
      transitionStatusWithOutbox: jest.fn(),
    };

    cartClient = {
      getUserCart: jest.fn(),
    };

    service = new OrdersService(orderRepo, cartClient);
  });

  describe('createOrder', () => {
    it('creates an order with authoritative totals and matching ORDER_CREATED outbox event', async () => {
      const cart = createCartSnapshot();
      cartClient.getUserCart.mockResolvedValue(cart);
      orderRepo.createOrderWithOutbox.mockImplementation(
        async (input: CreateOrderWithOutboxInput) =>
          createOrderRecord({
            id: input.id ?? 'order-generated',
            orderNumber: input.orderNumber,
            totalAmountCents: input.totalAmountCents,
            currency: input.currency,
            idempotencyKey: input.idempotencyKey ?? null,
          }),
      );

      const result = await service.createOrder(
        CUSTOMER_USER,
        { shippingAddress: SHIPPING_ADDRESS },
        'idem-key-1',
        'corr-123',
      );

      expect(orderRepo.findByIdempotencyKey).toHaveBeenCalledWith('idem-key-1');
      expect(cartClient.getUserCart).toHaveBeenCalledWith(CUSTOMER_USER, 'corr-123');
      expect(orderRepo.createOrderWithOutbox).toHaveBeenCalledTimes(1);

      const callArg = orderRepo.createOrderWithOutbox.mock.calls[0]?.[0];
      expect(callArg).toBeDefined();
      expect(callArg?.id).toBeTruthy();
      expect(callArg?.orderNumber).toMatch(/^ORD-\d{8}-[0-9A-F]{6}$/);
      expect(callArg?.totalAmountCents).toBe(6500);
      expect(callArg?.currency).toBe('USD');
      expect(callArg?.idempotencyKey).toBe('idem-key-1');
      expect(callArg?.changedBy).toBe(CUSTOMER_USER.userId);
      expect(callArg?.outboxEvent).toEqual({
        aggregateType: 'Order',
        aggregateId: callArg?.id,
        eventType: ROUTING_KEYS.ORDER_CREATED,
        correlationId: 'corr-123',
        payload: {
          orderId: callArg?.id,
          userId: CUSTOMER_USER.userId,
          items: [
            {
              productId: 'prod-1',
              sku: 'SKU-1',
              name: 'Mechanical Keyboard',
              unitPriceCents: 2500,
              quantity: 2,
            },
            {
              productId: 'prod-2',
              sku: 'SKU-2',
              name: 'USB-C Cable',
              unitPriceCents: 1500,
              quantity: 1,
            },
          ],
          totalAmountCents: 6500,
          currency: 'USD',
          shippingAddress:
            '123 Market St, Suite 400, San Francisco, CA 94105, US',
        },
      });
      expect(result.id).toBe(callArg?.id);
    });

    it('returns existing order idempotently when idempotency key matches same user', async () => {
      const existing = createOrderRecord({ idempotencyKey: 'idem-repeat' });
      orderRepo.findByIdempotencyKey.mockResolvedValue(existing);

      const result = await service.createOrder(
        CUSTOMER_USER,
        { shippingAddress: SHIPPING_ADDRESS },
        'idem-repeat',
      );

      expect(result).toBe(existing);
      expect(cartClient.getUserCart).not.toHaveBeenCalled();
      expect(orderRepo.createOrderWithOutbox).not.toHaveBeenCalled();
    });

    it('throws ConflictException (409) when idempotency key belongs to another user', async () => {
      const existing = createOrderRecord({
        userId: OTHER_CUSTOMER.userId,
        idempotencyKey: 'idem-shared',
      });
      orderRepo.findByIdempotencyKey.mockResolvedValue(existing);

      await expect(
        service.createOrder(
          CUSTOMER_USER,
          { shippingAddress: SHIPPING_ADDRESS },
          'idem-shared',
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(cartClient.getUserCart).not.toHaveBeenCalled();
    });

    it('throws BadRequestException (400) when shopping cart is empty', async () => {
      cartClient.getUserCart.mockResolvedValue(
        createCartSnapshot({ items: [], subtotalCents: 0, totalItems: 0 }),
      );

      await expect(
        service.createOrder(CUSTOMER_USER, { shippingAddress: SHIPPING_ADDRESS }),
      ).rejects.toThrow(new BadRequestException('Shopping cart is empty'));

      expect(orderRepo.createOrderWithOutbox).not.toHaveBeenCalled();
    });

    it('throws ServiceUnavailableException (503) when cart prices are stale', async () => {
      cartClient.getUserCart.mockResolvedValue(createCartSnapshot({ stale: true }));

      await expect(
        service.createOrder(CUSTOMER_USER, { shippingAddress: SHIPPING_ADDRESS }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);

      expect(orderRepo.createOrderWithOutbox).not.toHaveBeenCalled();
    });
  });

  describe('listOrders and getOrderById', () => {
    it('scopes listOrders to userId for customers and allows all for admins', async () => {
      orderRepo.listOrders.mockResolvedValue({
        items: [],
        meta: {
          page: 1,
          limit: 20,
          totalItems: 0,
          totalPages: 0,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      });

      await service.listOrders(CUSTOMER_USER, { page: 2, limit: 10 });
      expect(orderRepo.listOrders).toHaveBeenCalledWith({
        userId: CUSTOMER_USER.userId,
        status: undefined,
        page: 2,
        limit: 10,
      });

      await service.listOrders(ADMIN_USER, { status: ORDER_STATUSES.PAID });
      expect(orderRepo.listOrders).toHaveBeenCalledWith({
        userId: undefined,
        status: ORDER_STATUSES.PAID,
        page: 1,
        limit: 20,
      });
    });

    it('enforces ownership on getOrderById with NotFoundException (404)', async () => {
      const order = createOrderRecord({ userId: CUSTOMER_USER.userId });
      orderRepo.findById.mockResolvedValue(order);

      await expect(
        service.getOrderById(OTHER_CUSTOMER, order.id),
      ).rejects.toBeInstanceOf(NotFoundException);

      await expect(service.getOrderById(CUSTOMER_USER, order.id)).resolves.toBe(
        order,
      );
      await expect(service.getOrderById(ADMIN_USER, order.id)).resolves.toBe(order);
    });
  });

  describe('cancelOrder', () => {
    it('cancels a PENDING order for the owner and emits ORDER_CANCELLED outbox event', async () => {
      const order = createOrderRecord({ status: ORDER_STATUSES.PENDING });
      const cancelled = createOrderRecord({ status: ORDER_STATUSES.CANCELLED });
      orderRepo.findById.mockResolvedValue(order);
      orderRepo.transitionStatusWithOutbox.mockResolvedValue(cancelled);

      const result = await service.cancelOrder(
        CUSTOMER_USER,
        order.id,
        { reason: 'Ordered by mistake' },
        'corr-cancel-1',
      );

      expect(result).toBe(cancelled);
      expect(orderRepo.transitionStatusWithOutbox).toHaveBeenCalledWith({
        orderId: order.id,
        fromStatus: ORDER_STATUSES.PENDING,
        toStatus: ORDER_STATUSES.CANCELLED,
        changedBy: CUSTOMER_USER.userId,
        reason: 'Ordered by mistake',
        outboxEvent: {
          aggregateType: 'Order',
          aggregateId: order.id,
          eventType: ROUTING_KEYS.ORDER_CANCELLED,
          correlationId: 'corr-cancel-1',
          payload: {
            orderId: order.id,
            userId: order.userId,
            reason: 'Ordered by mistake',
          },
        },
      });
    });

    it('throws BadRequestException (400) when customer tries to cancel a PAID order', async () => {
      const paidOrder = createOrderRecord({ status: ORDER_STATUSES.PAID });
      orderRepo.findById.mockResolvedValue(paidOrder);

      await expect(
        service.cancelOrder(CUSTOMER_USER, paidOrder.id, {}),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(orderRepo.transitionStatusWithOutbox).not.toHaveBeenCalled();
    });
  });

  describe('updateOrderStatus', () => {
    it('requires carrier and trackingNumber when transitioning to SHIPPED', async () => {
      const paidOrder = createOrderRecord({ status: ORDER_STATUSES.PAID });
      orderRepo.findById.mockResolvedValue(paidOrder);

      await expect(
        service.updateOrderStatus(ADMIN_USER, paidOrder.id, {
          status: ORDER_STATUSES.SHIPPED,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(orderRepo.transitionStatusWithOutbox).not.toHaveBeenCalled();
    });

    it('transitions PAID order to SHIPPED and emits ORDER_SHIPPED outbox event', async () => {
      const paidOrder = createOrderRecord({ status: ORDER_STATUSES.PAID });
      const shippedOrder = createOrderRecord({
        status: ORDER_STATUSES.SHIPPED,
        carrier: 'UPS',
        trackingNumber: '1Z999AA10123456784',
      });
      orderRepo.findById.mockResolvedValue(paidOrder);
      orderRepo.transitionStatusWithOutbox.mockResolvedValue(shippedOrder);

      const result = await service.updateOrderStatus(
        ADMIN_USER,
        paidOrder.id,
        {
          status: ORDER_STATUSES.SHIPPED,
          carrier: 'UPS',
          trackingNumber: '1Z999AA10123456784',
          reason: 'Dispatched from warehouse',
        },
        'corr-ship-1',
      );

      expect(result).toBe(shippedOrder);
      const transitionArg = orderRepo.transitionStatusWithOutbox.mock
        .calls[0]?.[0] as TransitionOrderWithOutboxInput | undefined;
      expect(transitionArg).toBeDefined();
      expect(transitionArg?.fromStatus).toBe(ORDER_STATUSES.PAID);
      expect(transitionArg?.toStatus).toBe(ORDER_STATUSES.SHIPPED);
      expect(transitionArg?.carrier).toBe('UPS');
      expect(transitionArg?.trackingNumber).toBe('1Z999AA10123456784');
      expect(transitionArg?.outboxEvent).toEqual({
        aggregateType: 'Order',
        aggregateId: paidOrder.id,
        eventType: ROUTING_KEYS.ORDER_SHIPPED,
        correlationId: 'corr-ship-1',
        payload: expect.objectContaining({
          orderId: paidOrder.id,
          userId: paidOrder.userId,
          carrier: 'UPS',
          trackingNumber: '1Z999AA10123456784',
          shippedAt: expect.any(String),
        }),
      });
    });

    it('throws ConflictException (409) when concurrent state change returns null', async () => {
      const paidOrder = createOrderRecord({ status: ORDER_STATUSES.PAID });
      orderRepo.findById.mockResolvedValue(paidOrder);
      orderRepo.transitionStatusWithOutbox.mockResolvedValue(null);

      await expect(
        service.updateOrderStatus(ADMIN_USER, paidOrder.id, {
          status: ORDER_STATUSES.SHIPPED,
          carrier: 'FedEx',
          trackingNumber: 'FX123456',
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });
});
