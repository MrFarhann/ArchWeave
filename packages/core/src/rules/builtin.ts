import { isBuiltin } from 'node:module';
import path from 'node:path';
import type { AnalysisEdge } from '../analysis-types.js';
import {
  getGlobMatcher,
  matchesArchitectureSelector,
} from '../architecture/classify.js';
import {
  NAMING_STYLES,
  type BoundaryRuleConfig,
  type FileArchitectureClassification,
  type NamingRuleConfig,
  type NamingStyle,
} from '../architecture/types.js';
import {
  assertNonEmptyRegExp,
  assertStringArray,
  isPlainObject,
  validateAgainstOptionSchema,
} from './schema.js';
import {
  defineArchitectureRule,
  type ArchitectureRule,
  type RuleDraftViolation,
  type RuleEvaluationContext,
  type TypedArchitectureRule,
} from './types.js';

const NAMING_PATTERNS: Readonly<Record<NamingStyle, RegExp>> = {
  'kebab-case': /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
  camelCase: /^[a-z][a-zA-Z0-9]*$/,
  PascalCase: /^[A-Z][a-zA-Z0-9]*$/,
  snake_case: /^[a-z0-9]+(?:_[a-z0-9]+)*$/,
  SCREAMING_SNAKE_CASE: /^[A-Z0-9]+(?:_[A-Z0-9]+)*$/,
};

const isTypeOnlyEdge = (edge: AnalysisEdge): boolean =>
  edge.kind === 'type-import' || edge.kind === 'type-re-export';

const edgeDependencyKind = (edge: AnalysisEdge): 'runtime' | 'type' =>
  isTypeOnlyEdge(edge) ? 'type' : 'runtime';

function edgeLocation(edge: AnalysisEdge) {
  return {
    file: edge.from,
    line: edge.line,
    column: edge.column,
  };
}

function parseExternalSpecifier(specifier: string): {
  packageName: string;
  subpathDepth: number;
  isBuiltinModule: boolean;
} {
  if (isBuiltin(specifier)) {
    return {
      packageName: specifier,
      subpathDepth: 0,
      isBuiltinModule: true,
    };
  }
  const parts = specifier.split('/').filter(Boolean);
  if (specifier.startsWith('@') && parts.length >= 2) {
    return {
      packageName: `${parts[0]}/${parts[1]}`,
      subpathDepth: Math.max(0, parts.length - 2),
      isBuiltinModule: false,
    };
  }
  return {
    packageName: parts[0] ?? specifier,
    subpathDepth: Math.max(0, parts.length - 1),
    isBuiltinModule: false,
  };
}

function findCycleWitness(
  members: readonly string[],
  edges: readonly AnalysisEdge[],
): string[] {
  const memberSet = new Set(members);
  const adj = new Map<string, string[]>();
  for (const member of members) adj.set(member, []);
  for (const edge of edges) {
    if (
      edge.resolution === 'resolved' &&
      edge.to &&
      memberSet.has(edge.from) &&
      memberSet.has(edge.to)
    ) {
      adj.get(edge.from)?.push(edge.to);
    }
  }
  for (const list of adj.values())
    list.sort((a, b) => a.localeCompare(b, 'en'));
  const start = members[0];
  if (!start) return [];
  const queue: string[][] = [[start]];
  const visited = new Set<string>();
  while (queue.length > 0) {
    const currentPath = queue.shift() as string[];
    const tail = currentPath[currentPath.length - 1];
    for (const next of adj.get(tail) ?? []) {
      if (next === start) return [...currentPath, start];
      if (!visited.has(next)) {
        visited.add(next);
        queue.push([...currentPath, next]);
      }
    }
  }
  return [...members, start];
}

function findPackageCycles(context: RuleEvaluationContext): string[][] {
  const packages = context.workspace.packages;
  const nodes = packages.map((pkg) => pkg.relativePath);
  const adj = new Map<string, Set<string>>();
  for (const node of nodes) adj.set(node, new Set());
  for (const pkg of packages) {
    for (const dep of pkg.internalDependencies) {
      if (
        dep.evidence !== 'name-match' &&
        dep.targetPath !== pkg.relativePath
      ) {
        adj.get(pkg.relativePath)?.add(dep.targetPath);
      }
    }
  }
  for (const edge of context.analysis.edges) {
    if (edge.resolution !== 'resolved' || !edge.to) continue;
    const fromPkg = context.classification.classifications.get(
      edge.from,
    )?.packagePath;
    const toPkg = context.classification.classifications.get(
      edge.to,
    )?.packagePath;
    if (fromPkg && toPkg && fromPkg !== toPkg) {
      adj.get(fromPkg)?.add(toPkg);
    }
  }
  // Iterative Kosaraju on package nodes
  const visited = new Set<string>();
  const order: string[] = [];
  for (const start of [...nodes].sort((a, b) => a.localeCompare(b, 'en'))) {
    if (visited.has(start)) continue;
    visited.add(start);
    const stack: Array<[string, string[], number]> = [
      [
        start,
        [...(adj.get(start) ?? [])].sort((a, b) => a.localeCompare(b, 'en')),
        0,
      ],
    ];
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      const next = top[1][top[2]++];
      if (next === undefined) {
        order.push(top[0]);
        stack.pop();
      } else if (!visited.has(next)) {
        visited.add(next);
        stack.push([
          next,
          [...(adj.get(next) ?? [])].sort((a, b) => a.localeCompare(b, 'en')),
          0,
        ]);
      }
    }
  }
  const rev = new Map<string, string[]>();
  for (const node of nodes) rev.set(node, []);
  for (const [from, targets] of adj) {
    for (const to of targets) rev.get(to)?.push(from);
  }
  visited.clear();
  const cycles: string[][] = [];
  for (const start of order.reverse()) {
    if (visited.has(start)) continue;
    const comp: string[] = [];
    const stack = [start];
    visited.add(start);
    while (stack.length > 0) {
      const cur = stack.pop() as string;
      comp.push(cur);
      for (const prev of rev.get(cur) ?? []) {
        if (!visited.has(prev)) {
          visited.add(prev);
          stack.push(prev);
        }
      }
    }
    if (comp.length > 1)
      cycles.push(comp.sort((a, b) => a.localeCompare(b, 'en')));
  }
  return cycles.sort((a, b) => a[0].localeCompare(b[0], 'en'));
}

function validateBoundaryArray(
  ruleId: string,
  raw: unknown,
): BoundaryRuleConfig[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw new Error(
      `Invalid option "boundaries" for rule "${ruleId}": expected array`,
    );
  }
  return raw.map((entry, idx) => {
    if (!isPlainObject(entry)) {
      throw new Error(`Invalid boundary at index ${idx} for rule "${ruleId}"`);
    }
    const from =
      typeof entry.from === 'string'
        ? entry.from
        : assertStringArray(ruleId, `boundaries[${idx}].from`, entry.from);
    const allow =
      entry.allow !== undefined
        ? assertStringArray(ruleId, `boundaries[${idx}].allow`, entry.allow)
        : undefined;
    const disallow =
      entry.disallow !== undefined
        ? assertStringArray(
            ruleId,
            `boundaries[${idx}].disallow`,
            entry.disallow,
          )
        : undefined;
    if (!allow && !disallow) {
      throw new Error(
        `Boundary at index ${idx} for rule "${ruleId}" must define "allow" or "disallow"`,
      );
    }
    const dependencyKind =
      entry.dependencyKind === 'all' ||
      entry.dependencyKind === 'runtime' ||
      entry.dependencyKind === 'type'
        ? entry.dependencyKind
        : entry.dependencyKind === undefined
          ? undefined
          : (() => {
              throw new Error(
                `Invalid dependencyKind in boundaries[${idx}] for rule "${ruleId}"`,
              );
            })();
    const allowTypeOnly =
      typeof entry.allowTypeOnly === 'boolean'
        ? entry.allowTypeOnly
        : entry.allowTypeOnly === undefined
          ? undefined
          : (() => {
              throw new Error(
                `Invalid allowTypeOnly in boundaries[${idx}] for rule "${ruleId}"`,
              );
            })();
    const message =
      typeof entry.message === 'string'
        ? entry.message
        : entry.message === undefined
          ? undefined
          : (() => {
              throw new Error(
                `Invalid message in boundaries[${idx}] for rule "${ruleId}"`,
              );
            })();
    return {
      from,
      ...(allow ? { allow } : {}),
      ...(disallow ? { disallow } : {}),
      ...(dependencyKind ? { dependencyKind } : {}),
      ...(allowTypeOnly !== undefined ? { allowTypeOnly } : {}),
      ...(message ? { message } : {}),
    };
  });
}

function validateSliceExceptionList(
  ruleId: string,
  raw: unknown,
): Array<{ from: string; to: string }> {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw new Error(
      `Invalid option "allow" for rule "${ruleId}": expected array`,
    );
  }
  return raw.map((item, index) => {
    if (
      !isPlainObject(item) ||
      typeof item.from !== 'string' ||
      typeof item.to !== 'string'
    ) {
      throw new Error(
        `Invalid allow entry at index ${index} for rule "${ruleId}": expected { from, to }`,
      );
    }
    return { from: item.from, to: item.to };
  });
}

