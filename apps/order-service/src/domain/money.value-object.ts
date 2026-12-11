const CURRENCY_REGEX = /^[A-Z]{3}$/;

export class Money {
  readonly amountCents: number;
  readonly currency: string;

  constructor(amountCents: number, currency = 'USD') {
    if (!Number.isInteger(amountCents) || amountCents < 0) {
      throw new Error(
        `Money amountCents must be a non-negative integer, received: ${String(amountCents)}`,
      );
    }

    if (!CURRENCY_REGEX.test(currency)) {
      throw new Error(
        `Money currency must be a 3-letter uppercase ISO code, received: "${currency}"`,
      );
    }

    this.amountCents = amountCents;
    this.currency = currency;
    Object.freeze(this);
  }

  static of(amountCents: number, currency = 'USD'): Money {
    return new Money(amountCents, currency);
  }

  static sum(items: readonly Money[], currency = 'USD'): Money {
    return items.reduce(
      (total, item) => total.add(item),
      new Money(0, currency),
    );
  }

  add(other: Money): Money {
    if (this.currency !== other.currency) {
      throw new Error(
        `Cannot add Money with mismatched currencies: ${this.currency} vs ${other.currency}`,
      );
    }

    return new Money(this.amountCents + other.amountCents, this.currency);
  }

  multiply(quantity: number): Money {
    if (!Number.isInteger(quantity) || quantity < 0) {
      throw new Error(
        `Money multiplier must be a non-negative integer, received: ${String(quantity)}`,
      );
    }

    return new Money(this.amountCents * quantity, this.currency);
  }

  equals(other: Money): boolean {
    return (
      this.amountCents === other.amountCents && this.currency === other.currency
    );
  }
}
