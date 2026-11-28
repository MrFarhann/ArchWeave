import { greet } from './greeting.js';

export function title(): string {
  return greet ? 'Hello' : 'Welcome';
}
