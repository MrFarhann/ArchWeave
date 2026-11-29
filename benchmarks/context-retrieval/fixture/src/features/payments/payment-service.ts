import { formatMoney } from '../../shared/money.js';
export function chargePayment(amount: number): string {
  return formatMoney(amount);
}
