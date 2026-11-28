import { describe, expect, it } from 'vitest';
import { DirectedGraph } from '../src/graph/index.js';

function fixture() {
  const graph = new DirectedGraph();
  const a = graph.addNode('file', 'a.ts');
  const b = graph.addNode('file', 'b.ts');
  const c = graph.addNode('file', 'c.ts');
  const d = graph.addNode('file', 'd.ts');
  const isolated = graph.addNode('file', 'isolated.ts');
  const add = (from: string, to: string, dependencyKind: 'runtime' | 'type') =>
    graph.addEdge({
      from,
      to,
      kind: 'imports',
      origin: `${from}:${to}`,
      resolution: 'resolved',
      dependencyKind,
    });
  add(a.id, b.id, 'runtime');
  add(b.id, c.id, 'type');
  add(c.id, a.id, 'runtime');
  add(a.id, d.id, 'runtime');
  add(d.id, c.id, 'runtime');
  return { graph, a, b, c, d, isolated };
}

describe('directed graph', () => {
  it('provides direct and depth-bounded transitive dependencies and dependents', () => {
    const { graph, a, b, c, d } = fixture();
    expect(
      graph
        .directDependencies(a.id)
        .map((node) => node.id)
        .sort(),
    ).toEqual([b.id, d.id].sort());
    expect(
      graph
        .dependencies(a.id, { maxDepth: 2 })
        .map((node) => node.id)
        .sort(),
    ).toEqual([b.id, c.id, d.id].sort());
    expect(
      graph
        .directDependents(c.id)
        .map((node) => node.id)
        .sort(),
    ).toEqual([b.id, d.id].sort());
    expect(graph.dependencies(a.id, { maxDepth: 0 })).toEqual([]);
    expect(() => graph.dependencies(a.id, { maxNodes: 1 })).toThrow('maxNodes');
  });

  it('explains a shortest path using actual typed edges', () => {
    const { graph, a, c, d } = fixture();
    const path = graph.shortestPath(a.id, c.id, { dependencyKind: 'runtime' });
    expect(path?.nodes.map((node) => node.id)).toEqual([a.id, d.id, c.id]);
    expect(
      path?.edges.every(
        (edge) => edge.dependencyKind === 'runtime' && edge.origin,
      ),
    ).toBe(true);
    expect(graph.shortestPath(a.id, c.id, { maxDepth: 1 })).toBeUndefined();
    expect(graph.shortestPath(a.id, a.id)?.edges).toEqual([]);
  });

  it('reconstructs paths in both directions with a single bounded traversal', () => {
    const { graph, a, b, c, d } = fixture();
    const paths = graph.pathsFrom(a.id, { dependencyKind: 'runtime' });
    const toC = paths.find((path) => path.nodes.at(-1)?.id === c.id);
    expect(toC?.nodes.map((node) => node.id)).toEqual([a.id, d.id, c.id]);
    expect(paths.map((path) => path.nodes.at(-1)?.id)).toContain(b.id);
    const incoming = graph.pathsTo(c.id, { dependencyKind: 'runtime' });
    const fromA = incoming.find((path) => path.nodes[0]?.id === a.id);
    expect(fromA?.nodes.map((node) => node.id)).toEqual([a.id, d.id, c.id]);
    expect(incoming.every((path) => path.nodes.at(-1)?.id === c.id)).toBe(true);
    expect(graph.pathsTo(c.id, { maxDepth: 0 })).toEqual([]);
    expect(() => graph.pathsFrom(a.id, { maxNodes: 1 })).toThrow('maxNodes');
  });

  it('finds cycles, strongly and weakly connected components and condensed ordering', () => {
    const { graph, a, b, c, d, isolated } = fixture();
    expect(graph.cycles()).toHaveLength(1);
    expect(
      graph
        .cycles()[0]
        .map((node) => node.id)
        .sort(),
    ).toEqual([a.id, b.id, c.id, d.id].sort());
    expect(graph.cycles({ dependencyKind: 'type' })).toEqual([]);
    expect(graph.stronglyConnectedComponents()).toHaveLength(2);
    expect(graph.connectedComponents()).toHaveLength(2);
    expect(
      graph
        .topologicalComponents()
        .flat()
        .map((node) => node.id),
    ).toContain(isolated.id);
    const self = graph.addEdge({
      from: isolated.id,
      to: isolated.id,
      kind: 'imports',
      origin: 'self',
      resolution: 'resolved',
      dependencyKind: 'type',
    });
    expect(graph.cycles({ dependencyKind: 'type' })[0][0].id).toBe(self.from);
  });

  it('forms induced subgraphs, filters edges, and round-trips versioned deterministic IDs', () => {
    const { graph, a, b, c } = fixture();
    const sub = graph.subgraph([a.id, b.id]);
    expect(sub.nodes()).toHaveLength(2);
    expect(sub.edges()).toHaveLength(1);
    expect(
      graph
        .filter(
          () => true,
          (edge) => edge.dependencyKind === 'type',
        )
        .edges(),
    ).toHaveLength(1);
    const snapshot = graph.serialize();
    expect(
      DirectedGraph.deserialize(
        JSON.parse(JSON.stringify(snapshot)),
      ).serialize(),
    ).toEqual(snapshot);
    const same = new DirectedGraph();
    expect(same.addNode('file', 'a.ts').id).toBe(a.id);
    expect(() => graph.subgraph(['unknown'])).toThrow('Unknown graph node');
    expect(() =>
      DirectedGraph.deserialize({ ...snapshot, nodes: [{ ...a, id: c.id }] }),
    ).toThrow();
  });
});
