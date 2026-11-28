import { createHash } from 'node:crypto';

export type NodeKind =
  | 'workspace'
  | 'package'
  | 'directory'
  | 'module'
  | 'file'
  | 'symbol'
  | 'function'
  | 'class'
  | 'interface'
  | 'type'
  | 'component'
  | 'hook'
  | 'service'
  | 'external-dependency';
export type RelationshipKind =
  | 'contains'
  | 'imports'
  | 'exports'
  | 're-exports'
  | 'references'
  | 'calls'
  | 'extends'
  | 'implements'
  | 'depends-on'
  | 'renders';
export type DependencyKind = 'runtime' | 'type' | 'unknown';
export type ResolutionStatus = 'resolved' | 'unresolved' | 'external';

export interface GraphNode {
  id: string;
  kind: NodeKind;
  key: string;
}
export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  kind: RelationshipKind;
  origin: string;
  resolution: ResolutionStatus;
  dependencyKind: DependencyKind;
}
export interface GraphSnapshot {
  schemaVersion: 1;
  nodes: GraphNode[];
  edges: GraphEdge[];
}
export interface TraversalOptions {
  /** Maximum edges from the start. Defaults to 100. */
  maxDepth?: number;
  /** Maximum number of reached nodes, including the start. Defaults to 10000. */
  maxNodes?: number;
  dependencyKind?: DependencyKind;
  relationshipKinds?: readonly RelationshipKind[];
}
export interface GraphPath {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

const nodeKinds = new Set<NodeKind>([
  'workspace',
  'package',
  'directory',
  'module',
  'file',
  'symbol',
  'function',
  'class',
  'interface',
  'type',
  'component',
  'hook',
  'service',
  'external-dependency',
]);
const relationshipKinds = new Set<RelationshipKind>([
  'contains',
  'imports',
  'exports',
  're-exports',
  'references',
  'calls',
  'extends',
  'implements',
  'depends-on',
  'renders',
]);
const digest = (parts: readonly string[]): string =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const byId = <T extends { id: string }>(a: T, b: T): number =>
  a.id.localeCompare(b.id, 'en');
const nodeId = (kind: NodeKind, key: string): string =>
  `node:${digest([kind, key])}`;
const edgeId = (edge: Omit<GraphEdge, 'id'>): string =>
  `edge:${digest([edge.from, edge.to, edge.kind, edge.origin, edge.resolution, edge.dependencyKind])}`;
function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Invalid graph state');
  return value;
}

/** A deterministic, in-memory graph. Edges always point from dependent to dependency. */
export class DirectedGraph {
  private readonly nodeMap = new Map<string, GraphNode>();
  private readonly edgeMap = new Map<string, GraphEdge>();

  addNode(kind: NodeKind, key: string): GraphNode {
    if (!nodeKinds.has(kind) || typeof key !== 'string' || !key)
      throw new Error('Invalid graph node');
    const node = Object.freeze({ id: nodeId(kind, key), kind, key });
    this.nodeMap.set(node.id, node);
    return node;
  }

  addEdge(input: Omit<GraphEdge, 'id'>): GraphEdge {
    if (!this.nodeMap.has(input.from) || !this.nodeMap.has(input.to))
      throw new Error('Graph edge endpoints must exist');
    if (
      !relationshipKinds.has(input.kind) ||
      typeof input.origin !== 'string' ||
      !input.origin ||
      !['resolved', 'unresolved', 'external'].includes(input.resolution) ||
      !['runtime', 'type', 'unknown'].includes(input.dependencyKind)
    )
      throw new Error('Invalid graph edge');
    const edge = Object.freeze({ ...input, id: edgeId(input) });
    this.edgeMap.set(edge.id, edge);
    return edge;
  }

