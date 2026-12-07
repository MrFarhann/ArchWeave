#!/usr/bin/env node
import { resolve } from 'node:path';
import { serveMcpStdio, type McpToolProfile } from './index.js';

const args = process.argv.slice(2);
let directory = '.';
let toolProfile: McpToolProfile = 'all';
for (let index = 0; index < args.length; index++) {
  const arg = args[index];
  if (arg === '--tool-profile') {
    const value = args[++index];
    if (value !== 'all' && value !== 'core') {
      console.error('tool-profile must be all or core');
      process.exit(2);
    }
    toolProfile = value;
  } else if (arg && !arg.startsWith('-')) {
    directory = arg;
  }
}

serveMcpStdio(resolve(directory), { toolProfile }).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
});
