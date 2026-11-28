import type { ProjectAnalysis } from '../analysis-service.js';
import { DirectedGraph, type GraphSnapshot } from './index.js';

/** Build an evidence-backed graph from a workspace analysis, without inventing runtime calls. */
export function buildWorkspaceGraph(analysis: ProjectAnalysis): GraphSnapshot {
  const graph = new DirectedGraph();
  const workspace = graph.addNode('workspace', '.');
  const packages = new Map(
    analysis.workspace.packages.map((pkg) => [
      pkg.path,
      graph.addNode('package', pkg.path),
    ]),
  );
  const files = new Map(
    analysis.files.map((file) => [file, graph.addNode('file', file)]),
  );
  const symbols = new Map<string, string>();
  const symbolsById = new Map<string, string>();
  const symbolsByName = new Map<string, typeof analysis.symbols>();
  const contains = (from: string, to: string, origin: string) =>
    graph.addEdge({
      from,
      to,
      kind: 'contains',
      origin,
      resolution: 'resolved',
      dependencyKind: 'unknown',
    });
  for (const pkg of analysis.workspace.packages) {
    const node = packages.get(pkg.path);
    if (!node) continue;
    contains(workspace.id, node.id, `workspace:${pkg.path}`);
    for (const dependency of pkg.dependencies) {
      const target = packages.get(dependency.targetPath);
      if (!target) continue;
      graph.addEdge({
        from: node.id,
        to: target.id,
        kind: 'depends-on',
        origin: `manifest:${JSON.stringify([pkg.path, dependency.section, dependency.name, dependency.specifier, dependency.evidence])}`,
        resolution:
          dependency.evidence === 'name-match' ? 'unresolved' : 'resolved',
        dependencyKind: 'unknown',
      });
    }
  }
  for (const [file, node] of files) {
    const owner = [...packages.entries()]
      .filter(([key]) => key === '.' || file.startsWith(`${key}/`))
      .sort(([a], [b]) => b.length - a.length)[0]?.[1];
    contains(owner?.id ?? workspace.id, node.id, `discovery:${file}`);
  }
  // Static imports and exports prove ES module syntax. A require call or
  // dynamic import alone does not prove a file's module mode.
  const moduleFiles = new Set([
    ...analysis.edges
      .filter((edge) =>
        ['import', 'type-import', 're-export', 'type-re-export'].includes(
          edge.kind,
        ),
      )
      .map((edge) => edge.from),
    ...analysis.exports.map((item) => item.file),
  ]);
  for (const file of moduleFiles) {
    const source = files.get(file);
    if (!source) continue;
    const module = graph.addNode('module', file);
    contains(source.id, module.id, `module-syntax:${file}`);
  }
  for (const symbol of analysis.symbols) {
    const file = files.get(symbol.file);
    if (!file) continue;
    const node = graph.addNode(
      'symbol',
      JSON.stringify([
        symbol.file,
        symbol.kind,
        symbol.name,
        symbol.line,
        symbol.column,
      ]),
    );
    symbols.set(
      JSON.stringify([symbol.file, symbol.name, symbol.line, symbol.column]),
      node.id,
    );
    symbolsById.set(symbol.id, node.id);
    const nameKey = JSON.stringify([symbol.file, symbol.name]);
    const matches = symbolsByName.get(nameKey) ?? [];
    matches.push(symbol);
    symbolsByName.set(nameKey, matches);
    contains(
      file.id,
      node.id,
      `source:${symbol.file}:${symbol.line}:${symbol.column}`,
    );
  }
  // Direct declaration exports carry the declaration name's location. Other
  // forms need a resolved symbol ID to disambiguate scope and aliases safely.
  for (const item of analysis.exports) {
    if (item.kind !== 'named' || !item.localName || item.specifier) continue;
    const from = files.get(item.file);
    const candidates =
      symbolsByName.get(JSON.stringify([item.file, item.localName])) ?? [];
    if (candidates.length !== 1) continue;
    const [candidate] = candidates;
    if (candidate.line !== item.line || candidate.column !== item.column)
      continue;
    const to = symbolsById.get(candidate.id);
    if (!from || !to) continue;
    graph.addEdge({
      from: from.id,
      to,
      kind: 'exports',
      origin: `source:${JSON.stringify([item.file, item.line, item.column, item.name])}`,
      resolution: 'resolved',
      dependencyKind: item.typeOnly ? 'type' : 'runtime',
    });
  }
  // Use a proven enclosing symbol where available; otherwise use the source file.
  for (const reference of analysis.references) {
    const from =
      (reference.sourceId ? symbolsById.get(reference.sourceId) : undefined) ??
      files.get(reference.file)?.id;
    const target = reference.target;
    const to =
      symbolsById.get(target.id) ??
      symbols.get(
        JSON.stringify([target.file, target.name, target.line, target.column]),
      );
    if (!from || !to) continue;
    graph.addEdge({
      from,
      to,
      kind:
        reference.kind === 'reference'
          ? 'references'
          : reference.kind === 'call'
            ? 'calls'
            : reference.kind,
      origin: `source:${JSON.stringify([reference.file, reference.line, reference.column])}`,
      resolution: 'resolved',
      dependencyKind: reference.kind === 'call' ? 'runtime' : 'unknown',
    });
  }
  for (const edge of analysis.edges) {
    const from = files.get(edge.from);
    if (!from) continue;
    const to = edge.to
      ? files.get(edge.to)
      : edge.resolution === 'external'
        ? graph.addNode('external-dependency', edge.specifier)
        : undefined;
    if (!to) continue;
    graph.addEdge({
      from: from.id,
      to: to.id,
      kind:
        edge.kind === 're-export' || edge.kind === 'type-re-export'
          ? 're-exports'
          : 'imports',
      origin: `source:${JSON.stringify([edge.from, edge.line, edge.column, edge.specifier, edge.kind, edge.workspaceEvidence ?? null])}`,
      resolution: edge.resolution,
      dependencyKind:
        edge.kind === 'type-import' || edge.kind === 'type-re-export'
          ? 'type'
          : 'runtime',
    });
  }
  return graph.serialize();
}