function validateNamingRules(ruleId: string, raw: unknown): NamingRuleConfig[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw new Error(
      `Invalid option "rules" for rule "${ruleId}": expected array`,
    );
  }
  return raw.map((item, idx) => {
    if (!isPlainObject(item)) {
      throw new Error(`Invalid naming rule at index ${idx} for "${ruleId}"`);
    }
    if (
      item.style !== undefined &&
      !NAMING_STYLES.includes(item.style as NamingStyle)
    ) {
      throw new Error(
        `Invalid naming style "${String(item.style)}" in "${ruleId}"`,
      );
    }
    if (item.regex !== undefined) {
      if (typeof item.regex !== 'string') {
        throw new Error(`Invalid regex in "${ruleId}" naming rule ${idx}`);
      }
      assertNonEmptyRegExp(`${ruleId}[${idx}]`, item.regex);
    }
    return {
      ...(item.match !== undefined
        ? {
            match:
              typeof item.match === 'string'
                ? item.match
                : assertStringArray(ruleId, `rules[${idx}].match`, item.match),
          }
        : {}),
      ...(item.ignore !== undefined
        ? {
            ignore:
              typeof item.ignore === 'string'
                ? item.ignore
                : assertStringArray(
                    ruleId,
                    `rules[${idx}].ignore`,
                    item.ignore,
                  ),
          }
        : {}),
      ...(item.style ? { style: item.style as NamingStyle } : {}),
      ...(typeof item.regex === 'string' ? { regex: item.regex } : {}),
      ...(typeof item.prefix === 'string' ? { prefix: item.prefix } : {}),
      ...(typeof item.suffix === 'string' ? { suffix: item.suffix } : {}),
      ...(typeof item.stripAllExtensions === 'boolean'
        ? { stripAllExtensions: item.stripAllExtensions }
        : {}),
      ...(typeof item.message === 'string' ? { message: item.message } : {}),
    };
  });
}

function matchesNamingRule(
  value: string,
  rule: NamingRuleConfig,
  cache: Map<string, ReturnType<typeof assertNonEmptyRegExp>>,
): boolean {
  if (rule.prefix && !value.startsWith(rule.prefix)) return false;
  if (rule.suffix && !value.endsWith(rule.suffix)) return false;
  if (rule.regex) {
    let compiled = cache.get(rule.regex);
    if (!compiled) {
      compiled = assertNonEmptyRegExp('naming-rule', rule.regex);
      // Limit per-evaluation cache memory when configurations contain many patterns.
      if (cache.size >= 8) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(rule.regex, compiled);
    }
    return compiled.test(value);
  }
  if (rule.style) {
    let candidate = value;
    if (rule.prefix && candidate.startsWith(rule.prefix)) {
      candidate = candidate.slice(rule.prefix.length);
    }
    if (rule.suffix && candidate.endsWith(rule.suffix)) {
      candidate = candidate.slice(0, candidate.length - rule.suffix.length);
    }
    if (!candidate) return true;
    return NAMING_PATTERNS[rule.style].test(candidate);
  }
  return true;
}

function asArray(value: string | readonly string[] | undefined): string[] {
  if (!value) return [];
  return typeof value === 'string' ? [value] : [...value];
}

function matchesAnyGlob(patterns: readonly string[], target: string): boolean {
  return patterns.some((pattern) => getGlobMatcher(pattern)(target));
}

function firstMatchingLocation(
  fromFile: string,
  targetFiles: ReadonlySet<string>,
  edges: readonly AnalysisEdge[],
): { line: number; column: number; target?: string; specifier?: string } {
  const found = edges.find(
    (edge) =>
      edge.from === fromFile &&
      edge.resolution === 'resolved' &&
      edge.to &&
      targetFiles.has(edge.to),
  );
  if (found) {
    return {
      line: found.line,
      column: found.column,
      target: found.to ?? undefined,
      specifier: found.specifier,
    };
  }
  return { line: 1, column: 1 };
}

function boundaryMatches(
  classification: FileArchitectureClassification,
  selectors: readonly string[],
): boolean {
  return selectors.some((selector) =>
    matchesArchitectureSelector(classification, selector),
  );
}

// 1. no-circular-dependencies
interface CircularOptions {
  ignoreTypeOnly: boolean;
  scope: 'file' | 'package' | 'both';
}
export const noCircularDependenciesRule: TypedArchitectureRule<CircularOptions> =
  {
    id: 'no-circular-dependencies',
    description:
      'Disallow circular static dependencies across files or packages.',
    category: 'dependencies',
    defaultSeverity: 'error',
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ignoreTypeOnly: {
          type: 'boolean',
          description:
            'Ignore cycles formed exclusively through type-only imports or re-exports.',
          default: false,
        },
        scope: {
          type: 'string',
          enum: ['file', 'package', 'both'],
          description:
            'Check file-level cycles, package-level cycles, or both.',
          default: 'file',
        },
      },
    },
    docs: {
      summary:
        'Detects strongly connected dependency cycles across discovered files or packages.',
      rationale:
        'Circular dependencies create tight coupling, unpredictable initialization order, and brittle module boundaries.',
      validExamples: ['a.ts -> b.ts -> shared.ts'],
      invalidExamples: ['a.ts -> b.ts -> a.ts'],
    },
    validateOptions(raw) {
      const parsed = validateAgainstOptionSchema(this.id, this.schema, raw);
      return {
        ignoreTypeOnly: (parsed.ignoreTypeOnly as boolean | undefined) ?? false,
        scope: (parsed.scope as CircularOptions['scope'] | undefined) ?? 'file',
      };
    },
    evaluate(context) {
      const violations: RuleDraftViolation[] = [];
      const { ignoreTypeOnly, scope } = context.options;
      const consideredEdges = ignoreTypeOnly
        ? context.analysis.edges.filter((edge) => !isTypeOnlyEdge(edge))
        : context.analysis.edges;

      if (scope === 'file' || scope === 'both') {
        const cycles = ignoreTypeOnly
          ? context.analysis.runtimeCycles
          : context.analysis.cycles;
        for (const cycle of cycles) {
          if (!cycle.some((file) => context.activeFiles.has(file))) continue;
          const witness = findCycleWitness(cycle, consideredEdges);
          const primary = cycle.find((file) => context.activeFiles.has(file));
          if (!primary) continue;
          const cycleSet = new Set(cycle.filter((file) => file !== primary));
          const loc = firstMatchingLocation(
            primary,
            cycleSet.size ? cycleSet : new Set([primary]),
            consideredEdges,
          );
          violations.push({
            file: primary,
            line: loc.line,
            column: loc.column,
            target: loc.target ?? cycle[cycle.length - 1],
            message: `Circular dependency detected: ${witness.join(' -> ')}`,
            remediation:
              'Break the cycle by extracting shared abstractions into a lower-level module or converting value imports to type-only imports when appropriate.',
            fingerprintKey: `file-cycle:${cycle.join('|')}`,
            evidence: {
              file: primary,
              line: loc.line,
              column: loc.column,
              ...(loc.target ? { target: loc.target } : {}),
              ...(loc.specifier ? { specifier: loc.specifier } : {}),
              dependencyKind: ignoreTypeOnly ? 'runtime' : 'unknown',
              paths: [witness],
            },
          });
        }
      }

      if (scope === 'package' || scope === 'both') {
        for (const pkgCycle of findPackageCycles(context)) {
          const primaryPkg = pkgCycle.find((pkg) =>
            context.activeFiles.has(
              pkg === '.' ? 'package.json' : `${pkg}/package.json`,
            ),
          );
          if (!primaryPkg) continue;
          const manifestFile =
            primaryPkg === '.' ? 'package.json' : `${primaryPkg}/package.json`;
          violations.push({
            file: manifestFile,
            line: 1,
            column: 1,
            target: pkgCycle[pkgCycle.length - 1],
            message: `Circular package dependency group detected: ${pkgCycle.join(', ')}`,
            remediation:
              'Invert or extract shared package contracts into a foundational package.',
            fingerprintKey: `pkg-cycle:${pkgCycle.join('|')}`,
            evidence: {
              file: manifestFile,
              details: { packages: pkgCycle },
            },
          });
        }
      }
      return violations;
    },
  };

