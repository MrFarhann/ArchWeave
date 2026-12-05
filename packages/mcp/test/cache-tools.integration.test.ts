import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createWorkspace(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-mcp-cache-'));
  tempDirs.push(root);
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({
      name: 'mcp-cache-sample',
      version: '1.0.0',
      type: 'module',
    }),
    'utf8',
  );
  writeFileSync(
    path.join(root, 'archweave.config.json'),
    JSON.stringify({
      schemaVersion: 1,
      rules: { 'no-unresolved-imports': 'error' },
    }),
    'utf8',
  );
  writeFileSync(
    path.join(root, 'src', 'leaf.ts'),
    'export function leafValue(): number { return 42; }\n',
    'utf8',
  );
  writeFileSync(
    path.join(root, 'src', 'index.ts'),
    "import { leafValue } from './leaf.js';\nexport const answer = leafValue();\n",
    'utf8',
  );
  return root;
}

async function withMcpClient<T>(
  root: string,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client({
    name: 'archweave-cache-mcp-test',
    version: '1.0.0',
  });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.resolve('packages/mcp/dist/stdio.js'), root],
    stderr: 'pipe',
  });
  try {
    await client.connect(transport);
    return await fn(client);
  } finally {
    await client.close();
  }
}

describe('MCP persistent cache integration and status tools', () => {
  it('registers read-only get_index_status and get_cache_status alongside existing tools without cache mutation tools', async () => {
    const root = createWorkspace();

    await withMcpClient(root, async (client) => {
      const listed = await client.listTools();
      const names = listed.tools.map((t) => t.name);

      expect(names).toContain('get_project_overview');
      expect(names).toContain('refresh_project');
      expect(names).toContain('get_index_status');
      expect(names).toContain('get_cache_status');
      expect(names).not.toContain('clear_cache');
      expect(names).not.toContain('delete_cache');

      for (const tool of listed.tools) {
        expect(tool.annotations?.readOnlyHint).toBe(true);
      }

      // Calling read-only status tools before any analysis must NOT create .archweave/cache
      const initialCacheStatus = await client.callTool({
        name: 'get_cache_status',
        arguments: {},
      });
      expect(initialCacheStatus.structuredContent).toMatchObject({
        cache: {
          cacheDirectory: '.archweave/cache',
          exists: false,
          valid: false,
          status: 'miss',
          hit: false,
          compatible: false,
          generationCount: 0,
        },
      });
      expect(existsSync(path.join(root, '.archweave', 'cache'))).toBe(false);

      const initialIndexStatus = await client.callTool({
        name: 'get_index_status',
        arguments: {},
      });
      expect(initialIndexStatus.structuredContent).toMatchObject({
        index: {
          exists: false,
          valid: false,
          status: 'miss',
          hit: false,
          compatible: false,
          trustModel: 'recompute-semantic-and-architecture',
        },
      });
      expect(existsSync(path.join(root, '.archweave', 'cache'))).toBe(false);

      // Analysis execution (get_project_overview) populates cache on disk
      const overview = await client.callTool({
        name: 'get_project_overview',
        arguments: {},
      });
      expect(overview.structuredContent).toMatchObject({
        analysis: {
          complete: true,
          cache: {
            status: 'miss',
            hit: false,
          },
        },
      });
      expect(
        existsSync(path.join(root, '.archweave', 'cache', 'metadata.json')),
      ).toBe(true);

      const readyCacheStatus = await client.callTool({
        name: 'get_cache_status',
        arguments: {},
      });
      expect(readyCacheStatus.structuredContent).toMatchObject({
        cache: {
          exists: true,
          valid: true,
          status: 'hit',
          hit: true,
          compatible: true,
          generationCount: 1,
          trustModel: 'recompute-semantic-and-architecture',
        },
      });

      const readyIndexStatus = await client.callTool({
        name: 'get_index_status',
        arguments: {},
      });
      expect(readyIndexStatus.structuredContent).toMatchObject({
        index: {
          exists: true,
          valid: true,
          status: 'hit',
          hit: true,
          compatible: true,
          metrics: { files: 2 },
        },
      });
    });

    // Separate MCP process immediately reuses persisted cache records
    await withMcpClient(root, async (client2) => {
      const overview2 = await client2.callTool({
        name: 'get_project_overview',
        arguments: {},
      });
      expect(overview2.structuredContent).toMatchObject({
        analysis: {
          complete: true,
          cache: {
            status: 'hit',
            hit: true,
            compatible: true,
          },
        },
      });
    });

    // Source modification makes read-only get_index_status report partial-hit without mutating disk cache
    const metaBeforeEdit = readFileSync(
      path.join(root, '.archweave', 'cache', 'metadata.json'),
      'utf8',
    );
    writeFileSync(
      path.join(root, 'src', 'leaf.ts'),
      'export function leafValue(): number { return 99; }\n',
      'utf8',
    );
    await withMcpClient(root, async (client3) => {
      const staleIndex = await client3.callTool({
        name: 'get_index_status',
        arguments: {},
      });
      expect(staleIndex.structuredContent).toMatchObject({
        index: {
          exists: true,
          valid: true,
          status: 'partial-hit',
          hit: true,
          compatible: true,
        },
      });
      expect(
        readFileSync(
          path.join(root, '.archweave', 'cache', 'metadata.json'),
          'utf8',
        ),
      ).toBe(metaBeforeEdit);

      // Corrupt metadata detection + safe error redaction on malformed config
      writeFileSync(
        path.join(root, '.archweave', 'cache', 'metadata.json'),
        '{corrupt',
        'utf8',
      );
      const corruptCache = await client3.callTool({
        name: 'get_cache_status',
        arguments: {},
      });
      expect(corruptCache.structuredContent).toMatchObject({
        cache: {
          exists: true,
          valid: false,
          status: 'corrupted',
          hit: false,
          compatible: false,
        },
      });

      writeFileSync(
        path.join(root, 'archweave.config.json'),
        '{ "secret_token_text": ',
        'utf8',
      );
      const redactedErr = await client3.callTool({
        name: 'get_cache_status',
        arguments: {},
      });
      expect(redactedErr.isError).toBe(true);
      expect(JSON.stringify(redactedErr)).not.toContain('secret_token_text');
    });
  }, 30_000);
});
