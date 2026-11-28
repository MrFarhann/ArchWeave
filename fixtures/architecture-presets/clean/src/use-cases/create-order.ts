import type { Order } from '../entities/order.js';

export function createOrder(id: string): Order {
  return { id };
}
