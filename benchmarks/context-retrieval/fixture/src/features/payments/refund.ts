import { formatMoney } from '../../shared/money.js';
export function refundPayment(amount: number): string {
  return formatMoney(amount);
}
