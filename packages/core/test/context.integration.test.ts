import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkWorkspace } from '../src/analysis-service.js';
import { buildContext, retrieveContext } from '../src/context/index.js';
import { FrameworkAdapterRegistry } from '../src/frameworks/index.js';
import type { ArchitectureRule } from '../src/rules/types.js';
import { prepareEffectivePolicy } from '../src/rules/engine.js';

const roots: string[] = [];
function fixture(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-context-'));
  roots.push(root);
  const files: Record<string, string> = {
    'package.json': JSON.stringify({ workspaces: ['packages/*'] }),
    'archweave.config.json': JSON.stringify({
      schemaVersion: 1,
      rules: {
        'no-forbidden-imports': 'error',
        'no-unresolved-imports': 'warn',
      },
      packages: {
        'packages/app': {
          architecture: {
            modules: { feature: 'src/feature/**', shared: 'src/shared/**' },
            boundaries: [{ from: 'feature', disallow: ['shared'] }],
          },
          rules: { 'no-unresolved-imports': 'error' },
        },
      },
      overrides: [
        { files: '**/refund.ts', rules: { 'no-unresolved-imports': 'off' } },
      ],
    }),
    'packages/app/package.json': JSON.stringify({ name: 'app' }),
    'packages/app/src/feature/refund.ts':
      "import { payment } from '../shared/payment.js'; export function refund() { return payment; }",
    'packages/app/src/feature/refund.test.ts':
      'export const testRefund = true;',
    'packages/app/src/shared/payment.ts': 'export const payment = 1;',
    'packages/other/package.json': JSON.stringify({ name: 'other' }),
    'packages/other/src/index.ts': 'export const unrelated = 1;',
  };
  for (const [file, content] of Object.entries(files)) {
    const absolute = path.join(root, file);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, content);
  }
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

