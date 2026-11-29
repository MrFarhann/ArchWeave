import { chargePayment } from '../payments/index.js';
export function checkout(amount: number): string {
  return chargePayment(amount);
}
