import { FrameworkAdapterRegistry } from '@archweave/core';
import { javascriptAdapter } from './javascript.js';
import { typescriptAdapter } from './typescript.js';

export { javascriptAdapter, typescriptAdapter };

/** Creates an isolated registry of the available language adapters. */
export function createDefaultAdapterRegistry(): FrameworkAdapterRegistry {
  return new FrameworkAdapterRegistry([javascriptAdapter, typescriptAdapter]);
}
