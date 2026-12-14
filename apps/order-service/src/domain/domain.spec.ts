import { BadRequestException } from '@nestjs/common';
import { Money } from './money.value-object';
import {
  assertValidOrderTransition,
  canTransitionOrderStatus,
  isCancellableByCustomer,
  ORDER_STATUSES,
  type OrderStatusType,
} from './order-state-machine';

describe('Money value object', () => {
  it('constructs valid Money with integer cents and 3-letter uppercase currency', () => {
    const m = new Money(1999, 'USD');
    expect(m.amountCents).toBe(1999);
    expect(m.currency).toBe('USD');
  });

  it('allows zero cents', () => {
    const zero = Money.of(0, 'EUR');
    expect(zero.amountCents).toBe(0);
    expect(zero.currency).toBe('EUR');
  });

  it('rejects negative cents', () => {
    expect(() => new Money(-1, 'USD')).toThrow();
  });

  it('rejects non-integer (float / NaN) cents', () => {
    expect(() => new Money(12.5, 'USD')).toThrow();
    expect(() => new Money(Number.NaN, 'USD')).toThrow();
  });

  it('rejects invalid currency codes', () => {
    expect(() => new Money(100, 'usd')).toThrow();
    expect(() => new Money(100, 'US')).toThrow();
    expect(() => new Money(100, 'USDD')).toThrow();
    expect(() => new Money(100, '123')).toThrow();
  });

  it('adds two Money values with the same currency', () => {
    const result = new Money(1500, 'USD').add(new Money(499, 'USD'));
    expect(result.equals(new Money(1999, 'USD'))).toBe(true);
  });

  it('throws when adding Money with mismatched currencies', () => {
    expect(() => new Money(1000, 'USD').add(new Money(500, 'EUR'))).toThrow();
  });

  it('multiplies Money by a non-negative integer quantity', () => {
    const unit = new Money(2500, 'USD');
    expect(unit.multiply(3).equals(new Money(7500, 'USD'))).toBe(true);
    expect(unit.multiply(0).equals(new Money(0, 'USD'))).toBe(true);
  });

  it('throws when multiplying by negative or non-integer quantity', () => {
    const unit = new Money(1000, 'USD');
    expect(() => unit.multiply(-2)).toThrow();
    expect(() => unit.multiply(1.5)).toThrow();
  });

  it('sums an array of Money values and handles empty arrays', () => {
    const emptySum = Money.sum([], 'GBP');
    expect(emptySum.equals(new Money(0, 'GBP'))).toBe(true);

    const total = Money.sum(
      [new Money(1000, 'USD'), new Money(2500, 'USD'), new Money(500, 'USD')],
      'USD',
    );
    expect(total.equals(new Money(4000, 'USD'))).toBe(true);
  });

  it('throws when summing Money values with mismatched currencies', () => {
    expect(() =>
      Money.sum([new Money(1000, 'USD'), new Money(500, 'EUR')], 'USD'),
    ).toThrow();
  });
});

describe('OrderStateMachine', () => {
  const allStatuses: OrderStatusType[] = Object.values(ORDER_STATUSES);

  const expectedAllowed: Record<OrderStatusType, OrderStatusType[]> = {
    PENDING: ['STOCK_RESERVED', 'CANCELLED', 'FAILED'],
    STOCK_RESERVED: ['PAID', 'CANCELLED', 'FAILED'],
    PAID: ['SHIPPED', 'CANCELLED'],
    SHIPPED: ['DELIVERED'],
    DELIVERED: [],
    CANCELLED: [],
    FAILED: [],
  };

  it('permits only the defined transitions for every status pair', () => {
    for (const from of allStatuses) {
      for (const to of allStatuses) {
        const shouldBeAllowed = expectedAllowed[from].includes(to);
        expect(canTransitionOrderStatus(from, to)).toBe(shouldBeAllowed);

        if (shouldBeAllowed) {
          expect(() => assertValidOrderTransition(from, to)).not.toThrow();
        } else {
          expect(() => assertValidOrderTransition(from, to)).toThrow(
            BadRequestException,
          );
        }
      }
    }
  });

  it('identifies customer-cancellable statuses accurately', () => {
    expect(isCancellableByCustomer(ORDER_STATUSES.PENDING)).toBe(true);
    expect(isCancellableByCustomer(ORDER_STATUSES.STOCK_RESERVED)).toBe(true);
    expect(isCancellableByCustomer(ORDER_STATUSES.PAID)).toBe(false);
    expect(isCancellableByCustomer(ORDER_STATUSES.SHIPPED)).toBe(false);
    expect(isCancellableByCustomer(ORDER_STATUSES.DELIVERED)).toBe(false);
    expect(isCancellableByCustomer(ORDER_STATUSES.CANCELLED)).toBe(false);
    expect(isCancellableByCustomer(ORDER_STATUSES.FAILED)).toBe(false);
  });
});
