import { realpathSync } from 'node:fs';
import path from 'node:path';
import {
  DirectedGraph,
  type DependencyKind,
  type GraphPath,
  type GraphSnapshot,
  type RelationshipKind,
} from './index.js';

export interface FileDependencyResult {
  file: string;
  direction: 'dependencies' | 'dependents';
  depth: number;
  items: Array<{ file: string; path: GraphPath }>;
}
const relationships: RelationshipKind[] = ['imports', 're-exports'];

/** Return only static file-level relationships, along with shortest paths as evidence. */
export function queryFileDependencies(
  snapshot: GraphSnapshot,
  root: string,
  file: string,
  direction: 'dependencies' | 'dependents',
  depth = 1,
  dependencyKind?: DependencyKind,
): FileDependencyResult {
  if (!Number.isSafeInteger(depth) || depth < 0 || depth > 100)
    throw new Error('Depth must be an integer between 0 and 100');
  // Canonicalize both sides: the same workspace may be addressed through a
  // directory symlink (including a system temporary-directory alias).
  const workspaceRoot = realpathSync.native(root);
  let absolute: string;
  try {
    absolute = realpathSync.native(path.resolve(root, file));
  } catch {
    throw new Error(`File was not discovered: ${file}`);
  }
  const relative = path.relative(workspaceRoot, absolute);
  if (
    !relative ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  )
    throw new Error('File must be inside the workspace');
  const key = relative.split(path.sep).join('/');
  const graph = DirectedGraph.deserialize(snapshot);
  const start = graph
    .nodes()
    .find((node) => node.kind === 'file' && node.key === key);
  if (!start) throw new Error(`File was not discovered: ${key}`);
  const options = {
    maxDepth: depth,
    maxNodes: 10000,
    dependencyKind,
    relationshipKinds: relationships,
  };
  const paths =
    direction === 'dependencies'
      ? graph.pathsFrom(start.id, options)
      : graph.pathsTo(start.id, options);
  const items = paths
    .flatMap((reason) => {
      const node =
        direction === 'dependencies'
          ? reason.nodes[reason.nodes.length - 1]
          : reason.nodes[0];
      return node.kind === 'file' ? [{ file: node.key, path: reason }] : [];
    })
    .sort((a, b) => a.file.localeCompare(b.file, 'en'));
  return { file: key, direction, depth, items };
}