// 2. no-forbidden-imports
interface ForbiddenImportsOptions {
  boundaries: BoundaryRuleConfig[];
  ignoreTypeOnly: boolean;
}
export const noForbiddenImportsRule: TypedArchitectureRule<ForbiddenImportsOptions> =
  {
    id: 'no-forbidden-imports',
    description:
      'Enforce allowed and forbidden dependency directions between architectural boundaries.',
    category: 'boundaries',
    defaultSeverity: 'error',
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        boundaries: {
          type: 'array',
          description:
            'Additional boundary rules merged with architecture.boundaries.',
        },
        ignoreTypeOnly: {
          type: 'boolean',
          description: 'Skip type-only imports and re-exports.',
          default: false,
        },
      },
    },
    docs: {
      summary:
        'Checks file imports and workspace package declarations against configured boundary policies.',
      rationale:
        'Prevents modules, layers, or packages from importing disallowed targets.',
      validExamples: ['features/auth -> shared/utils'],
      invalidExamples: ['shared/utils -> features/auth'],
    },
    validateOptions(raw) {
      const parsed = validateAgainstOptionSchema(this.id, this.schema, raw);
      return {
        boundaries: validateBoundaryArray(this.id, parsed.boundaries),
        ignoreTypeOnly: (parsed.ignoreTypeOnly as boolean | undefined) ?? false,
      };
    },
    evaluate(context) {
      const violations: RuleDraftViolation[] = [];
      const { boundaries: extraBoundaries, ignoreTypeOnly } = context.options;
      const { classifications } = context.classification;

      const packageRepresentative = new Map<
        string,
        FileArchitectureClassification
      >();
      for (const cls of classifications.values()) {
        if (!packageRepresentative.has(cls.packagePath)) {
          packageRepresentative.set(cls.packagePath, cls);
        }
      }

      for (const edge of context.analysis.edges) {
        if (!context.activeFiles.has(edge.from)) continue;
        if (edge.resolution !== 'resolved' || !edge.to) continue;
        if (ignoreTypeOnly && isTypeOnlyEdge(edge)) continue;
        const fromClass = classifications.get(edge.from);
        const toClass = classifications.get(edge.to);
        if (!fromClass || !toClass) continue;

        const model =
          context.classification.modelByFile.get(edge.from) ?? context.model;
        const rules = [...model.boundaries, ...extraBoundaries];
        if (rules.length === 0) continue;

        for (const boundary of rules) {
          const fromSelectors = asArray(boundary.from);
          if (!boundaryMatches(fromClass, fromSelectors)) continue;
          if (boundary.allowTypeOnly && isTypeOnlyEdge(edge)) continue;
          if (boundary.dependencyKind === 'runtime' && isTypeOnlyEdge(edge))
            continue;
          if (boundary.dependencyKind === 'type' && !isTypeOnlyEdge(edge))
            continue;

          let violatedReason: string | undefined;
          if (
            boundary.disallow &&
            boundaryMatches(toClass, boundary.disallow)
          ) {
            violatedReason = `Target "${edge.to}" matches disallowed boundary [${boundary.disallow.join(', ')}]`;
          } else if (boundary.allow) {
            const sameUnit =
              (fromClass.moduleScopeKey &&
                fromClass.moduleScopeKey === toClass.moduleScopeKey) ||
              (fromClass.packagePath === toClass.packagePath &&
                !toClass.module &&
                !toClass.layer);
            if (!sameUnit && !boundaryMatches(toClass, boundary.allow)) {
              violatedReason = `Target "${edge.to}" is outside allowed boundaries [${boundary.allow.join(', ')}]`;
            }
          }
          if (violatedReason) {
            violations.push({
              ...edgeLocation(edge),
              target: edge.to,
              message:
                boundary.message ??
                `Forbidden import from "${edge.from}" to "${edge.to}": ${violatedReason}.`,
              remediation:
                'Remove the cross-boundary import or route the dependency through an allowed architectural layer or public contract.',
              fingerprintKey: `boundary:${fromSelectors.join(',')}`,
              evidence: {
                ...edgeLocation(edge),
                target: edge.to,
                specifier: edge.specifier,
                edgeKind: edge.kind,
                dependencyKind: edgeDependencyKind(edge),
              },
            });
            break;
          }
        }
      }

      // Also enforce package-level manifest boundary policies across workspace packages
      for (const pkg of context.workspace.packages) {
        const fromRep = packageRepresentative.get(pkg.relativePath) ?? {
          file:
            pkg.relativePath === '.'
              ? 'package.json'
              : `${pkg.relativePath}/package.json`,
          packagePath: pkg.relativePath,
          ...(pkg.name ? { packageName: pkg.name } : {}),
          packageRelativeFile: 'package.json',
          isPublicApi: false,
          isInternal: false,
          publicApiExpected: false,
        };
        const manifestFile =
          pkg.relativePath === '.'
            ? 'package.json'
            : `${pkg.relativePath}/package.json`;
        const rules = [...context.model.boundaries, ...extraBoundaries];
        for (const dep of pkg.internalDependencies) {
          if (dep.evidence === 'name-match') continue;
          const targetPkg = context.workspace.packages.find(
            (item) => item.relativePath === dep.targetPath,
          );
          if (!targetPkg) continue;
          const toRep = packageRepresentative.get(targetPkg.relativePath) ?? {
            file:
              targetPkg.relativePath === '.'
                ? 'package.json'
                : `${targetPkg.relativePath}/package.json`,
            packagePath: targetPkg.relativePath,
            ...(targetPkg.name ? { packageName: targetPkg.name } : {}),
            packageRelativeFile: 'package.json',
            isPublicApi: false,
            isInternal: false,
            publicApiExpected: false,
          };
          for (const boundary of rules) {
            const fromSelectors = asArray(boundary.from);
            if (!boundaryMatches(fromRep, fromSelectors)) continue;
            const forbiddenByDisallow =
              boundary.disallow !== undefined &&
              boundaryMatches(toRep, boundary.disallow);
            const forbiddenByAllow =
              boundary.allow !== undefined &&
              pkg.relativePath !== targetPkg.relativePath &&
              !boundaryMatches(toRep, boundary.allow);
            if (forbiddenByDisallow || forbiddenByAllow) {
              violations.push({
                file: manifestFile,
                line: 1,
                column: 1,
                target: targetPkg.relativePath,
                message:
                  boundary.message ??
                  `Package "${pkg.name ?? pkg.relativePath}" declares forbidden dependency "${dep.name}" (${targetPkg.relativePath}) in ${dep.section}.`,
                remediation: `Remove "${dep.name}" from ${manifestFile} (${dep.section}) or update the package boundary policy.`,
                fingerprintKey: `pkg-boundary:${dep.section}:${dep.name}`,
                evidence: {
                  file: manifestFile,
                  target: targetPkg.relativePath,
                  specifier: dep.name,
                  edgeKind: 'depends-on',
                  dependencyKind: 'unknown',
                },
              });
              break;
            }
          }
        }
      }

      return violations;
    },
  };

// 3. no-cross-feature-imports
interface CrossSliceOptions {
  allow: Array<{ from: string; to: string }>;
  ignoreTypeOnly: boolean;
  allowPublicApi: boolean;
}
export const noCrossFeatureImportsRule: TypedArchitectureRule<CrossSliceOptions> =
  {
    id: 'no-cross-feature-imports',
    description: 'Disallow direct imports between distinct feature slices.',
    category: 'boundaries',
    defaultSeverity: 'error',
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        allow: {
          type: 'array',
          description: 'Explicitly permitted { from, to } feature slice pairs.',
        },
        ignoreTypeOnly: {
          type: 'boolean',
          description: 'Allow type-only imports across features.',
          default: false,
        },
        allowPublicApi: {
          type: 'boolean',
          description:
            'Allow imports that target the other feature public API.',
          default: false,
        },
      },
    },
    docs: {
      summary:
        'Keeps feature slices decoupled by preventing cross-feature imports.',
      rationale:
        'Feature isolation prevents cascading changes and allows features to evolve independently.',
      validExamples: ['features/auth/login.ts -> shared/http.ts'],
      invalidExamples: [
        'features/cart/checkout.ts -> features/auth/session.ts',
      ],
    },
    validateOptions(raw) {
      const parsed = validateAgainstOptionSchema(this.id, this.schema, raw);
      return {
        allow: validateSliceExceptionList(this.id, parsed.allow),
        ignoreTypeOnly: (parsed.ignoreTypeOnly as boolean | undefined) ?? false,
        allowPublicApi: (parsed.allowPublicApi as boolean | undefined) ?? false,
      };
    },
    evaluate(context) {
      const violations: RuleDraftViolation[] = [];
      const { allow, ignoreTypeOnly, allowPublicApi } = context.options;
      const { classifications } = context.classification;

      for (const edge of context.analysis.edges) {
        if (!context.activeFiles.has(edge.from)) continue;
        if (edge.resolution !== 'resolved' || !edge.to) continue;
        if (ignoreTypeOnly && isTypeOnlyEdge(edge)) continue;
        const fromClass = classifications.get(edge.from);
        const toClass = classifications.get(edge.to);
        if (!fromClass?.feature || !toClass?.feature) continue;
        if (fromClass.feature === toClass.feature) continue;
        // In multi-layer sliced architectures (e.g., FSD), upper layers may import lower-layer slices.
        if (
          fromClass.layer &&
          toClass.layer &&
          fromClass.layer !== toClass.layer
        )
          continue;
        if (allowPublicApi && toClass.isPublicApi && !toClass.isInternal)
          continue;
        if (
          allow.some(
            (entry) =>
              entry.from === fromClass.featureName &&
              entry.to === toClass.featureName,
          )
        )
          continue;

        violations.push({
          ...edgeLocation(edge),
          target: edge.to,
          message: `Cross-feature import from "${fromClass.featureName}" (${edge.from}) to "${toClass.featureName}" (${edge.to}).`,
          remediation:
            'Move shared logic to a shared/entity layer or compose both features at the app/page level.',
          evidence: {
            ...edgeLocation(edge),
            target: edge.to,
            specifier: edge.specifier,
            edgeKind: edge.kind,
            dependencyKind: edgeDependencyKind(edge),
          },
        });
      }
      return violations;
    },
  };

