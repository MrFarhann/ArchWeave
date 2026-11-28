import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyzeWorkspace } from '../src/analysis-service.js';
import { buildWorkspaceGraph } from '../src/graph/build.js';
import { DirectedGraph } from '../src/graph/index.js';

describe('workspace graph integration', () => {
  it('creates module nodes only for observed static import or export syntax', async () => {
    const analysis = await analyzeWorkspace(resolve('fixtures/typescript'));
    const graph = DirectedGraph.deserialize(buildWorkspaceGraph(analysis));
    const source = graph
      .nodes()
      .find((node) => node.kind === 'file' && node.key === 'src/index.ts');
    const module = graph
      .nodes()
      .find((node) => node.kind === 'module' && node.key === 'src/index.ts');
    expect(source).toBeDefined();
    expect(module).toBeDefined();
    expect(graph.edges()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          from: source?.id,
          to: module?.id,
          kind: 'contains',
          dependencyKind: 'unknown',
          origin: 'module-syntax:src/index.ts',
        }),
      ]),
    );
    const script = await analyzeWorkspace(resolve('fixtures/javascript'));
    const scriptGraph = DirectedGraph.deserialize(buildWorkspaceGraph(script));
    expect(scriptGraph.nodes().some((node) => node.kind === 'module')).toBe(
      false,
    );
  });
  it('separates resolved file imports from manifest declarations and avoids unproven links', async () => {
    const analysis = await analyzeWorkspace(resolve('fixtures/monorepo'));
    const graph = DirectedGraph.deserialize(buildWorkspaceGraph(analysis));
    const lookup = (kind: string, key: string) =>
      graph.nodes().find((node) => node.kind === kind && node.key === key)?.id;
    const source = lookup('file', 'apps/storefront/src/page.ts');
    const target = lookup('file', 'packages/shared/src/index.ts');
    const app = lookup('package', 'apps/storefront');
    const shared = lookup('package', 'packages/shared');
    const ui = lookup('package', 'packages/ui');
    expect(source).toBeDefined();
    expect(target).toBeDefined();
    expect(graph.edges()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          from: source,
          to: target,
          kind: 'imports',
          resolution: 'resolved',
        }),
        expect.objectContaining({
          from: app,
          to: shared,
          kind: 'depends-on',
          dependencyKind: 'unknown',
          resolution: 'resolved',
        }),
        expect.objectContaining({
          from: app,
          to: ui,
          kind: 'depends-on',
          dependencyKind: 'unknown',
          resolution: 'unresolved',
        }),
      ]),
    );
    expect(
      graph
        .edges()
        .some(
          (edge) =>
            edge.from === source &&
            edge.to === lookup('file', 'packages/ui/src/index.ts') &&
            edge.kind === 'imports',
        ),
    ).toBe(false);
    expect(graph.nodes().some((node) => node.kind === 'symbol')).toBe(true);
  });

  it('records resolvable semantic references with a known source and target', async () => {
    const analysis = await analyzeWorkspace(resolve('fixtures/typescript'));
    const graph = DirectedGraph.deserialize(buildWorkspaceGraph(analysis));
    const byId = new Map(graph.nodes().map((node) => [node.id, node]));
    const references = graph
      .edges()
      .filter((edge) => edge.kind === 'calls' || edge.kind === 'references');
    expect(references.length).toBeGreaterThan(0);
    for (const reference of references) {
      expect(['file', 'symbol']).toContain(byId.get(reference.from)?.kind);
      expect(byId.get(reference.to)?.kind).toBe('symbol');
      expect(reference.origin).toContain('source:');
    }
  });

  it('links confirmed local declarations as exports and does not guess ambiguous or re-exported symbols', async () => {
    const analysis = await analyzeWorkspace(resolve('fixtures/typescript'));
    const graph = DirectedGraph.deserialize(buildWorkspaceGraph(analysis));
    const nodes = graph.nodes();
    const symbol = analysis.symbols.find((item) => item.name === 'welcome');
    const customer = analysis.symbols.find((item) => item.name === 'Customer');
    expect(symbol).toBeDefined();
    expect(customer).toBeDefined();
    const targetFor = (file: string, name: string) =>
      nodes.find(
        (node) =>
          node.kind === 'symbol' &&
          JSON.parse(node.key)[0] === file &&
          JSON.parse(node.key)[2] === name,
      )?.id;
    expect(graph.edges()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'exports',
          to: targetFor('src/index.ts', 'welcome'),
          dependencyKind: 'runtime',
          resolution: 'resolved',
        }),
        expect.objectContaining({
          kind: 'exports',
          to: targetFor('src/domain/customer.ts', 'Customer'),
          dependencyKind: 'type',
          resolution: 'resolved',
        }),
      ]),
    );
    if (!symbol) throw new Error('Expected fixture symbol');
    const modified = {
      ...analysis,
      symbols: [
        ...analysis.symbols,
        { ...symbol, id: `${symbol.id}-other`, line: symbol.line + 20 },
      ],
      exports: [
        ...analysis.exports,
        {
          file: symbol.file,
          name: 'reexported',
          localName: symbol.name,
          kind: 're-export' as const,
          specifier: './other.js',
          typeOnly: false,
          line: symbol.line,
          column: symbol.column,
        },
      ],
    };
    const ambiguous = DirectedGraph.deserialize(buildWorkspaceGraph(modified));
    expect(
      ambiguous
        .edges()
        .some(
          (edge) =>
            edge.kind === 'exports' &&
            edge.to === targetFor('src/index.ts', 'welcome'),
        ),
    ).toBe(false);
    const reexportOnly = DirectedGraph.deserialize(
      buildWorkspaceGraph({
        ...analysis,
        exports: [
          ...analysis.exports.filter((item) => item.localName !== symbol.name),
          {
            file: symbol.file,
            name: 'reexported',
            localName: symbol.name,
            kind: 're-export' as const,
            specifier: './other.js',
            typeOnly: false,
            line: symbol.line,
            column: symbol.column,
          },
        ],
      }),
    );
    expect(
      reexportOnly
        .edges()
        .some(
          (edge) =>
            edge.kind === 'exports' &&
            edge.to === targetFor('src/index.ts', 'welcome'),
        ),
    ).toBe(false);
  });
});