describe('agent context retrieval', () => {
  it('uses adapter-contributed rules when no explicit rule registry is supplied', async () => {
    const root = fixture();
    writeFileSync(
      path.join(root, 'archweave.config.json'),
      JSON.stringify({
        schemaVersion: 1,
        rules: { 'sample/no-marker': 'warn' },
      }),
    );
    const rule: ArchitectureRule = {
      id: 'sample/no-marker',
      description: 'Sample rule',
      category: 'framework',
      defaultSeverity: 'warn',
      schema: { type: 'object', additionalProperties: false, properties: {} },
      docs: { summary: 'Sample rule', rationale: 'Integration test' },
      validateOptions: () => ({}),
      evaluate: () => [],
    };
    const adapterRegistry = new FrameworkAdapterRegistry([
      {
        id: 'sample',
        detect: () => ({ adapter: 'sample', confidence: 'high', evidence: [] }),
        discoverFiles: (pkg) => pkg.files,
        rules: [rule],
      },
    ]);
    const result = await retrieveContext(
      { root, targetFiles: ['packages/app/src/feature/refund.ts'] },
      { adapterRegistry },
    );
    expect(result.files).toContainEqual(
      expect.objectContaining({ file: 'packages/app/src/feature/refund.ts' }),
    );
  });
  it('includes effective per-file settings, classification and bounded findings without configured messages', async () => {
    const root = fixture();
    const configPath = path.join(root, 'archweave.config.json');
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    config.rules['file-naming-convention'] = [
      'warn',
      { defaultStyle: 'kebab-case' },
    ];
    config.packages['packages/app'].architecture.internal = ['src/shared/**'];
    config.packages['packages/app'].architecture.naming = {
      files: [
        {
          match: 'src/shared/**',
          style: 'snake_case',
          message: 'private-config-message',
        },
      ],
    };
    config.packages['packages/app'].architecture.boundaries[0].message =
      'private-boundary-message';
    config.overrides[0].rules['file-naming-convention'] = 'off';
    writeFileSync(configPath, JSON.stringify(config));
    const report = await checkWorkspace(root);
    const context = buildContext(report, {
      root,
      targetFiles: [
        'packages/app/src/feature/refund.ts',
        'packages/app/src/shared/payment.ts',
        'packages/other/src/index.ts',
      ],
    });
    const refund = context.files.find((entry) =>
      entry.file.endsWith('feature/refund.ts'),
    );
    const payment = context.files.find((entry) =>
      entry.file.endsWith('shared/payment.ts'),
    );
    const other = context.files.find(
      (entry) => entry.file === 'packages/other/src/index.ts',
    );
    expect(refund?.effectiveRules).toEqual(
      expect.arrayContaining([
        { ruleId: 'no-unresolved-imports', severity: 'off' },
        { ruleId: 'file-naming-convention', severity: 'off' },
      ]),
    );
    expect(refund?.namingConventions).toEqual([]);
    expect(payment?.effectiveRules).toEqual(
      expect.arrayContaining([
        { ruleId: 'no-unresolved-imports', severity: 'error' },
      ]),
    );
    expect(payment?.isInternal).toBe(true);
    expect(payment?.namingConventions).toEqual([
      expect.objectContaining({
        kind: 'file',
        severity: 'warn',
        style: 'snake_case',
      }),
    ]);
    expect(other?.effectiveRules).toEqual(
      expect.arrayContaining([
        { ruleId: 'no-unresolved-imports', severity: 'warn' },
      ]),
    );
    expect(other?.namingConventions).toEqual([
      expect.objectContaining({ style: 'kebab-case' }),
    ]);
    expect(context.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: 'no-forbidden-imports',
          file: 'packages/app/src/feature/refund.ts',
        }),
      ]),
    );
    expect(JSON.stringify(context)).not.toContain('private-config-message');
    expect(JSON.stringify(context)).not.toContain('private-boundary-message');
  });

  it('shares workspace, package, and path-override policy precedence with evaluation', async () => {
    const root = fixture();
    const report = await checkWorkspace(root);
    const policy = prepareEffectivePolicy({
      analysis: report.analysis,
      workspace: report.workspace,
      config: report.config,
    });
    expect(
      policy.effectiveByFile
        .get('packages/app/src/feature/refund.ts')
        ?.get('no-unresolved-imports')?.severity,
    ).toBe('off');
    expect(
      policy.effectiveByFile
        .get('packages/app/src/shared/payment.ts')
        ?.get('no-unresolved-imports')?.severity,
    ).toBe('error');
    expect(
      policy.effectiveByFile
        .get('packages/other/src/index.ts')
        ?.get('no-unresolved-imports')?.severity,
    ).toBe('warn');
    const context = buildContext(report, {
      root,
      targetFiles: ['packages/app/src/feature/refund.ts'],
    });
    expect(context.boundaryConstraints).toContain(
      'packages/app/src/feature/refund.ts: no-forbidden-imports (error), from feature disallow shared',
    );
    expect(
      context.boundaryConstraints.every(
        (entry) => !entry.startsWith('packages/other/'),
      ),
    ).toBe(true);
  });

  it('reports only effective layer and slice constraints, including configured exceptions', async () => {
    const root = fixture();
    const configPath = path.join(root, 'archweave.config.json');
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    const arch = config.packages['packages/app'].architecture;
    arch.features = 'src/feature/**';
    arch.domains = 'src/shared/**';
    arch.layers = [
      { name: 'feature', pattern: 'src/feature/**', allow: ['shared'] },
      { name: 'shared', pattern: 'src/shared/**' },
    ];
    config.rules['no-layer-violations'] = [
      'warn',
      { allowSameLayer: false, ignoreTypeOnly: true },
    ];
    config.rules['no-cross-feature-imports'] = [
      'error',
      { allowPublicApi: true, allow: [{ from: 'refund', to: 'other' }] },
    ];
    config.rules['no-cross-domain-imports'] = [
      'warn',
      { ignoreTypeOnly: true },
    ];
    config.overrides.push({
      files: '**/off.ts',
      rules: {
        'no-layer-violations': 'off',
        'no-cross-feature-imports': 'off',
        'no-cross-domain-imports': 'off',
      },
    });
    writeFileSync(configPath, JSON.stringify(config));
    writeFileSync(
      path.join(root, 'packages/app/src/feature/off.ts'),
      'export const off = 1;',
    );
    writeFileSync(
      path.join(root, 'packages/app/src/shared/off.ts'),
      'export const off = 1;',
    );
    const report = await checkWorkspace(root);
    const result = buildContext(report, {
      root,
      targetFiles: [
        'packages/app/src/feature/refund.ts',
        'packages/app/src/shared/payment.ts',
        'packages/app/src/feature/off.ts',
        'packages/app/src/shared/off.ts',
      ],
      traversalDepth: 0,
      includeTests: false,
      maxTokens: 16000,
    });
    expect(result.boundaryConstraints).toContainEqual(
      expect.stringContaining(
        'packages/app/src/feature/refund.ts: no-layer-violations (warn), layer feature; cross-layer targets limited to shared; same-layer imports disallowed; type-only imports exempt',
      ),
    );
    expect(result.boundaryConstraints).toContainEqual(
      expect.stringContaining(
        'packages/app/src/feature/refund.ts: no-cross-feature-imports (error), resolved imports to distinct feature slices are checked; files in different known layers are exempt; non-internal public API targets exempt; explicit slice-pair exceptions configured',
      ),
    );
    expect(result.boundaryConstraints).toContainEqual(
      expect.stringContaining(
        'packages/app/src/shared/payment.ts: no-cross-domain-imports (warn), resolved imports to distinct domains are checked; type-only imports exempt',
      ),
    );
    expect(
      result.boundaryConstraints.some(
        (entry) =>
          entry.includes('/off.ts: no-layer-violations') ||
          entry.includes('/off.ts: no-cross-'),
      ),
    ).toBe(false);
  });

  it('reports scoped external dependency restrictions using effective per-file policy', async () => {
    const root = fixture();
    const configPath = path.join(root, 'archweave.config.json');
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    config.rules['restricted-external-dependencies'] = [
      'warn',
      {
        disallow: [
          'globally-blocked',
          {
            package: 'feature-only',
            from: 'feature',
            allowTypeOnly: true,
            message: 'private-message',
          },
          { package: 'other-only', from: 'other' },
        ],
        allowOnly: [{ from: 'feature', packages: ['approved', '@scope/*'] }],
      },
    ];
    config.overrides[0].rules['restricted-external-dependencies'] = 'off';
    writeFileSync(configPath, JSON.stringify(config));
    writeFileSync(
      path.join(root, 'packages/app/src/feature/active.ts'),
      'export const active = 1;',
    );
    const report = await checkWorkspace(root);
    const result = buildContext(report, {
      root,
      targetFiles: [
        'packages/app/src/feature/active.ts',
        'packages/app/src/feature/refund.ts',
        'packages/app/src/shared/payment.ts',
      ],
      traversalDepth: 0,
      includeTests: false,
      maxTokens: 16000,
    });
    const active = 'packages/app/src/feature/active.ts';
    const shared = 'packages/app/src/shared/payment.ts';
    expect(result.boundaryConstraints).toEqual(
      expect.arrayContaining([
        `${active}: restricted-external-dependencies (warn), disallow globally-blocked`,
        `${active}: restricted-external-dependencies (warn), disallow feature-only; type-only imports exempt`,
        `${active}: restricted-external-dependencies (warn), allow only approved, @scope/*`,
        `${shared}: restricted-external-dependencies (warn), disallow globally-blocked`,
      ]),
    );
    expect(
      result.boundaryConstraints.some((item) => item.includes('other-only')),
    ).toBe(false);
    expect(
      result.boundaryConstraints.some((item) =>
        item.startsWith(
          'packages/app/src/feature/refund.ts: restricted-external-dependencies',
        ),
      ),
    ).toBe(false);
    expect(
      result.boundaryConstraints.some(
        (item) =>
          item.startsWith(`${shared}:`) && item.includes('feature-only'),
      ),
    ).toBe(false);
    expect(JSON.stringify(result)).not.toContain('private-message');
  });

  it('ranks targets, lexical matches, and confirmed dependencies deterministically with explanations', async () => {
    const root = fixture();
    const request = {
      root,
      targetFiles: ['packages/app/src/feature/refund.ts'],
      query: 'refund',
      includeTests: true,
    };
    const report = await checkWorkspace(root);
    const result = buildContext(report, request);
    expect(result).toEqual(buildContext(report, request));
    expect(result.files[0]).toMatchObject({
      file: 'packages/app/src/feature/refund.ts',
    });
    expect(
      result.files.find(
        (entry) => entry.file === 'packages/app/src/shared/payment.ts',
      )?.relevanceReason,
    ).toContain('static dependency');
    expect(
      result.files.some(
        (entry) => entry.file === 'packages/app/src/feature/refund.test.ts',
      ),
    ).toBe(true);
    expect(result.relevantPackages).toContain('packages/app');
    expect(result.relevantModules).toContainEqual(
      expect.objectContaining({
        packagePath: 'packages/app',
        kind: 'module',
        key: 'packages/app::feature',
      }),
    );
    expect(result.relatedTests).toContain(
      'packages/app/src/feature/refund.test.ts',
    );
    expect(result.symbols).toContainEqual(
      expect.objectContaining({
        name: 'refund',
        file: 'packages/app/src/feature/refund.ts',
      }),
    );
    expect(
      result.files.every((entry) => report.analysis.files.includes(entry.file)),
    ).toBe(true);
    expect((await retrieveContext(request)).files).toEqual(result.files);
  });

  it('ranks exact symbol names ahead of partial names and finds package and module names absent from paths', async () => {
    const root = fixture();
    const configPath = path.join(root, 'archweave.config.json');
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    config.packages['packages/app'].architecture.modules.monetization =
      'src/feature/**';
    delete config.packages['packages/app'].architecture.modules.feature;
    writeFileSync(configPath, JSON.stringify(config));
    writeFileSync(
      path.join(root, 'packages/other/package.json'),
      JSON.stringify({ name: '@company/inventory' }),
    );
    writeFileSync(
      path.join(root, 'packages/other/src/exact.ts'),
      'export function authenticate() {}',
    );
    writeFileSync(
      path.join(root, 'packages/other/src/partial.ts'),
      'export function authenticateUser() {}',
    );
    const report = await checkWorkspace(root);
    const matches = buildContext(report, { root, query: 'authenticate' });
    expect(matches.files[0]).toMatchObject({
      file: 'packages/other/src/exact.ts',
      relevanceReason: expect.stringContaining(
        'exact symbol matches: authenticate',
      ),
    });
    expect(
      matches.files.find(
        (entry) => entry.file === 'packages/other/src/partial.ts',
      )?.relevanceReason,
    ).toContain('partial symbol matches: authenticateUser');
    const weighted = buildContext(report, {
      root,
      query: 'authenticate',
      rankingWeights: { exactSymbol: 1, partialSymbol: 500 },
    });
    expect(weighted.files[0]?.file).toBe('packages/other/src/partial.ts');
    const targeted = buildContext(report, {
      root,
      query: 'authenticate',
      targetFiles: ['packages/other/src/exact.ts'],
      rankingWeights: { exactSymbol: 1, partialSymbol: 1000 },
    });
    expect(targeted.files[0]?.file).toBe('packages/other/src/exact.ts');
    expect(() =>
      buildContext(report, {
        root,
        query: 'authenticate',
        rankingWeights: { exactSymbol: -1 },
      }),
    ).toThrow('rankingWeights');
    expect(() =>
      buildContext(report, {
        root,
        query: 'authenticate',
        rankingWeights: { unknown: 1 } as never,
      }),
    ).toThrow('rankingWeights');
    const packageMatches = buildContext(report, { root, query: 'inventory' });
    expect(packageMatches.files).toContainEqual(
      expect.objectContaining({
        file: 'packages/other/src/index.ts',
        relevanceReason: expect.stringContaining(
          'package matches: @company/inventory',
        ),
      }),
    );
    const moduleMatches = buildContext(report, { root, query: 'monetization' });
    expect(moduleMatches.files).toContainEqual(
      expect.objectContaining({
        file: 'packages/app/src/feature/refund.ts',
        relevanceReason: expect.stringContaining(
          'configured module matches: monetization',
        ),
      }),
    );
  });

  it('honors result budgets, test exclusion, and workspace containment', async () => {
    const root = fixture();
    const report = await checkWorkspace(root);
    const result = buildContext(report, {
      root,
      query: 'refund',
      maxFiles: 1,
      maxTokens: 1000,
      includeTests: false,
    });
    expect(result.files).toHaveLength(1);
    expect(result.truncated).toBe(true);
    expect(result.estimatedTokens).toBeLessThanOrEqual(1000);
    expect(result.estimatedTokens).toBe(
      Math.ceil(JSON.stringify(result).length / 4),
    );
    expect(result.files.every((item) => !item.file.includes('.test.'))).toBe(
      true,
    );
    expect(() =>
      buildContext(report, { root, targetFiles: ['../outside.ts'] }),
    ).toThrow('workspace-relative');
    expect(() =>
      buildContext(report, {
        root,
        targetFiles: ['packages/app/src/missing.ts'],
      }),
    ).toThrow('not discovered');
    expect(() =>
      buildContext(report, { root, query: 'refund', maxFiles: 51 }),
    ).toThrow('maxFiles');
    expect(() =>
      buildContext(report, { root, query: 'refund', maxTokens: 1 }),
    ).toThrow('too small');
  });

  it('includes confirmed direct dependents only when impact is requested', async () => {
    const root = fixture();
    const report = await checkWorkspace(root);
    const base = { root, targetFiles: ['packages/app/src/shared/payment.ts'] };
    expect(
      buildContext(report, base).files.some(
        (file) => file.file === 'packages/app/src/feature/refund.ts',
      ),
    ).toBe(false);
    const withImpact = buildContext(report, { ...base, includeImpact: true });
    expect(
      withImpact.files.find(
        (file) => file.file === 'packages/app/src/feature/refund.ts',
      )?.relevanceReason,
    ).toContain('static dependent');
    expect(withImpact.affectedModules).toContainEqual(
      expect.objectContaining({
        packagePath: 'packages/app',
        kind: 'module',
        key: 'packages/app::feature',
      }),
    );
    expect(buildContext(report, base).affectedModules).toEqual([]);
  });

  it('expands multi-hop dependencies and dependents without looping through cycles', async () => {
    const root = fixture();
    const shared = path.join(root, 'packages/app/src/shared');
    const feature = path.join(root, 'packages/app/src/feature');
    writeFileSync(
      path.join(shared, 'payment.ts'),
      "import { ledger } from './ledger.js'; export const payment = ledger;",
    );
    writeFileSync(
      path.join(shared, 'ledger.ts'),
      "import { refund } from '../feature/refund.js'; export const ledger = refund;",
    );
    writeFileSync(
      path.join(feature, 'follow.ts'),
      "import { refund } from './refund.js'; export const follow = refund;",
    );
    writeFileSync(
      path.join(feature, 'observer.ts'),
      "import { follow } from './follow.js'; export const observer = follow;",
    );
    const report = await checkWorkspace(root);
    const base = {
      root,
      targetFiles: ['packages/app/src/feature/refund.ts'],
      includeImpact: true,
      includeTests: false,
      maxTokens: 16000,
    };
    const depth0 = buildContext(report, { ...base, traversalDepth: 0 });
    expect(depth0.files.map((file) => file.file)).toEqual(base.targetFiles);
    const depth1 = buildContext(report, { ...base, traversalDepth: 1 });
    expect(depth1).toEqual(buildContext(report, base));
    expect(depth1.files.map((file) => file.file)).toEqual(
      expect.arrayContaining([
        'packages/app/src/shared/payment.ts',
        'packages/app/src/feature/follow.ts',
      ]),
    );
    expect(
      depth1.files.some((file) => file.file.endsWith('/observer.ts')),
    ).toBe(false);
    const depth2 = buildContext(report, { ...base, traversalDepth: 2 });
    expect(
      depth2.files.find((file) => file.file.endsWith('/observer.ts'))
        ?.relevanceReason,
    ).toContain('static dependent at depth 2');
    expect(
      depth2.files.find((file) => file.file.endsWith('/ledger.ts'))
        ?.relevanceReason,
    ).toContain('static dependency at depth 2');
    expect(new Set(depth2.files.map((file) => file.file)).size).toBe(
      depth2.files.length,
    );
    expect(depth2).toEqual(
      buildContext(report, { ...base, traversalDepth: 2 }),
    );
    expect(() => buildContext(report, { ...base, traversalDepth: 6 })).toThrow(
      'traversalDepth',
    );
    expect(() => buildContext(report, { ...base, traversalDepth: -1 })).toThrow(
      'traversalDepth',
    );
    expect(() =>
      buildContext(report, { ...base, traversalDepth: 1.5 }),
    ).toThrow('traversalDepth');
  });

  it('marks graph traversal incomplete when its node bound is exceeded', async () => {
    const root = fixture();
    const report = await checkWorkspace(root);
    const source = 'packages/app/src/feature/refund.ts';
    for (let index = 0; index < 10_001; index++) {
      const file = `packages/app/src/synthetic/file-${index}.ts`;
      report.analysis.files.push(file);
      report.analysis.edges.push({
        from: source,
        to: file,
        specifier: `./file-${index}`,
        kind: 'import',
        resolution: 'resolved',
        line: 1,
        column: 1,
      });
    }
    const result = buildContext(report, {
      root,
      targetFiles: [source],
      traversalDepth: 2,
      maxFiles: 1,
      maxTokens: 16000,
    });
    expect(result.truncated).toBe(true);
    expect(result.limitations).toContain(
      'Graph expansion stopped after 10000 nodes; results may be incomplete.',
    );
  });

  it('supports compact, standard, and detailed context profiles with coherent token estimates', async () => {
    const root = fixture();
    const report = await checkWorkspace(root);

    const compact = buildContext(report, {
      root,
      query: 'refund',
      profile: 'compact',
    });
    const standard = buildContext(report, {
      root,
      query: 'refund',
      profile: 'standard',
    });
    const detailed = buildContext(report, {
      root,
      query: 'refund',
      profile: 'detailed',
    });

    expect(compact.profile).toBe('compact');
    expect(compact.taskKind).toBe('edit');
    expect(compact.tokenEstimate).toEqual({
      estimatedTokens: compact.estimatedTokens,
      budgetTokens: 1500,
      chars: JSON.stringify(compact).length,
      bytes: Buffer.byteLength(JSON.stringify(compact), 'utf8'),
      method: 'json-chars-div-4-heuristic',
    });
    expect(compact.estimatedTokens).toBeLessThanOrEqual(1500);
    expect(compact.files.every((entry) => entry.score === undefined)).toBe(
      true,
    );
    expect(
      compact.files.every((entry) => entry.relevanceReason === undefined),
    ).toBe(true);
    expect(
      compact.files.every((entry) => entry.effectiveRules === undefined),
    ).toBe(true);
    expect(compact.boundaryConstraints.length).toBeGreaterThan(0);
    expect(compact.limitations).toEqual([]);

    expect(standard.profile).toBe('standard');
    expect(standard.tokenEstimate.budgetTokens).toBe(4000);
    expect(
      standard.files.every(
        (entry) => typeof entry.relevanceReason === 'string',
      ),
    ).toBe(true);
    expect(standard.files.every((entry) => entry.score === undefined)).toBe(
      true,
    );
    expect(
      standard.files.every((entry) =>
        (entry.effectiveRules ?? []).every((rule) => rule.severity !== 'off'),
      ),
    ).toBe(true);
    expect(standard.limitations).toEqual([]);

    expect(detailed.profile).toBe('detailed');
    expect(detailed.tokenEstimate.budgetTokens).toBe(8000);
    expect(
      detailed.files.every((entry) => typeof entry.score === 'number'),
    ).toBe(true);
    expect(detailed.limitations.length).toBeGreaterThanOrEqual(3);
    expect(compact.tokenEstimate.bytes).toBeLessThan(
      standard.tokenEstimate.bytes,
    );
    expect(standard.tokenEstimate.bytes).toBeLessThan(
      detailed.tokenEstimate.bytes,
    );
  });

  it('adapts retrieval signals and defaults by taskKind without losing constraints', async () => {
    const root = fixture();
    const report = await checkWorkspace(root);

    const depTask = buildContext(report, {
      root,
      targetFiles: ['packages/app/src/shared/payment.ts'],
      profile: 'standard',
      taskKind: 'investigate-dependency',
    });
    expect(depTask.taskKind).toBe('investigate-dependency');
    expect(
      depTask.files.some(
        (entry) => entry.file === 'packages/app/src/feature/refund.ts',
      ),
    ).toBe(true);

    const fixTask = buildContext(report, {
      root,
      query: 'fix boundary violation in refund',
      profile: 'compact',
    });
    expect(fixTask.taskKind).toBe('fix-violation');
    expect(fixTask.files[0]?.file).toBe('packages/app/src/feature/refund.ts');
    expect(fixTask.violations.length).toBeGreaterThan(0);
    expect(fixTask.boundaryConstraints.length).toBeGreaterThan(0);
  });

  it('preserves ranking, constraints, violations, and incomplete warnings when minimal-metadata flags are used', async () => {
    const root = fixture();
    const report = await checkWorkspace(root);
    const standard = buildContext(report, {
      root,
      targetFiles: ['packages/app/src/shared/payment.ts'],
      profile: 'standard',
      includeImpact: true,
    });
    const minimal = buildContext(report, {
      root,
      targetFiles: ['packages/app/src/shared/payment.ts'],
      profile: 'standard',
      includeImpact: true,
      includeReasons: false,
      includeScores: false,
      includeEffectiveRules: false,
      includeLimitations: false,
    });

    expect(minimal).toEqual(
      buildContext(report, {
        root,
        targetFiles: ['packages/app/src/shared/payment.ts'],
        profile: 'standard',
        includeImpact: true,
        includeReasons: false,
        includeScores: false,
        includeEffectiveRules: false,
        includeLimitations: false,
      }),
    );
    expect(minimal.files.map((entry) => entry.file)).toEqual(
      standard.files.map((entry) => entry.file),
    );
    expect(
      minimal.files.every((entry) => entry.relevanceReason === undefined),
    ).toBe(true);
    expect(minimal.files.every((entry) => entry.score === undefined)).toBe(
      true,
    );
    expect(
      minimal.files.every((entry) => entry.effectiveRules === undefined),
    ).toBe(true);
    expect(minimal.limitations).toEqual([]);
    expect(minimal.boundaryConstraints).toEqual(standard.boundaryConstraints);
    expect(minimal.boundaryConstraints).toEqual(
      expect.arrayContaining([
        expect.stringContaining('no-forbidden-imports (error)'),
      ]),
    );
    expect(minimal.violations).toEqual(standard.violations);
    expect(minimal.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: 'no-forbidden-imports',
          severity: 'error',
          file: 'packages/app/src/feature/refund.ts',
        }),
      ]),
    );
    expect(minimal.affectedModules).toEqual(standard.affectedModules);
    expect(minimal.affectedModules.length).toBeGreaterThan(0);
    expect(minimal.truncated).toBe(standard.truncated);
    expect(minimal.tokenEstimate.bytes).toBeLessThan(
      standard.tokenEstimate.bytes,
    );

    const incompleteReport: typeof report = {
      ...report,
      analysis: {
        ...report.analysis,
        diagnostics: [
          ...report.analysis.diagnostics,
          {
            category: 'incomplete',
            severity: 'warning',
            code: 'TEST_INCOMPLETE',
            message: 'Simulated incomplete analysis',
          },
        ],
      },
    };
    const minimalIncomplete = buildContext(incompleteReport, {
      root,
      targetFiles: ['packages/app/src/shared/payment.ts'],
      profile: 'standard',
      includeReasons: false,
      includeScores: false,
      includeEffectiveRules: false,
      includeLimitations: false,
    });
    expect(minimalIncomplete.limitations).toContain(
      'Analysis is incomplete; results may omit files or relationships.',
    );
  });
});