// 4. no-cross-domain-imports
export const noCrossDomainImportsRule: TypedArchitectureRule<CrossSliceOptions> =
  {
    id: 'no-cross-domain-imports',
    description: 'Disallow direct imports between distinct domain boundaries.',
    category: 'boundaries',
    defaultSeverity: 'error',
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        allow: {
          type: 'array',
          description: 'Explicitly permitted { from, to } domain pairs.',
        },
        ignoreTypeOnly: {
          type: 'boolean',
          description: 'Allow type-only imports across domains.',
          default: false,
        },
        allowPublicApi: {
          type: 'boolean',
          description: 'Allow imports targeting the other domain public API.',
          default: false,
        },
      },
    },
    docs: {
      summary:
        'Prevents bounded contexts / domains from coupling directly to other domains.',
      rationale:
        'Preserves domain boundaries and prevents cross-domain model leakage.',
      validExamples: ['domains/orders/order.ts -> shared/money.ts'],
      invalidExamples: ['domains/orders/order.ts -> domains/users/user.ts'],
    },
    validateOptions(raw) {
      const parsed = validateAgainstOptionSchema(this.id, this.schema, raw);
      return {
        allow: validateSliceExceptionList(this.id, parsed.allow),
        ignoreTypeOnly: (parsed.ignoreTypeOnly as boolean | undefined) ?? false,
        allowPublicApi: (parsed.allowPublicApi as boolean | undefined) ?? false,
      };
    },
    evaluate(context) {
      const violations: RuleDraftViolation[] = [];
      const { allow, ignoreTypeOnly, allowPublicApi } = context.options;
      const { classifications } = context.classification;

      for (const edge of context.analysis.edges) {
        if (!context.activeFiles.has(edge.from)) continue;
        if (edge.resolution !== 'resolved' || !edge.to) continue;
        if (ignoreTypeOnly && isTypeOnlyEdge(edge)) continue;
        const fromClass = classifications.get(edge.from);
        const toClass = classifications.get(edge.to);
        if (!fromClass?.domain || !toClass?.domain) continue;
        if (fromClass.domain === toClass.domain) continue;
        if (allowPublicApi && toClass.isPublicApi && !toClass.isInternal)
          continue;
        if (
          allow.some(
            (entry) =>
              entry.from === fromClass.domainName &&
              entry.to === toClass.domainName,
          )
        )
          continue;

        violations.push({
          ...edgeLocation(edge),
          target: edge.to,
          message: `Cross-domain import from "${fromClass.domainName}" (${edge.from}) to "${toClass.domainName}" (${edge.to}).`,
          remediation:
            'Communicate across domains via shared kernel contracts, application orchestration, or configured public APIs.',
          evidence: {
            ...edgeLocation(edge),
            target: edge.to,
            specifier: edge.specifier,
            edgeKind: edge.kind,
            dependencyKind: edgeDependencyKind(edge),
          },
        });
      }
      return violations;
    },
  };

// 5. no-layer-violations
interface LayerViolationOptions {
  allowSameLayer: boolean;
  ignoreTypeOnly: boolean;
}
export const noLayerViolationsRule: TypedArchitectureRule<LayerViolationOptions> =
  {
    id: 'no-layer-violations',
    description:
      'Enforce configured architectural layer dependency directions.',
    category: 'boundaries',
    defaultSeverity: 'error',
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        allowSameLayer: {
          type: 'boolean',
          description:
            'Allow dependencies within the same architectural layer.',
          default: true,
        },
        ignoreTypeOnly: {
          type: 'boolean',
          description: 'Ignore type-only imports across layers.',
          default: false,
        },
      },
    },
    docs: {
      summary:
        'Validates that imports follow top-down / inward layer dependency hierarchy.',
      rationale:
        'Lower or inner layers must remain independent of higher or outer layers.',
      validExamples: [
        'presentation/view.ts -> application/service.ts -> domain/entity.ts',
      ],
      invalidExamples: ['domain/entity.ts -> presentation/view.ts'],
    },
    validateOptions(raw) {
      const parsed = validateAgainstOptionSchema(this.id, this.schema, raw);
      return {
        allowSameLayer: (parsed.allowSameLayer as boolean | undefined) ?? true,
        ignoreTypeOnly: (parsed.ignoreTypeOnly as boolean | undefined) ?? false,
      };
    },
    evaluate(context) {
      const violations: RuleDraftViolation[] = [];
      const { allowSameLayer, ignoreTypeOnly } = context.options;
      const { classifications, modelByFile } = context.classification;

      for (const edge of context.analysis.edges) {
        if (!context.activeFiles.has(edge.from)) continue;
        if (edge.resolution !== 'resolved' || !edge.to) continue;
        if (ignoreTypeOnly && isTypeOnlyEdge(edge)) continue;
        const fromClass = classifications.get(edge.from);
        const toClass = classifications.get(edge.to);
        if (
          !fromClass?.layer ||
          !toClass?.layer ||
          fromClass.layerRank === undefined ||
          toClass.layerRank === undefined
        )
          continue;

        const model = modelByFile.get(edge.from) ?? context.model;
        const fromLayerDef = model.layers.find(
          (layer) => layer.name === fromClass.layer,
        );
        if (!fromLayerDef) continue;

        let violationMsg: string | undefined;
        if (fromLayerDef.disallowedTargets?.includes(toClass.layer)) {
          violationMsg = `Layer "${fromClass.layer}" is disallowed from importing layer "${toClass.layer}".`;
        } else if (fromLayerDef.allowedTargets) {
          if (
            fromClass.layer !== toClass.layer &&
            !fromLayerDef.allowedTargets.includes(toClass.layer)
          ) {
            violationMsg = `Layer "${fromClass.layer}" may only import [${fromLayerDef.allowedTargets.join(', ') || 'none'}], not "${toClass.layer}".`;
          }
        } else if (toClass.layerRank < fromClass.layerRank) {
          violationMsg = `Layer "${fromClass.layer}" (rank ${fromClass.layerRank}) cannot import higher/outer layer "${toClass.layer}" (rank ${toClass.layerRank}).`;
        }

        if (
          !violationMsg &&
          fromClass.layer === toClass.layer &&
          edge.from !== edge.to &&
          (!allowSameLayer || !fromLayerDef.allowSameLayer)
        ) {
          violationMsg = `Same-layer import within "${fromClass.layer}" is disallowed.`;
        }

        if (violationMsg) {
          violations.push({
            ...edgeLocation(edge),
            target: edge.to,
            message: `${violationMsg} (${edge.from} -> ${edge.to})`,
            remediation:
              'Depend only on permitted downstream/inner layers or extract shared abstractions into a lower layer.',
            fingerprintKey: `layer:${fromClass.layer}->${toClass.layer}`,
            evidence: {
              ...edgeLocation(edge),
              target: edge.to,
              specifier: edge.specifier,
              edgeKind: edge.kind,
              dependencyKind: edgeDependencyKind(edge),
            },
          });
        }
      }
      return violations;
    },
  };

