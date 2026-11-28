import type { Customer } from '@domain/customer.js';
import { greet } from './greeting.js';
import './missing.js';

export function welcome(customer: Customer): string {
  return greet(customer.name);
}

export async function loadReport() {
  return import('./report.js');
}
