import { title } from './title.js';

export function greet(name: string): string {
  return `${title()} ${name}`;
}