// 6. enforce-public-api
interface EnforcePublicApiOptions {
  ignoreTypeOnly: boolean;
  checkPackages: boolean;
  checkModules: boolean;
  publicApi: string[];
}
export const enforcePublicApiRule: TypedArchitectureRule<EnforcePublicApiOptions> =
  {
    id: 'enforce-public-api',
    description:
      'Require cross-module, cross-slice, and cross-package imports to target declared public API entrypoints.',
    category: 'boundaries',
    defaultSeverity: 'error',
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ignoreTypeOnly: {
          type: 'boolean',
          description:
            'Allow type-only imports to bypass public API restrictions.',
          default: false,
        },
        checkPackages: {
          type: 'boolean',
          description:
            'Enforce package public entrypoints across workspace packages.',
          default: true,
        },
        checkModules: {
          type: 'boolean',
          description:
            'Enforce module/feature/domain public entrypoints within packages.',
          default: true,
        },
        publicApi: {
          type: 'array',
          description:
            'Additional glob patterns treated as valid public API entrypoints.',
        },
      },
    },
    docs: {
      summary:
        'Prevents consumers from bypassing barrel files, package exports, or public API modules.',
      rationale:
        'Encapsulating internal files behind explicit public entrypoints prevents accidental coupling to private implementation details.',
      validExamples: [
        'import { x } from "@pkg/core";',
        'import { Auth } from "../features/auth/index.js";',
      ],
      invalidExamples: [
        'import { helper } from "../../core/src/internal/helper.js";',
      ],
    },
    validateOptions(raw) {
      const parsed = validateAgainstOptionSchema(this.id, this.schema, raw);
      return {
        ignoreTypeOnly: (parsed.ignoreTypeOnly as boolean | undefined) ?? false,
        checkPackages: (parsed.checkPackages as boolean | undefined) ?? true,
        checkModules: (parsed.checkModules as boolean | undefined) ?? true,
        publicApi:
          parsed.publicApi !== undefined
            ? assertStringArray(this.id, 'publicApi', parsed.publicApi)
            : [],
      };
    },
    evaluate(context) {
      const violations: RuleDraftViolation[] = [];
      const { ignoreTypeOnly, checkPackages, checkModules, publicApi } =
        context.options;
      const { classifications, packagePublicFiles } = context.classification;

      for (const edge of context.analysis.edges) {
        if (!context.activeFiles.has(edge.from)) continue;
        if (edge.resolution !== 'resolved' || !edge.to) continue;
        if (ignoreTypeOnly && isTypeOnlyEdge(edge)) continue;
        const fromClass = classifications.get(edge.from);
        const toClass = classifications.get(edge.to);
        if (!fromClass || !toClass) continue;

        const matchesExtraPublic =
          publicApi.length > 0 &&
          (matchesAnyGlob(publicApi, edge.to) ||
            matchesAnyGlob(publicApi, toClass.packageRelativeFile) ||
            matchesAnyGlob(publicApi, path.posix.basename(edge.to)));

        const crossPackage = fromClass.packagePath !== toClass.packagePath;
        if (crossPackage && checkPackages) {
          // Explicit workspace package.json exports resolution already verified exported subpaths unless target is marked internal.
          if (edge.workspaceEvidence && !toClass.isInternal) continue;
          const pkgPublic = packagePublicFiles.get(toClass.packagePath);
          const allowedByPkg =
            (pkgPublic && pkgPublic.size > 0
              ? pkgPublic.has(edge.to)
              : toClass.isPublicApi) || matchesExtraPublic;
          if (!allowedByPkg || toClass.isInternal) {
            violations.push({
              ...edgeLocation(edge),
              target: edge.to,
              message: `Import from "${edge.from}" bypasses public API of package "${toClass.packageName ?? toClass.packagePath}" by targeting "${edge.to}".`,
              remediation: `Import through the package's public entrypoint (${toClass.packageName ?? toClass.packagePath}) instead of internal file "${edge.to}".`,
              evidence: {
                ...edgeLocation(edge),
                target: edge.to,
                specifier: edge.specifier,
                edgeKind: edge.kind,
                dependencyKind: edgeDependencyKind(edge),
              },
            });
            continue;
          }
        }

        if (!crossPackage && checkModules) {
          const crossesBoundary =
            (toClass.feature !== undefined &&
              fromClass.feature !== toClass.feature) ||
            (toClass.domain !== undefined &&
              fromClass.domain !== toClass.domain) ||
            (toClass.moduleScopeKey !== undefined &&
              fromClass.moduleScopeKey !== toClass.moduleScopeKey);
          if (!crossesBoundary || !toClass.publicApiExpected) continue;
          if (
            toClass.isInternal ||
            (!toClass.isPublicApi && !matchesExtraPublic)
          ) {
            violations.push({
              ...edgeLocation(edge),
              target: edge.to,
              message: `Import from "${edge.from}" accesses non-public module file "${edge.to}".`,
              remediation:
                'Re-export required symbols from the target module/slice public API (e.g. index.ts) and import from there.',
              evidence: {
                ...edgeLocation(edge),
                target: edge.to,
                specifier: edge.specifier,
                edgeKind: edge.kind,
                dependencyKind: edgeDependencyKind(edge),
              },
            });
          }
        }
      }
      return violations;
    },
  };

// 7. no-deep-imports
interface DeepImportsOptions {
  maxInternalDepth: number;
  maxExternalDepth: number;
  maxParentDepth?: number;
  ignoreTypeOnly: boolean;
  allowedPackages: string[];
}
export const noDeepImportsRule: TypedArchitectureRule<DeepImportsOptions> = {
  id: 'no-deep-imports',
  description:
    'Disallow deep internal subpath imports across boundaries or into external packages.',
  category: 'boundaries',
  defaultSeverity: 'warn',
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      maxInternalDepth: {
        type: 'integer',
        minimum: 0,
        maximum: 20,
        description:
          'Maximum internal subpath depth allowed when crossing package or module boundaries.',
        default: 1,
      },
      maxExternalDepth: {
        type: 'integer',
        minimum: 0,
        maximum: 20,
        description:
          'Maximum subpath segment depth allowed on external npm packages.',
        default: 1,
      },
      maxParentDepth: {
        type: 'integer',
        minimum: 0,
        maximum: 20,
        description:
          'Optional maximum number of ../ parent directory traversals in relative imports.',
      },
      ignoreTypeOnly: {
        type: 'boolean',
        description: 'Ignore deep type-only imports.',
        default: false,
      },
      allowedPackages: {
        type: 'array',
        description: 'External packages exempt from maxExternalDepth.',
      },
    },
  },
  docs: {
    summary:
      'Prevents fragile deep imports into nested external or cross-module paths.',
    rationale:
      'Deep imports couple callers to internal directory layouts that frequently refactor.',
    validExamples: [
      'import { Button } from "ui-lib";',
      'import fp from "lodash/fp";',
    ],
    invalidExamples: [
      'import curry from "lodash/fp/curry";',
      'import { x } from "../../features/auth/internal/helpers/x";',
    ],
  },
  validateOptions(raw) {
    const parsed = validateAgainstOptionSchema(this.id, this.schema, raw);
    return {
      maxInternalDepth: (parsed.maxInternalDepth as number | undefined) ?? 1,
      maxExternalDepth: (parsed.maxExternalDepth as number | undefined) ?? 1,
      ...(parsed.maxParentDepth !== undefined
        ? { maxParentDepth: parsed.maxParentDepth as number }
        : {}),
      ignoreTypeOnly: (parsed.ignoreTypeOnly as boolean | undefined) ?? false,
      allowedPackages:
        parsed.allowedPackages !== undefined
          ? assertStringArray(
              this.id,
              'allowedPackages',
              parsed.allowedPackages,
            )
          : [],
    };
  },
  evaluate(context) {
    const violations: RuleDraftViolation[] = [];
    const {
      maxInternalDepth,
      maxExternalDepth,
      maxParentDepth,
      ignoreTypeOnly,
      allowedPackages,
    } = context.options;
    const { classifications } = context.classification;

    for (const edge of context.analysis.edges) {
      if (!context.activeFiles.has(edge.from)) continue;
      if (ignoreTypeOnly && isTypeOnlyEdge(edge)) continue;

      if (maxParentDepth !== undefined && edge.specifier.startsWith('../')) {
        const segments = edge.specifier.split('/');
        let count = 0;
        while (segments[count] === '..') count++;
        if (count > maxParentDepth) {
          violations.push({
            ...edgeLocation(edge),
            target: edge.to ?? edge.specifier,
            message: `Deep relative parent import "${edge.specifier}" traverses ${count} levels (max ${maxParentDepth}).`,
            remediation:
              'Use a configured path alias, workspace package import, or restructure nearby modules.',
            fingerprintKey: 'deep-parent',
            evidence: {
              ...edgeLocation(edge),
              target: edge.to ?? edge.specifier,
              specifier: edge.specifier,
              edgeKind: edge.kind,
              dependencyKind: edgeDependencyKind(edge),
            },
          });
          continue;
        }
      }

      if (edge.resolution === 'external') {
        const parsed = parseExternalSpecifier(edge.specifier);
        if (
          !parsed.isBuiltinModule &&
          !allowedPackages.includes(parsed.packageName) &&
          parsed.subpathDepth > maxExternalDepth
        ) {
          violations.push({
            ...edgeLocation(edge),
            target: edge.specifier,
            message: `Deep external import "${edge.specifier}" has subpath depth ${parsed.subpathDepth} (max ${maxExternalDepth}).`,
            remediation: `Import from "${parsed.packageName}" top-level or documented shallow subpath.`,
            fingerprintKey: 'deep-external',
            evidence: {
              ...edgeLocation(edge),
              target: edge.specifier,
              specifier: edge.specifier,
              edgeKind: edge.kind,
              dependencyKind: edgeDependencyKind(edge),
            },
          });
        }
        continue;
      }

      if (
        edge.resolution !== 'resolved' ||
        !edge.to ||
        edge.workspaceEvidence
      ) {
        continue;
      }

      const fromClass = classifications.get(edge.from);
      const toClass = classifications.get(edge.to);
      if (!fromClass || !toClass) continue;

      const crossesBoundary =
        fromClass.packagePath !== toClass.packagePath ||
        (toClass.feature !== undefined &&
          fromClass.feature !== toClass.feature) ||
        (toClass.domain !== undefined && fromClass.domain !== toClass.domain) ||
        (toClass.moduleScopeKey !== undefined &&
          fromClass.moduleScopeKey !== toClass.moduleScopeKey);
      if (!crossesBoundary || toClass.isPublicApi) continue;

      const relative = toClass.packageRelativeFile.replace(/^src\//, '');
      const segments = relative.split('/').filter(Boolean);
      const depth = Math.max(0, segments.length - 1);
      if (depth > maxInternalDepth) {
        violations.push({
          ...edgeLocation(edge),
          target: edge.to,
          message: `Deep internal import from "${edge.from}" to "${edge.to}" (depth ${depth}, max ${maxInternalDepth}).`,
          remediation:
            'Expose needed APIs at a shallower barrel or package public entrypoint.',
          fingerprintKey: 'deep-internal',
          evidence: {
            ...edgeLocation(edge),
            target: edge.to,
            specifier: edge.specifier,
            edgeKind: edge.kind,
            dependencyKind: edgeDependencyKind(edge),
          },
        });
      }
    }
    return violations;
  },
};

