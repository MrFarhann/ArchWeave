#!/usr/bin/env node
import { resolve } from 'node:path';
import { serveMcpStdio } from './index.js';

serveMcpStdio(resolve(process.argv[2] ?? '.')).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
});
