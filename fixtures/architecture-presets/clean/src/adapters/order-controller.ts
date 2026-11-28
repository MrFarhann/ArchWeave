import { createOrder } from '../use-cases/create-order.js';

export function handleCreateOrder(id: string) {
  return createOrder(id);
}