  nodes(): GraphNode[] {
    return [...this.nodeMap.values()].sort(byId);
  }
  edges(): GraphEdge[] {
    return [...this.edgeMap.values()].sort(byId);
  }
  private selectedEdges(options: TraversalOptions): GraphEdge[] {
    return this.edges().filter(
      (edge) =>
        (!options.dependencyKind ||
          edge.dependencyKind === options.dependencyKind) &&
        (!options.relationshipKinds ||
          options.relationshipKinds.includes(edge.kind)),
    );
  }
  private limits(options: TraversalOptions): { depth: number; count: number } {
    const depth = options.maxDepth ?? 100;
    const count = options.maxNodes ?? 10000;
    if (
      !Number.isSafeInteger(depth) ||
      depth < 0 ||
      !Number.isSafeInteger(count) ||
      count < 1
    )
      throw new Error(
        'Graph traversal limits must be non-negative integer depth and positive integer node count',
      );
    return { depth, count };
  }
  private walk(
    start: string,
    reverse: boolean,
    options: TraversalOptions,
  ): { ids: string[]; previous: Map<string, GraphEdge> } {
    if (!this.nodeMap.has(start))
      throw new Error(`Unknown graph node: ${start}`);
    const { depth, count } = this.limits(options);
    const adjacent = new Map<string, GraphEdge[]>();
    for (const edge of this.selectedEdges(options)) {
      const key = reverse ? edge.to : edge.from;
      const list = adjacent.get(key) ?? [];
      list.push(edge);
      adjacent.set(key, list);
    }
    const ids = [start];
    const depths = [0];
    const seen = new Set(ids);
    const previous = new Map<string, GraphEdge>();
    for (let i = 0; i < ids.length; i++) {
      if (depths[i] >= depth) continue;
      for (const edge of adjacent.get(ids[i]) ?? []) {
        const next = reverse ? edge.from : edge.to;
        if (seen.has(next)) continue;
        if (seen.size >= count)
          throw new Error('Graph traversal exceeded maxNodes');
        seen.add(next);
        ids.push(next);
        depths.push(depths[i] + 1);
        previous.set(next, edge);
      }
    }
    return { ids, previous };
  }
  dependencies(id: string, options: TraversalOptions = {}): GraphNode[] {
    return this.walk(id, false, options)
      .ids.slice(1)
      .map((node) => required(this.nodeMap.get(node)));
  }
  dependents(id: string, options: TraversalOptions = {}): GraphNode[] {
    return this.walk(id, true, options)
      .ids.slice(1)
      .map((node) => required(this.nodeMap.get(node)));
  }
  directDependencies(id: string, options: TraversalOptions = {}): GraphNode[] {
    return this.dependencies(id, { ...options, maxDepth: 1 });
  }
  directDependents(id: string, options: TraversalOptions = {}): GraphNode[] {
    return this.dependents(id, { ...options, maxDepth: 1 });
  }
  shortestPath(
    from: string,
    to: string,
    options: TraversalOptions = {},
  ): GraphPath | undefined {
    if (!this.nodeMap.has(to)) throw new Error(`Unknown graph node: ${to}`);
    const { ids, previous } = this.walk(from, false, options);
    if (!ids.includes(to)) return undefined;
    const path: GraphEdge[] = [];
    for (let current = to; current !== from; ) {
      const edge = previous.get(current);
      if (!edge) throw new Error('Invalid graph traversal state');
      path.push(edge);
      current = edge.from;
    }
    path.reverse();
    return {
      nodes: [
        required(this.nodeMap.get(from)),
        ...path.map((edge) => required(this.nodeMap.get(edge.to))),
      ],
      edges: path,
    };
  }
  /** Shortest source-to-target paths found by one bounded breadth-first traversal. */
  pathsFrom(start: string, options: TraversalOptions = {}): GraphPath[] {
    const { ids, previous } = this.walk(start, false, options);
    return ids.slice(1).map((id) => {
      const path: GraphEdge[] = [];
      for (let current = id; current !== start; ) {
        const edge = required(previous.get(current));
        path.push(edge);
        current = edge.from;
      }
      path.reverse();
      return {
        nodes: [
          required(this.nodeMap.get(start)),
          ...path.map((edge) => required(this.nodeMap.get(edge.to))),
        ],
        edges: path,
      };
    });
  }
  /** Shortest paths from each dependent to the target, using one reverse traversal. */
  pathsTo(target: string, options: TraversalOptions = {}): GraphPath[] {
    const { ids, previous } = this.walk(target, true, options);
    return ids.slice(1).map((id) => {
      const path: GraphEdge[] = [];
      for (let current = id; current !== target; ) {
        const edge = required(previous.get(current));
        path.push(edge);
        current = edge.to;
      }
      return {
        nodes: [
          required(this.nodeMap.get(id)),
          ...path.map((edge) => required(this.nodeMap.get(edge.to))),
        ],
        edges: path,
      };
    });
  }
  /** Induced graph restricted to selected nodes and edges. */
  filter(
    nodePredicate: (node: GraphNode) => boolean,
    edgePredicate: (edge: GraphEdge) => boolean = () => true,
  ): DirectedGraph {
    const graph = new DirectedGraph();
    for (const node of this.nodes())
      if (nodePredicate(node)) graph.addNode(node.kind, node.key);
    for (const edge of this.edges())
      if (
        graph.nodeMap.has(edge.from) &&
        graph.nodeMap.has(edge.to) &&
        edgePredicate(edge)
      )
        graph.addEdge(edge);
    return graph;
  }
  subgraph(ids: readonly string[]): DirectedGraph {
    const selected = new Set(ids);
    for (const id of selected)
      if (!this.nodeMap.has(id)) throw new Error(`Unknown graph node: ${id}`);
    return this.filter((node) => selected.has(node.id));
  }
  /** Iterative Kosaraju traversal avoids recursion limits on deep graphs. */
  stronglyConnectedComponents(options: TraversalOptions = {}): GraphNode[][] {
    const { count } = this.limits(options);
    if (this.nodeMap.size > count)
      throw new Error('Graph traversal exceeded maxNodes');
    const forward = new Map(
      this.nodes().map((node) => [node.id, [] as string[]]),
    );
    const reverse = new Map(
      this.nodes().map((node) => [node.id, [] as string[]]),
    );
    for (const edge of this.selectedEdges(options)) {
      required(forward.get(edge.from)).push(edge.to);
      required(reverse.get(edge.to)).push(edge.from);
    }
    for (const list of [...forward.values(), ...reverse.values()]) list.sort();
    const seen = new Set<string>();
    const order: string[] = [];
    for (const id of forward.keys()) {
      if (seen.has(id)) continue;
      seen.add(id);
      const stack: Array<[string, number]> = [[id, 0]];
      while (stack.length) {
        const current = stack[stack.length - 1];
        const next = required(forward.get(current[0]))[current[1]++];
        if (next === undefined) {
          order.push(current[0]);
          stack.pop();
        } else if (!seen.has(next)) {
          seen.add(next);
          stack.push([next, 0]);
        }
      }
    }
    seen.clear();
    const components: GraphNode[][] = [];
    for (const id of order.reverse()) {
      if (seen.has(id)) continue;
      const stack = [id];
      const component: GraphNode[] = [];
      seen.add(id);
      while (stack.length) {
        const current = required(stack.pop());
        component.push(required(this.nodeMap.get(current)));
        for (const next of required(reverse.get(current)))
          if (!seen.has(next)) {
            seen.add(next);
            stack.push(next);
          }
      }
      components.push(component.sort(byId));
    }
    return components.sort((a, b) => byId(a[0], b[0]));
  }
  cycles(options: TraversalOptions = {}): GraphNode[][] {
    const self = new Set(
      this.selectedEdges(options)
        .filter((edge) => edge.from === edge.to)
        .map((edge) => edge.from),
    );
    return this.stronglyConnectedComponents(options).filter(
      (component) => component.length > 1 || self.has(component[0].id),
    );
  }
  connectedComponents(options: TraversalOptions = {}): GraphNode[][] {
    const { count } = this.limits(options);
    if (this.nodeMap.size > count)
      throw new Error('Graph traversal exceeded maxNodes');
    const adjacent = new Map(
      this.nodes().map((node) => [node.id, [] as string[]]),
    );
    for (const edge of this.selectedEdges(options)) {
      required(adjacent.get(edge.from)).push(edge.to);
      required(adjacent.get(edge.to)).push(edge.from);
    }
    const seen = new Set<string>();
    const components: GraphNode[][] = [];
    for (const id of adjacent.keys()) {
      if (seen.has(id)) continue;
      const stack = [id];
      const component: GraphNode[] = [];
      seen.add(id);
      while (stack.length) {
        const current = required(stack.pop());
        component.push(required(this.nodeMap.get(current)));
        for (const next of required(adjacent.get(current)))
          if (!seen.has(next)) {
            seen.add(next);
            stack.push(next);
          }
      }
      components.push(component.sort(byId));
    }
    return components.sort((a, b) => byId(a[0], b[0]));
  }
  /** Topologically ordered strongly connected components; edge sources precede targets. */
  topologicalComponents(options: TraversalOptions = {}): GraphNode[][] {
    const components = this.stronglyConnectedComponents(options);
    const index = new Map<string, number>();
    components.forEach((component, i) => {
      component.forEach((node) => {
        index.set(node.id, i);
      });
    });
    const outgoing = components.map(() => new Set<number>());
    const degree = components.map(() => 0);
    for (const edge of this.selectedEdges(options)) {
      const from = required(index.get(edge.from));
      const to = required(index.get(edge.to));
      if (from !== to && !outgoing[from].has(to)) {
        outgoing[from].add(to);
        degree[to]++;
      }
    }
    const ready = degree
      .map((value, i) => (value === 0 ? i : -1))
      .filter((i) => i !== -1);
    const result: GraphNode[][] = [];
    while (ready.length) {
      ready.sort((a, b) => byId(components[a][0], components[b][0]));
      const current = required(ready.shift());
      result.push(components[current]);
      for (const next of outgoing[current])
        if (--degree[next] === 0) ready.push(next);
    }
    return result;
  }
  serialize(): GraphSnapshot {
    return { schemaVersion: 1, nodes: this.nodes(), edges: this.edges() };
  }
  static deserialize(snapshot: GraphSnapshot): DirectedGraph {
    if (
      !snapshot ||
      snapshot.schemaVersion !== 1 ||
      !Array.isArray(snapshot.nodes) ||
      !Array.isArray(snapshot.edges)
    )
      throw new Error('Invalid or unsupported graph snapshot');
    const graph = new DirectedGraph();
    for (const node of snapshot.nodes) {
      if (!node || graph.addNode(node.kind, node.key).id !== node.id)
        throw new Error('Invalid graph node id');
    }
    for (const edge of snapshot.edges) {
      if (!edge || graph.addEdge(edge).id !== edge.id)
        throw new Error('Invalid graph edge id');
    }
    return graph;
  }
}