// 8. no-unresolved-imports
interface UnresolvedImportsOptions {
  ignorePatterns: string[];
  ignoreTypeOnly: boolean;
}
export const noUnresolvedImportsRule: TypedArchitectureRule<UnresolvedImportsOptions> =
  {
    id: 'no-unresolved-imports',
    description:
      'Disallow unresolved module specifiers in discovered source files.',
    category: 'dependencies',
    defaultSeverity: 'error',
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ignorePatterns: {
          type: 'array',
          description: 'Glob patterns of specifiers to ignore.',
        },
        ignoreTypeOnly: {
          type: 'boolean',
          description: 'Ignore unresolved type-only imports.',
          default: false,
        },
      },
    },
    docs: {
      summary:
        'Reports import/require/re-export specifiers that cannot be resolved within workspace evidence.',
      rationale:
        'Unresolved imports hide real architecture edges and can indicate broken paths or missing workspace declarations.',
      validExamples: ['import { ok } from "./existing.js";'],
      invalidExamples: ['import { missing } from "./does-not-exist.js";'],
    },
    validateOptions(raw) {
      const parsed = validateAgainstOptionSchema(this.id, this.schema, raw);
      return {
        ignorePatterns:
          parsed.ignorePatterns !== undefined
            ? assertStringArray(
                this.id,
                'ignorePatterns',
                parsed.ignorePatterns,
              )
            : [],
        ignoreTypeOnly: (parsed.ignoreTypeOnly as boolean | undefined) ?? false,
      };
    },
    evaluate(context) {
      const violations: RuleDraftViolation[] = [];
      const { ignorePatterns, ignoreTypeOnly } = context.options;
      for (const edge of context.analysis.edges) {
        if (!context.activeFiles.has(edge.from)) continue;
        if (edge.resolution !== 'unresolved') continue;
        if (ignoreTypeOnly && isTypeOnlyEdge(edge)) continue;
        if (
          ignorePatterns.length > 0 &&
          matchesAnyGlob(ignorePatterns, edge.specifier)
        )
          continue;

        violations.push({
          ...edgeLocation(edge),
          target: edge.specifier,
          message: `Unresolved import "${edge.specifier}" in "${edge.from}".`,
          remediation:
            'Verify the target path exists, add explicit workspace dependency declarations in package.json, or check tsconfig paths.',
          evidence: {
            ...edgeLocation(edge),
            target: edge.specifier,
            specifier: edge.specifier,
            edgeKind: edge.kind,
            dependencyKind: edgeDependencyKind(edge),
          },
        });
      }
      return violations;
    },
  };

// 9. file-naming-convention
interface NamingOptions {
  rules: NamingRuleConfig[];
  defaultStyle?: NamingStyle;
  ignore: string[];
}
export const fileNamingConventionRule: TypedArchitectureRule<NamingOptions> = {
  id: 'file-naming-convention',
  description:
    'Enforce configured naming conventions for discovered source files.',
  category: 'naming',
  defaultSeverity: 'warn',
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      rules: {
        type: 'array',
        description:
          'Scoped naming convention rules merged with architecture.naming.files.',
      },
      defaultStyle: {
        type: 'string',
        enum: NAMING_STYLES,
        description: 'Default naming style applied to files not ignored.',
      },
      ignore: {
        type: 'array',
        description: 'Glob patterns for files excluded from naming checks.',
      },
    },
  },
  docs: {
    summary:
      'Validates source file base names against case styles, prefixes, suffixes, or regexes.',
    rationale:
      'Consistent file naming makes architectural roles immediately recognizable.',
    validExamples: [
      'user-profile.ts (kebab-case)',
      'UserCard.tsx (PascalCase)',
    ],
    invalidExamples: ['userProfile.ts when kebab-case is configured'],
  },
  validateOptions(raw) {
    const parsed = validateAgainstOptionSchema(this.id, this.schema, raw);
    return {
      rules: validateNamingRules(this.id, parsed.rules),
      ...(parsed.defaultStyle
        ? { defaultStyle: parsed.defaultStyle as NamingStyle }
        : {}),
      ignore:
        parsed.ignore !== undefined
          ? assertStringArray(this.id, 'ignore', parsed.ignore)
          : [],
    };
  },
  evaluate(context) {
    const violations: RuleDraftViolation[] = [];
    const { rules: optionRules, defaultStyle, ignore } = context.options;
    const regexCache = new Map<
      string,
      ReturnType<typeof assertNonEmptyRegExp>
    >();

    for (const file of context.activeFiles) {
      const cls = context.classification.classifications.get(file);
      const model =
        context.classification.modelByFile.get(file) ?? context.model;
      const rules = [...(model.naming.files ?? []), ...optionRules];
      if (rules.length === 0 && !defaultStyle) continue;
      if (ignore.length > 0 && matchesAnyGlob(ignore, file)) continue;

      const pkgRel = cls?.packageRelativeFile ?? file;
      const base = path.posix.basename(file);

      let matchedRule: NamingRuleConfig | undefined;
      for (const rule of rules) {
        const ignoreList = asArray(rule.ignore);
        if (
          ignoreList.length > 0 &&
          (matchesAnyGlob(ignoreList, file) ||
            matchesAnyGlob(ignoreList, pkgRel))
        )
          continue;
        const matchList = asArray(rule.match);
        if (
          matchList.length === 0 ||
          matchesAnyGlob(matchList, file) ||
          matchesAnyGlob(matchList, pkgRel)
        ) {
          matchedRule = rule;
        }
      }

      const activeRule: NamingRuleConfig | undefined =
        matchedRule ?? (defaultStyle ? { style: defaultStyle } : undefined);
      if (!activeRule) continue;

      const stripAll = activeRule.stripAllExtensions ?? true;
      const stem = stripAll
        ? base.slice(
            0,
            base.indexOf('.') === -1 ? base.length : base.indexOf('.'),
          )
        : base.slice(
            0,
            base.lastIndexOf('.') <= 0 ? base.length : base.lastIndexOf('.'),
          );

      if (!matchesNamingRule(stem, activeRule, regexCache)) {
        const expected =
          activeRule.regex ??
          [
            activeRule.style,
            activeRule.prefix ? `prefix "${activeRule.prefix}"` : undefined,
            activeRule.suffix ? `suffix "${activeRule.suffix}"` : undefined,
          ]
            .filter(Boolean)
            .join(', ');
        violations.push({
          file,
          line: 1,
          column: 1,
          message:
            activeRule.message ??
            `File "${file}" (${stem}) violates file naming convention (${expected}).`,
          remediation: `Rename "${base}" to match ${expected}.`,
          fingerprintKey: `file-naming:${expected}`,
          evidence: {
            file,
            line: 1,
            column: 1,
            details: { stem, expected },
          },
        });
      }
    }
    return violations;
  },
};

// 10. directory-naming-convention
export const directoryNamingConventionRule: TypedArchitectureRule<NamingOptions> =
  {
    id: 'directory-naming-convention',
    description:
      'Enforce configured naming conventions for directories containing source files.',
    category: 'naming',
    defaultSeverity: 'warn',
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        rules: {
          type: 'array',
          description:
            'Scoped directory naming rules merged with architecture.naming.directories.',
        },
        defaultStyle: {
          type: 'string',
          enum: NAMING_STYLES,
          description: 'Default naming style for directory segments.',
        },
        ignore: {
          type: 'array',
          description: 'Glob patterns for directories excluded from checks.',
        },
      },
    },
    docs: {
      summary:
        'Validates directory names across discovered files against configured naming conventions.',
      rationale:
        'Consistent directory casing prevents cross-platform case-sensitivity issues and clarifies module layout.',
      validExamples: ['src/user-settings/index.ts (kebab-case)'],
      invalidExamples: [
        'src/userSettings/index.ts when kebab-case is configured',
      ],
    },
    validateOptions(raw) {
      const parsed = validateAgainstOptionSchema(this.id, this.schema, raw);
      return {
        rules: validateNamingRules(this.id, parsed.rules),
        ...(parsed.defaultStyle
          ? { defaultStyle: parsed.defaultStyle as NamingStyle }
          : {}),
        ignore:
          parsed.ignore !== undefined
            ? assertStringArray(this.id, 'ignore', parsed.ignore)
            : [],
      };
    },
    evaluate(context) {
      const violations: RuleDraftViolation[] = [];
      const { rules: optionRules, defaultStyle, ignore } = context.options;
      const regexCache = new Map<
        string,
        ReturnType<typeof assertNonEmptyRegExp>
      >();

      const directories = new Map<string, string>();
      for (const file of context.activeFiles) {
        const dir = path.posix.dirname(file);
        if (dir === '.') continue;
        const parts = dir.split('/');
        let current = '';
        for (const part of parts) {
          current = current ? `${current}/${part}` : part;
          if (!directories.has(current)) directories.set(current, file);
        }
      }

      for (const [dir, sampleFile] of [...directories.entries()].sort(
        ([a], [b]) => a.localeCompare(b, 'en'),
      )) {
        const model =
          context.classification.modelByFile.get(sampleFile) ?? context.model;
        const rules = [...(model.naming.directories ?? []), ...optionRules];
        if (rules.length === 0 && !defaultStyle) continue;
        if (ignore.length > 0 && matchesAnyGlob(ignore, dir)) continue;

        let matchedRule: NamingRuleConfig | undefined;
        for (const rule of rules) {
          const ignoreList = asArray(rule.ignore);
          if (ignoreList.length > 0 && matchesAnyGlob(ignoreList, dir))
            continue;
          const matchList = asArray(rule.match);
          if (matchList.length === 0 || matchesAnyGlob(matchList, dir)) {
            matchedRule = rule;
          }
        }

        const activeRule: NamingRuleConfig | undefined =
          matchedRule ?? (defaultStyle ? { style: defaultStyle } : undefined);
        if (!activeRule) continue;

        const segment = path.posix.basename(dir);
        if (!matchesNamingRule(segment, activeRule, regexCache)) {
          const expected =
            activeRule.regex ??
            [
              activeRule.style,
              activeRule.prefix ? `prefix "${activeRule.prefix}"` : undefined,
              activeRule.suffix ? `suffix "${activeRule.suffix}"` : undefined,
            ]
              .filter(Boolean)
              .join(', ');
          violations.push({
            file: dir,
            line: 1,
            column: 1,
            message:
              activeRule.message ??
              `Directory "${dir}" (${segment}) violates directory naming convention (${expected}).`,
            remediation: `Rename directory "${segment}" to match ${expected}.`,
            fingerprintKey: `dir-naming:${expected}`,
            evidence: {
              file: dir,
              line: 1,
              column: 1,
              details: { segment, expected },
            },
          });
        }
      }
      return violations;
    },
  };

