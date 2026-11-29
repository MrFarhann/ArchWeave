import { signToken } from '../../shared/token.js';
export function login(user: string): string {
  return signToken(user);
}
