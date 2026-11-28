import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyzeProject } from '../src/index.js';

const typescriptFixture = resolve('fixtures/typescript');
const javascriptFixture = resolve('fixtures/javascript');

describe('project analysis integration', () => {
  it('resolves aliases and NodeNext extensions while retaining dependency evidence', async () => {
    const result = await analyzeProject(typescriptFixture);
    const alias = result.edges.find(
      (edge) => edge.specifier === '@domain/customer.js',
    );
    const relative = result.edges.find(
      (edge) => edge.specifier === './greeting.js',
    );
    const dynamic = result.edges.find(
      (edge) => edge.specifier === './report.js',
    );

    expect(alias).toBeDefined();
    expect(alias?.kind).toBe('type-import');
    expect(alias?.resolution).toBe('resolved');
    expect(alias?.to?.replaceAll('\\', '/')).toContain(
      'src/domain/customer.ts',
    );
    expect(relative?.to?.replaceAll('\\', '/')).toContain('src/greeting.ts');
    expect(dynamic?.to?.replaceAll('\\', '/')).toContain('src/report.ts');
    expect(dynamic?.kind).toBe('dynamic-import');
    expect(result.symbols.some((symbol) => symbol.name === 'Customer')).toBe(
      true,
    );
    expect(result.symbols.some((symbol) => symbol.name === 'welcome')).toBe(
      true,
    );
  });

  it('reports unresolved imports and detects the two-file cycle', async () => {
    const result = await analyzeProject(typescriptFixture);

    expect(JSON.stringify(result.diagnostics)).toContain('./missing.js');
    expect(JSON.stringify(result.cycles)).toContain('greeting.ts');
    expect(JSON.stringify(result.cycles)).toContain('title.ts');
  });

  it('recognizes statically resolvable CommonJS dependencies', async () => {
    const result = await analyzeProject(javascriptFixture);
    const dependency = result.edges.find(
      (edge) => edge.specifier === './service',
    );

    expect(dependency?.to?.replaceAll('\\', '/')).toContain('service.js');
    expect(dependency?.kind).toBe('require');
  });

  it('does not report shadowed require calls as dependency evidence', () => {
    const root = mkdtempSync(join(os.tmpdir(), 'archweave-shadow-'));
    try {
      writeFileSync(
        join(root, 'index.js'),
        "function require(name) { return name; }\nrequire('./other');",
      );
      writeFileSync(join(root, 'other.js'), 'module.exports = 1;');
      expect(analyzeProject(root).edges).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('returns stable results for repeated scans of the same inputs', async () => {
    const first = await analyzeProject(typescriptFixture);
    const second = await analyzeProject(typescriptFixture);

    expect(second).toEqual(first);
  });
});