// 11. max-module-dependencies
interface MaxDependenciesOptions {
  max: number;
  ignoreTypeOnly: boolean;
  includeExternal: boolean;
}
export const maxModuleDependenciesRule: TypedArchitectureRule<MaxDependenciesOptions> =
  {
    id: 'max-module-dependencies',
    description:
      'Limit the maximum number of outgoing dependencies from a single module or package.',
    category: 'complexity',
    defaultSeverity: 'warn',
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        max: {
          type: 'integer',
          minimum: 0,
          maximum: 1000,
          description: 'Maximum distinct outgoing dependencies per module.',
          default: 10,
        },
        ignoreTypeOnly: {
          type: 'boolean',
          description: 'Exclude type-only dependencies from the count.',
          default: false,
        },
        includeExternal: {
          type: 'boolean',
          description: 'Include external npm package imports in the count.',
          default: true,
        },
      },
    },
    docs: {
      summary:
        'Guards against high-fan-out modules that couple to too many modules or external packages.',
      rationale:
        'Modules with excessive outgoing dependencies become brittle and hard to test.',
    },
    validateOptions(raw) {
      const parsed = validateAgainstOptionSchema(this.id, this.schema, raw);
      return {
        max: (parsed.max as number | undefined) ?? 10,
        ignoreTypeOnly: (parsed.ignoreTypeOnly as boolean | undefined) ?? false,
        includeExternal:
          (parsed.includeExternal as boolean | undefined) ?? true,
      };
    },
    evaluate(context) {
      const violations: RuleDraftViolation[] = [];
      const { max, ignoreTypeOnly, includeExternal } = context.options;
      const { classifications } = context.classification;

      const moduleDeps = new Map<
        string,
        { label: string; representativeFile: string; targets: Set<string> }
      >();
      const activeUnits = new Map<string, string>();
      for (const file of context.activeFiles) {
        const cls = classifications.get(file);
        if (!cls) continue;
        const key =
          cls.feature ??
          cls.domain ??
          cls.moduleScopeKey ??
          `pkg:${cls.packagePath}`;
        if (!activeUnits.has(key)) activeUnits.set(key, file);
      }
      for (const edge of context.analysis.edges) {
        if (ignoreTypeOnly && isTypeOnlyEdge(edge)) continue;
        const fromClass = classifications.get(edge.from);
        if (!fromClass) continue;

        const unitKey =
          fromClass.feature ??
          fromClass.domain ??
          fromClass.moduleScopeKey ??
          `pkg:${fromClass.packagePath}`;
        const unitLabel =
          fromClass.featureName ??
          fromClass.domainName ??
          fromClass.module ??
          fromClass.packageName ??
          fromClass.packagePath;

        const representativeFile = activeUnits.get(unitKey);
        if (!representativeFile) continue;

        let bucket = moduleDeps.get(unitKey);
        if (!bucket) {
          bucket = {
            label: unitLabel,
            representativeFile,
            targets: new Set(),
          };
          moduleDeps.set(unitKey, bucket);
        }

        if (edge.resolution === 'external') {
          if (!includeExternal) continue;
          const parsed = parseExternalSpecifier(edge.specifier);
          bucket.targets.add(`ext:${parsed.packageName}`);
          continue;
        }
        if (edge.resolution !== 'resolved' || !edge.to) continue;
        const toClass = classifications.get(edge.to);
        if (!toClass) continue;
        const targetUnitKey =
          toClass.feature ??
          toClass.domain ??
          toClass.moduleScopeKey ??
          `pkg:${toClass.packagePath}`;
        if (targetUnitKey === unitKey) continue;
        bucket.targets.add(targetUnitKey);
      }

      for (const [unitKey, bucket] of [...moduleDeps.entries()].sort(
        ([a], [b]) => a.localeCompare(b, 'en'),
      )) {
        if (bucket.targets.size > max) {
          violations.push({
            file: bucket.representativeFile,
            line: 1,
            column: 1,
            message: `Module "${bucket.label}" (${unitKey}) has ${bucket.targets.size} outgoing dependencies (max ${max}).`,
            remediation:
              'Split responsibilities or introduce an orchestration facade to reduce module fan-out.',
            fingerprintKey: `max-mod-deps:${unitKey}`,
            evidence: {
              file: bucket.representativeFile,
              details: {
                module: unitKey,
                count: bucket.targets.size,
                max,
                dependencies: [...bucket.targets].sort((a, b) =>
                  a.localeCompare(b, 'en'),
                ),
              },
            },
          });
        }
      }
      return violations;
    },
  };

// 12. max-file-dependencies
export const maxFileDependenciesRule: TypedArchitectureRule<MaxDependenciesOptions> =
  {
    id: 'max-file-dependencies',
    description:
      'Limit the maximum number of outgoing dependencies in a single file.',
    category: 'complexity',
    defaultSeverity: 'warn',
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        max: {
          type: 'integer',
          minimum: 0,
          maximum: 1000,
          description: 'Maximum distinct outgoing dependencies per file.',
          default: 15,
        },
        ignoreTypeOnly: {
          type: 'boolean',
          description: 'Exclude type-only dependencies from the count.',
          default: false,
        },
        includeExternal: {
          type: 'boolean',
          description: 'Include external dependencies in the count.',
          default: true,
        },
      },
    },
    docs: {
      summary: 'Detects files with excessive import fan-out.',
      rationale:
        'Files importing many modules often mix unrelated responsibilities.',
    },
    validateOptions(raw) {
      const parsed = validateAgainstOptionSchema(this.id, this.schema, raw);
      return {
        max: (parsed.max as number | undefined) ?? 15,
        ignoreTypeOnly: (parsed.ignoreTypeOnly as boolean | undefined) ?? false,
        includeExternal:
          (parsed.includeExternal as boolean | undefined) ?? true,
      };
    },
    evaluate(context) {
      const violations: RuleDraftViolation[] = [];
      const { max, ignoreTypeOnly, includeExternal } = context.options;
      const perFile = new Map<string, Set<string>>();

      for (const edge of context.analysis.edges) {
        if (!context.activeFiles.has(edge.from)) continue;
        if (ignoreTypeOnly && isTypeOnlyEdge(edge)) continue;
        if (edge.resolution === 'external' && !includeExternal) continue;
        const key =
          edge.resolution === 'resolved' && edge.to
            ? `file:${edge.to}`
            : `spec:${edge.specifier}`;
        const set = perFile.get(edge.from) ?? new Set<string>();
        set.add(key);
        perFile.set(edge.from, set);
      }

      for (const [file, deps] of [...perFile.entries()].sort(([a], [b]) =>
        a.localeCompare(b, 'en'),
      )) {
        if (deps.size > max) {
          violations.push({
            file,
            line: 1,
            column: 1,
            message: `File "${file}" has ${deps.size} outgoing dependencies (max ${max}).`,
            remediation:
              'Decompose the file into smaller, focused modules with fewer direct dependencies.',
            fingerprintKey: 'max-file-deps',
            evidence: {
              file,
              details: { count: deps.size, max },
            },
          });
        }
      }
      return violations;
    },
  };

