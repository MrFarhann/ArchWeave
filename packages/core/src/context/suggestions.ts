import path from 'node:path';
import { lstatSync, realpathSync } from 'node:fs';
import type { WorkspaceCheckReport } from '../analysis-service.js';
import type { FileArchitectureClassification } from '../architecture/types.js';
import type { RuleRegistry } from '../rules/registry.js';
import { buildContext, prepareContextPolicy } from './index.js';

export interface SuggestionEvidence {
  kind:
    | 'configured-architecture'
    | 'existing-path'
    | 'static-dependency'
    | 'heuristic';
  detail: string;
}
type Confidence = 'high' | 'medium' | 'low';
export interface FileLocationRequest {
  root: string;
  packagePath: string;
  module: string;
  entityType: string;
  proposedName: string;
  maxResults?: number;
}
export interface FileLocationSuggestion {
  file: string;
  directory: string;
  exists: boolean;
  score: number;
  confidence: Confidence;
  evidence: SuggestionEvidence[];
  examples: string[];
}
export interface FileLocationResult {
  suggestions: FileLocationSuggestion[];
  truncated: boolean;
  limitations: string[];
}
export interface SimilarModulesRequest {
  root: string;
  sourceFile?: string;
  query?: string;
  module?: string;
  symbol?: string;
  task?: string;
  maxResults?: number;
}
export interface SimilarModule {
  key: string;
  kind: 'feature' | 'domain' | 'module' | 'directory';
  packagePath: string;
  score: number;
  confidence: Confidence;
  evidence: SuggestionEvidence[];
  examples: string[];
}
export interface SimilarModulesResult {
  source: string;
  resolution: {
    method: 'source-file' | 'ranked-query';
    inputKind: 'sourceFile' | 'query' | 'module' | 'symbol' | 'task';
    input: string;
    selectedFile: string;
    reasons: string[];
    score?: number;
    ambiguous: boolean;
    tiedCandidates: string[];
    candidatesTruncated: boolean;
  };
  modules: SimilarModule[];
  truncated: boolean;
  limitations: string[];
}

function resultLimit(value: number | undefined): number {
  const result = value ?? 10;
  if (!Number.isSafeInteger(result) || result < 1 || result > 20)
    throw new Error('maxResults must be an integer between 1 and 20');
  return result;
}

function textInput(value: string, name: string, length: number): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > length ||
    [...value].some(
      (character) =>
        character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    )
  )
    throw new Error(
      `${name} must be a non-empty string of at most ${length} characters`,
    );
  return value.trim();
}

function filename(name: string): { value: string; assumedExtension: boolean } {
  const trimmed = textInput(name, 'proposedName', 128);
  if (
    !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(trimmed) ||
    trimmed.includes('..') ||
    trimmed.endsWith('.') ||
    /^\.env/i.test(trimmed) ||
    /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(trimmed)
  )
    throw new Error(
      'proposedName must be a safe filename without path separators or traversal',
    );
  const extension = path.posix.extname(trimmed);
  if (
    extension &&
    !['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs'].includes(
      extension.toLowerCase(),
    )
  )
    throw new Error('proposedName has an unsupported source extension');
  return {
    value: extension ? trimmed : `${trimmed}.ts`,
    assumedExtension: !extension,
  };
}

function confidence(score: number): Confidence {
  return score >= 70 ? 'high' : score >= 40 ? 'medium' : 'low';
}

