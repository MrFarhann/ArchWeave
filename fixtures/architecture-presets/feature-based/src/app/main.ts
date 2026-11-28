import { formatPrice } from '../shared/index.js';
import { loginUser } from '../features/auth/index.js';

export function startApp(): string {
  return `${loginUser()}:${formatPrice(10)}`;
}