// 13. restricted-external-dependencies
interface DisallowExternalEntry {
  package: string;
  from?: string[];
  message?: string;
  allowTypeOnly?: boolean;
}
interface AllowOnlyExternalEntry {
  from: string[];
  packages: string[];
  allowTypeOnly?: boolean;
  message?: string;
}
interface RestrictedExternalOptions {
  disallow: DisallowExternalEntry[];
  allowOnly: AllowOnlyExternalEntry[];
  ignoreTypeOnly: boolean;
  checkManifests: boolean;
}
export const restrictedExternalDependenciesRule: TypedArchitectureRule<RestrictedExternalOptions> =
  {
    id: 'restricted-external-dependencies',
    description:
      'Restrict external package or runtime builtin usage globally or within specific modules, layers, or packages.',
    category: 'boundaries',
    defaultSeverity: 'error',
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        disallow: {
          type: 'array',
          description:
            'List of package patterns or { package, from?, message?, allowTypeOnly? } restrictions.',
        },
        allowOnly: {
          type: 'array',
          description:
            'List of { from, packages, allowTypeOnly?, message? } allowlists for restricted scopes.',
        },
        ignoreTypeOnly: {
          type: 'boolean',
          description: 'Ignore type-only external imports.',
          default: false,
        },
        checkManifests: {
          type: 'boolean',
          description:
            'Also validate package.json dependencies against disallow entries.',
          default: false,
        },
      },
    },
    docs: {
      summary:
        'Prevents unwanted external packages from entering pure layers (like domain) or restricted packages.',
      rationale:
        'Protects core domain logic from framework lock-in and enforces approved dependency choices.',
      validExamples: ['adapters/http.ts -> axios'],
      invalidExamples: [
        'domain/order.ts -> axios (when domain restricts external HTTP clients)',
      ],
    },
    validateOptions(raw) {
      const parsed = validateAgainstOptionSchema(this.id, this.schema, raw);
      const disallowRaw = parsed.disallow ?? [];
      if (!Array.isArray(disallowRaw)) {
        throw new Error(
          `Invalid "disallow" for rule "${this.id}": expected array`,
        );
      }
      const disallow: DisallowExternalEntry[] = disallowRaw.map(
        (entry, idx) => {
          if (typeof entry === 'string') return { package: entry };
          if (!isPlainObject(entry) || typeof entry.package !== 'string') {
            throw new Error(
              `Invalid disallow[${idx}] for rule "${this.id}": expected string or { package }`,
            );
          }
          return {
            package: entry.package,
            ...(entry.from !== undefined
              ? {
                  from:
                    typeof entry.from === 'string'
                      ? [entry.from]
                      : assertStringArray(
                          this.id,
                          `disallow[${idx}].from`,
                          entry.from,
                        ),
                }
              : {}),
            ...(typeof entry.message === 'string'
              ? { message: entry.message }
              : {}),
            ...(typeof entry.allowTypeOnly === 'boolean'
              ? { allowTypeOnly: entry.allowTypeOnly }
              : {}),
          };
        },
      );

      const allowOnlyRaw = parsed.allowOnly ?? [];
      if (!Array.isArray(allowOnlyRaw)) {
        throw new Error(
          `Invalid "allowOnly" for rule "${this.id}": expected array`,
        );
      }
      const allowOnly: AllowOnlyExternalEntry[] = allowOnlyRaw.map(
        (entry, idx) => {
          if (
            !isPlainObject(entry) ||
            entry.from === undefined ||
            entry.packages === undefined
          ) {
            throw new Error(
              `Invalid allowOnly[${idx}] for rule "${this.id}": expected { from, packages }`,
            );
          }
          return {
            from:
              typeof entry.from === 'string'
                ? [entry.from]
                : assertStringArray(
                    this.id,
                    `allowOnly[${idx}].from`,
                    entry.from,
                  ),
            packages: assertStringArray(
              this.id,
              `allowOnly[${idx}].packages`,
              entry.packages,
            ),
            ...(typeof entry.allowTypeOnly === 'boolean'
              ? { allowTypeOnly: entry.allowTypeOnly }
              : {}),
            ...(typeof entry.message === 'string'
              ? { message: entry.message }
              : {}),
          };
        },
      );

      return {
        disallow,
        allowOnly,
        ignoreTypeOnly: (parsed.ignoreTypeOnly as boolean | undefined) ?? false,
        checkManifests: (parsed.checkManifests as boolean | undefined) ?? false,
      };
    },
    evaluate(context) {
      const violations: RuleDraftViolation[] = [];
      const { disallow, allowOnly, ignoreTypeOnly, checkManifests } =
        context.options;
      if (disallow.length === 0 && allowOnly.length === 0) return violations;

      const { classifications } = context.classification;

      for (const edge of context.analysis.edges) {
        if (!context.activeFiles.has(edge.from)) continue;
        if (edge.resolution !== 'external') continue;
        if (ignoreTypeOnly && isTypeOnlyEdge(edge)) continue;
        const fromClass = classifications.get(edge.from);
        if (!fromClass) continue;

        const { packageName } = parseExternalSpecifier(edge.specifier);
        const matchesPkg = (pattern: string) =>
          getGlobMatcher(pattern)(packageName) ||
          getGlobMatcher(pattern)(edge.specifier);

        for (const rule of disallow) {
          if (rule.allowTypeOnly && isTypeOnlyEdge(edge)) continue;
          if (rule.from && !boundaryMatches(fromClass, rule.from)) continue;
          if (matchesPkg(rule.package)) {
            violations.push({
              ...edgeLocation(edge),
              target: edge.specifier,
              message:
                rule.message ??
                `External dependency "${edge.specifier}" is restricted in "${edge.from}".`,
              remediation:
                'Remove the restricted dependency or encapsulate it behind an adapter outside this boundary.',
              fingerprintKey: `restricted-ext:${rule.package}`,
              evidence: {
                ...edgeLocation(edge),
                target: edge.specifier,
                specifier: edge.specifier,
                edgeKind: edge.kind,
                dependencyKind: edgeDependencyKind(edge),
              },
            });
          }
        }

        for (const rule of allowOnly) {
          if (rule.allowTypeOnly && isTypeOnlyEdge(edge)) continue;
          if (!boundaryMatches(fromClass, rule.from)) continue;
          if (!rule.packages.some(matchesPkg)) {
            violations.push({
              ...edgeLocation(edge),
              target: edge.specifier,
              message:
                rule.message ??
                `External dependency "${edge.specifier}" is not in allowed list [${rule.packages.join(', ')}] for "${edge.from}".`,
              remediation: `Use only permitted external dependencies [${rule.packages.join(', ')}] in this scope.`,
              fingerprintKey: `allow-only-ext:${rule.from.join(',')}`,
              evidence: {
                ...edgeLocation(edge),
                target: edge.specifier,
                specifier: edge.specifier,
                edgeKind: edge.kind,
                dependencyKind: edgeDependencyKind(edge),
              },
            });
          }
        }
      }

      if (checkManifests) {
        for (const pkg of context.workspace.packages) {
          const manifestFile =
            pkg.relativePath === '.'
              ? 'package.json'
              : `${pkg.relativePath}/package.json`;
          const rep: FileArchitectureClassification = {
            file: manifestFile,
            packagePath: pkg.relativePath,
            ...(pkg.name ? { packageName: pkg.name } : {}),
            packageRelativeFile: 'package.json',
            isPublicApi: false,
            isInternal: false,
            publicApiExpected: false,
          };
          for (const section of [
            'dependencies',
            'devDependencies',
            'peerDependencies',
            'optionalDependencies',
          ] as const) {
            const deps = pkg.manifest[section];
            if (!isPlainObject(deps)) continue;
            for (const depName of Object.keys(deps).sort((a, b) =>
              a.localeCompare(b, 'en'),
            )) {
              for (const rule of disallow) {
                if (rule.from && !boundaryMatches(rep, rule.from)) continue;
                if (getGlobMatcher(rule.package)(depName)) {
                  violations.push({
                    file: manifestFile,
                    line: 1,
                    column: 1,
                    target: depName,
                    message:
                      rule.message ??
                      `Package "${pkg.name ?? pkg.relativePath}" declares restricted external dependency "${depName}" in ${section}.`,
                    remediation: `Remove "${depName}" from ${manifestFile} (${section}).`,
                    fingerprintKey: `manifest-restricted:${section}:${depName}`,
                    evidence: {
                      file: manifestFile,
                      target: depName,
                      specifier: depName,
                      edgeKind: 'depends-on',
                    },
                  });
                }
              }
            }
          }
        }
      }

      return violations;
    },
  };

export const BUILTIN_ARCHITECTURE_RULES: readonly ArchitectureRule[] = [
  defineArchitectureRule(noCircularDependenciesRule),
  defineArchitectureRule(noForbiddenImportsRule),
  defineArchitectureRule(noCrossFeatureImportsRule),
  defineArchitectureRule(noCrossDomainImportsRule),
  defineArchitectureRule(noLayerViolationsRule),
  defineArchitectureRule(enforcePublicApiRule),
  defineArchitectureRule(noDeepImportsRule),
  defineArchitectureRule(noUnresolvedImportsRule),
  defineArchitectureRule(fileNamingConventionRule),
  defineArchitectureRule(directoryNamingConventionRule),
  defineArchitectureRule(maxModuleDependenciesRule),
  defineArchitectureRule(maxFileDependenciesRule),
  defineArchitectureRule(restrictedExternalDependenciesRule),
];