function candidateExists(
  root: string,
  directory: string,
  name: string,
): boolean {
  const parent = realpathSync.native(path.resolve(root, directory));
  const relative = path.relative(root, parent);
  if (
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  )
    throw new Error('Candidate directory resolves outside the workspace');
  try {
    lstatSync(path.join(parent, name));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

function keyFor(
  cls: FileArchitectureClassification,
  file: string,
): { key: string; kind: SimilarModule['kind'] } {
  if (cls.feature) return { key: cls.feature, kind: 'feature' };
  if (cls.domain) return { key: cls.domain, kind: 'domain' };
  if (cls.moduleScopeKey) return { key: cls.moduleScopeKey, kind: 'module' };
  return {
    key: `${cls.packagePath}::${path.posix.dirname(file)}`,
    kind: 'directory',
  };
}

/** Suggest candidate paths without creating files or assuming a framework convention. */
export function suggestFileLocations(
  report: WorkspaceCheckReport,
  request: FileLocationRequest,
  options: { ruleRegistry?: RuleRegistry } = {},
): FileLocationResult {
  const maximum = resultLimit(request.maxResults);
  const pkgName = textInput(request.packagePath, 'packagePath', 256);
  const module = textInput(request.module, 'module', 128);
  const entityType = textInput(request.entityType, 'entityType', 64);
  const proposed = filename(request.proposedName);
  // Reuse context root validation without reading or writing the proposed file.
  buildContext(
    report,
    { root: request.root, query: entityType, maxFiles: 1, maxTokens: 2000 },
    options,
  );
  const matches = report.analysis.workspace.packages.filter(
    (pkg) => pkg.path === pkgName || pkg.name === pkgName,
  );
  if (matches.length !== 1)
    throw new Error(
      'packagePath must identify exactly one discovered workspace package',
    );
  const packagePath = matches[0].path;
  const policy = prepareContextPolicy(report, options.ruleRegistry);
  const directories = new Map<string, string[]>();
  for (const file of report.analysis.files) {
    const cls = policy.classification.classifications.get(file);
    if (
      !cls ||
      cls.packagePath !== packagePath ||
      ![
        cls.module,
        cls.moduleScopeKey,
        cls.feature,
        cls.featureName,
        cls.domain,
        cls.domainName,
      ].includes(module)
    )
      continue;
    const directory = path.posix.dirname(file);
    const examples = directories.get(directory) ?? [];
    examples.push(file);
    directories.set(directory, examples);
  }
  const tokens = [entityType, proposed.value.replace(/\.[^.]+$/, '')]
    .flatMap((value) =>
      value
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .toLowerCase()
        .split(/[^a-z0-9]+/),
    )
    .filter((token) => token.length > 1);
  const suggestions = [...directories.entries()]
    .map(([directory, examples]) => {
      examples.sort((a, b) => a.localeCompare(b, 'en'));
      const file =
        directory === '.' ? proposed.value : `${directory}/${proposed.value}`;
      const matching = tokens.filter(
        (token) =>
          directory.toLowerCase().includes(token) ||
          examples.some((item) =>
            path.posix.basename(item).toLowerCase().includes(token),
          ),
      );
      const score = 40 + Math.min(40, matching.length * 10);
      const evidence: SuggestionEvidence[] = [
        {
          kind: 'configured-architecture',
          detail: `Existing files belong to configured module or slice "${module}" in ${packagePath}.`,
        },
        {
          kind: 'existing-path',
          detail: `Directory already contains ${examples.length} discovered source file(s).`,
        },
        ...(matching.length
          ? [
              {
                kind: 'heuristic' as const,
                detail: `Path or filenames match: ${[...new Set(matching)].join(', ')}.`,
              },
            ]
          : []),
        ...(proposed.assumedExtension
          ? [
              {
                kind: 'heuristic' as const,
                detail:
                  'No source extension was provided; .ts is an unverified default.',
              },
            ]
          : []),
      ];
      return {
        file,
        directory,
        exists: false,
        score,
        confidence: confidence(score),
        evidence,
        examples: examples.slice(0, 5),
      };
    })
    .sort((a, b) => b.score - a.score || a.file.localeCompare(b.file, 'en'));
  const selected = suggestions.slice(0, maximum).map((suggestion) => ({
    ...suggestion,
    exists: candidateExists(
      report.analysis.root,
      suggestion.directory,
      proposed.value,
    ),
  }));
  return {
    suggestions: selected,
    truncated: suggestions.length > maximum,
    limitations: [
      'Candidates are heuristics based on existing discovered paths and configured classification; they do not prove placement is valid.',
      'Confidence labels are heuristic, not calibrated probabilities.',
      'No proposed file is created. Framework conventions are not inferred.',
    ],
  };
}

/** Compare discovered architecture groups using configured labels and static edges. */
export function findSimilarModules(
  report: WorkspaceCheckReport,
  request: SimilarModulesRequest,
  options: { ruleRegistry?: RuleRegistry } = {},
): SimilarModulesResult {
  const maximum = resultLimit(request.maxResults);
  const inputs = (
    ['sourceFile', 'query', 'module', 'symbol', 'task'] as const
  ).filter((key) => request[key] !== undefined);
  if (inputs.length !== 1)
    throw new Error(
      'Supply exactly one of sourceFile, query, module, symbol, or task',
    );
  const inputKind = inputs[0];
  const input = textInput(
    request[inputKind] ?? '',
    inputKind,
    inputKind === 'sourceFile' ? 1024 : 1000,
  );
  const validated = buildContext(
    report,
    inputKind === 'sourceFile'
      ? {
          root: request.root,
          targetFiles: [input],
          maxFiles: 1,
          maxTokens: 2000,
        }
      : {
          root: request.root,
          query: input,
          maxFiles: 50,
          maxTokens: 32000,
          traversalDepth: 0,
          includeImpact: false,
          includeReasons: true,
          includeScores: true,
        },
    options,
  );
  // Exclude candidates selected solely by test-filename association; a query
  // must match an observed path, symbol, or architecture label directly.
  const candidates =
    inputKind === 'sourceFile'
      ? validated.files
      : validated.files.filter(
          (entry) => entry.relevanceReason?.includes(' matches:') ?? false,
        );
  const selected = candidates[0];
  const source = selected?.file;
  if (!source)
    throw new Error(
      inputKind === 'sourceFile'
        ? 'Source file could not fit in the context budget'
        : 'No discovered source file matched the query',
    );
  const tiedCandidates = candidates
    .filter((candidate) => candidate.score === selected.score)
    .map((candidate) => candidate.file);
  const policy = prepareContextPolicy(report, options.ruleRegistry);
  const cls = policy.classification.classifications.get(source);
  if (!cls) throw new Error('Source file has no architecture classification');
  const sourceGroup = keyFor(cls, source);
  const groupId = (kind: SimilarModule['kind'], key: string) =>
    JSON.stringify([kind, key]);
  const sourceId = groupId(sourceGroup.kind, sourceGroup.key);
  const groups = new Map<
    string,
    {
      key: string;
      kind: SimilarModule['kind'];
      packagePath: string;
      files: string[];
      module?: string;
      layer?: string;
    }
  >();
  const fileGroups = new Map<string, string>();
  for (const file of report.analysis.files) {
    const item = policy.classification.classifications.get(file);
    if (!item) continue;
    const { key, kind } = keyFor(item, file);
    const id = groupId(kind, key);
    fileGroups.set(file, id);
    const group = groups.get(id) ?? {
      key,
      kind,
      packagePath: item.packagePath,
      files: [],
      module: item.module,
      layer: item.layer,
    };
    group.files.push(file);
    groups.set(id, group);
  }
  const linked = new Set<string>();
  for (const edge of report.analysis.edges) {
    if (edge.resolution !== 'resolved' || !edge.to) continue;
    const from = fileGroups.get(edge.from);
    const to = fileGroups.get(edge.to);
    if (from === sourceId && to && to !== from) linked.add(to);
    if (to === sourceId && from && from !== to) linked.add(from);
  }
  const modules: SimilarModule[] = [];
  for (const [id, group] of groups) {
    if (id === sourceId) continue;
    let score = 0;
    const evidence: SuggestionEvidence[] = [];
    if (cls.module && group.module === cls.module) {
      score += 40;
      evidence.push({
        kind: 'configured-architecture',
        detail: `Shares configured module role "${cls.module}".`,
      });
    }
    if (cls.layer && group.layer === cls.layer) {
      score += 30;
      evidence.push({
        kind: 'configured-architecture',
        detail: `Shares configured layer "${cls.layer}".`,
      });
    }
    if (linked.has(id)) {
      score += 25;
      evidence.push({
        kind: 'static-dependency',
        detail: 'A resolved static dependency connects these groups.',
      });
    }
    if (group.packagePath === cls.packagePath) {
      score += 5;
      evidence.push({
        kind: 'heuristic',
        detail: 'Located in the same workspace package.',
      });
    }
    if (!score) continue;
    group.files.sort((a, b) => a.localeCompare(b, 'en'));
    evidence.push({
      kind: 'existing-path',
      detail: `Group contains ${group.files.length} discovered source file(s).`,
    });
    modules.push({
      key: group.key,
      kind: group.kind,
      packagePath: group.packagePath,
      score,
      confidence: confidence(score),
      evidence,
      examples: group.files.slice(0, 5),
    });
  }
  modules.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key, 'en'));
  return {
    source: sourceGroup.key,
    resolution: {
      method: inputKind === 'sourceFile' ? 'source-file' : 'ranked-query',
      inputKind,
      input,
      selectedFile: source,
      reasons: selected.relevanceReason ? [selected.relevanceReason] : [],
      ...(inputKind === 'sourceFile' || selected.score === undefined
        ? {}
        : { score: selected.score }),
      ambiguous: tiedCandidates.length > 1,
      tiedCandidates,
      candidatesTruncated: validated.truncated,
    },
    modules: modules.slice(0, maximum),
    truncated: modules.length > maximum,
    limitations: [
      'Similarity is a deterministic heuristic, not proof of equivalent behavior.',
      'Confidence labels are heuristic, not calibrated probabilities.',
      'Only discovered files and resolved static relationships are considered.',
      ...(inputKind === 'sourceFile'
        ? []
        : [
            'Query resolution chooses the highest-ranked existing file; ties, partial matches, and truncated candidates require review.',
          ]),
    ],
  };
}
