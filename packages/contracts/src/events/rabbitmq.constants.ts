export const EXCHANGES = {
  ECOMMERCE_EVENTS: 'ecommerce.events',
  ECOMMERCE_DLX: 'ecommerce.dlx',
} as const;

export const ROUTING_KEYS = {
  USER_REGISTERED: 'user.registered',
  USER_EMAIL_VERIFICATION_REQUESTED: 'user.email_verification_requested',
  ORDER_CREATED: 'order.created',
  ORDER_CANCELLED: 'order.cancelled',
  ORDER_SHIPPED: 'order.shipped',
  STOCK_RESERVE_REQUESTED: 'inventory.stock.reserve.requested',
  STOCK_RESERVED: 'inventory.stock.reserved',
  STOCK_RESERVATION_FAILED: 'inventory.stock.reservation.failed',
  STOCK_RELEASE_REQUESTED: 'inventory.stock.release.requested',
  STOCK_RELEASED: 'inventory.stock.released',
  PAYMENT_SUCCEEDED: 'payment.succeeded',
  PAYMENT_FAILED: 'payment.failed',
} as const;

export const QUEUES = {
  NOTIFICATION_EVENTS: 'notification.events.queue',
  ORDER_EVENTS: 'order.events.queue',
  CATALOG_INVENTORY_EVENTS: 'catalog.inventory.events.queue',
  PAYMENT_EVENTS: 'payment.events.queue',
  CART_EVENTS: 'cart.events.queue',
} as const;

export const DLQ_QUEUES = {
  NOTIFICATION_EVENTS_DLQ: 'notification.events.dlq',
  ORDER_EVENTS_DLQ: 'order.events.dlq',
  CATALOG_INVENTORY_EVENTS_DLQ: 'catalog.inventory.events.dlq',
  PAYMENT_EVENTS_DLQ: 'payment.events.dlq',
  CART_EVENTS_DLQ: 'cart.events.dlq',
} as const;

export type ExchangeName = (typeof EXCHANGES)[keyof typeof EXCHANGES];
export type RoutingKey = (typeof ROUTING_KEYS)[keyof typeof ROUTING_KEYS];
export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];
export type DlqQueueName = (typeof DLQ_QUEUES)[keyof typeof DLQ_QUEUES];
