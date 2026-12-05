import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CACHE_SCHEMA_VERSION,
  checkWorkspace,
  computeCacheGenerationPayloadDigest,
  createDefaultRuleRegistry,
  MAX_CACHE_AGGREGATE_BYTES,
  MAX_CACHE_DIR_ENTRIES,
  MAX_CACHE_GENERATION_BYTES,
  MAX_CACHE_METADATA_BYTES,
} from '../src/index.js';

const tempDirs: string[] = [];
const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '..', '..', '..');
const CLI_ENTRY = path.resolve(
  REPO_ROOT,
  'packages',
  'cli',
  'dist',
  'index.js',
);
const CORE_DIST_ENTRY = pathToFileURL(
  path.resolve(REPO_ROOT, 'packages', 'core', 'dist', 'index.js'),
).href;
const require = createRequire(import.meta.url);
const TYPESCRIPT_ENTRY = pathToFileURL(require.resolve('typescript')).href;

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createTempDir(prefix = 'archweave-cache-test-'): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [relPath, content] of Object.entries(files)) {
    const abs = path.join(root, relPath);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
}

function createSampleWorkspace(
  root: string,
  options?: { forbidden?: boolean },
): void {
  const forbiddenImport = options?.forbidden
    ? "import { secretToken } from '../restricted/secret.js';\nexport function leak() { return secretToken(); }\n"
    : '';
  writeFiles(root, {
    'package.json': JSON.stringify(
      {
        name: 'cache-sample-app',
        version: '1.0.0',
        type: 'module',
      },
      null,
      2,
    ),
    'tsconfig.json': JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          strict: true,
          baseUrl: '.',
          paths: {
            '@domain/*': ['src/domain/*'],
          },
        },
        include: ['src/**/*'],
      },
      null,
      2,
    ),
    'archweave.config.json': JSON.stringify(
      {
        schemaVersion: 1,
        architecture: {
          preset: 'custom',
          modules: {
            ui: ['src/ui/**'],
            domain: ['src/domain/**'],
            restricted: ['src/restricted/**'],
          },
          boundaries: [
            {
              from: 'ui',
              disallow: ['restricted'],
              message: 'UI must not depend on restricted layer',
            },
          ],
        },
        rules: {
          'no-forbidden-imports': 'error',
        },
      },
      null,
      2,
    ),
    'src/domain/math.ts':
      'export function add(a: number, b: number): number { return a + b; }\n',
    'src/domain/index.ts': "export { add } from './math.js';\n",
    'src/restricted/secret.ts':
      'export function secretToken(): string { return "internal"; }\n',
    'src/ui/screen.ts': `import { add } from '../domain/index.js';\n${forbiddenImport}export function renderSum(): number { return add(2, 3); }\n`,
  });
}

function runCli(cwd: string, args: readonly string[]) {
  const res = spawnSync(process.execPath, [CLI_ENTRY, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
  });
  return {
    status: res.status ?? -1,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  };
}

function runCliJson<T = Record<string, unknown>>(
  cwd: string,
  args: readonly string[],
): {
  status: number;
  json: T;
  stdout: string;
  stderr: string;
} {
  const res = runCli(cwd, args);
  let parsed: T;
  try {
    parsed = JSON.parse(res.stdout) as T;
  } catch (error) {
    throw new Error(
      `Expected valid JSON for \`archweave ${args.join(' ')}\` (exit=${res.status}):\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}\n${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return {
    status: res.status,
    json: parsed,
    stdout: res.stdout,
    stderr: res.stderr,
  };
}

function runCliAsync(
  cwd: string,
  args: readonly string[],
): Promise<{
  status: number;
  stdout: string;
  stderr: string;
}> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ status: code ?? -1, stdout, stderr });
    });
  });
}

function runNodeScriptJson<T = Record<string, unknown>>(
  cwd: string,
  scriptSource: string,
): T {
  const scriptDir = createTempDir('archweave-probe-script-');
  const scriptPath = path.join(scriptDir, 'probe.mjs');
  writeFileSync(scriptPath, scriptSource, 'utf8');
  const res = spawnSync(process.execPath, [scriptPath], {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
  });
  if (res.status !== 0) {
    throw new Error(
      `Helper process failed (exit=${res.status}):\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`,
    );
  }
  return JSON.parse(res.stdout) as T;
}

function firstGenerationFile(meta: {
  generations: Array<{ file: string }>;
}): string {
  const file = meta.generations[0]?.file;
  if (!file) {
    throw new Error('Expected at least one recorded cache generation');
  }
  return file;
}

function createDirSymlink(target: string, linkPath: string): void {
  if (process.platform === 'win32') {
    symlinkSync(target, linkPath, 'junction');
  } else {
    symlinkSync(target, linkPath, 'dir');
  }
}

describe('Phase 4.4 persistent analysis cache', () => {
  it('reuses verified records across separate OS processes, skips redundant compiler config probes, and matches full analysis', () => {
    const root = createTempDir();
    createSampleWorkspace(root);

    // Process 1: cold core AnalysisSession process persists cache
    const process1 = runNodeScriptJson<{
      hit: boolean;
      status: string;
      analysisGeneration: string;
      recomputedInputCount: number;
      fileCount: number;
      trustModel: string;
    }>(
      root,
      `
import {
  AnalysisSession,
  createDefaultRuleRegistry,
} from ${JSON.stringify(CORE_DIST_ENTRY)};

const rules = createDefaultRuleRegistry();
const session = new AnalysisSession(${JSON.stringify(root)}, {
  ruleRegistry: rules,
}, {
  registriesAreStable: true,
});
const snapshot = await session.getSnapshot();
console.log(JSON.stringify({
  hit: snapshot.persistentCache.hit,
  status: snapshot.persistentCache.status,
  analysisGeneration: snapshot.persistentCache.analysisGeneration,
  recomputedInputCount: snapshot.persistentCache.recomputedInputCount,
  fileCount: snapshot.report.analysis.files.length,
  trustModel: snapshot.persistentCache.trustModel,
}));
`,
    );

    expect(process1.hit).toBe(false);
    expect(process1.status).toBe('miss');
    expect(process1.recomputedInputCount).toBeGreaterThanOrEqual(
      process1.fileCount,
    );
    expect(process1.trustModel).toBe('recompute-semantic-and-architecture');

    const metadataPath = path.join(
      root,
      '.archweave',
      'cache',
      'metadata.json',
    );
    expect(existsSync(metadataPath)).toBe(true);
    const metadata = JSON.parse(readFileSync(metadataPath, 'utf8')) as {
      schemaVersion: number;
      latestGenerationId: string;
      generations: Array<{
        generationId: string;
        file: string;
        complete: boolean;
      }>;
    };
    expect(metadata.schemaVersion).toBe(CACHE_SCHEMA_VERSION);
    expect(metadata.latestGenerationId).toBe(process1.analysisGeneration);
    expect(metadata.generations.length).toBe(1);

    const genPath = path.join(
      root,
      '.archweave',
      'cache',
      'generations',
      firstGenerationFile(metadata),
    );
    const rawGen = readFileSync(genPath, 'utf8');
    const genRecord = JSON.parse(rawGen) as {
      schemaVersion: number;
      inputManifest: { complete: boolean; inputs: Array<{ path: string }> };
      sourceFingerprints: Array<{ path: string }>;
      discovery: { files: string[]; candidateFiles: string[] };
      workspace: { packageRoots: string[] };
      compilerGroups: { fileGroups: Record<string, string> };
    };

    // Never change completeness without evidence, never persist raw source text or machine-specific paths
    expect(genRecord.inputManifest.complete).toBe(false);
    expect(rawGen).not.toContain('renderSum');
    expect(rawGen).not.toContain(root);
    for (const rel of genRecord.discovery.files) {
      expect(rel).not.toContain('\\');
    }
    for (const fp of genRecord.sourceFingerprints) {
      expect(fp.path).not.toContain('\\');
    }
    for (const input of genRecord.inputManifest.inputs) {
      expect(input.path).not.toContain('\\');
    }

    // Process 2: separate fresh OS process with compiler-probe instrumentation and full snapshot comparison
    const process2 = runNodeScriptJson<{
      hit: boolean;
      status: string;
      compatible: boolean;
      analysisMode: string;
      analysisGeneration: string | null;
      reusedRecords: string[];
      invalidatedRecords: string[];
      reusedInputCount: number;
      invalidatedInputCount: number;
      tsFileExistsCallsDuringWarmSession: number;
      tsFileExistsCallsDuringColdCheckWorkspace: number;
      sessionNormalized: Record<string, unknown>;
      independentNormalized: Record<string, unknown>;
    }>(
      root,
      `
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const req = createRequire(import.meta.url);
const ts = req(fileURLToPath(${JSON.stringify(TYPESCRIPT_ENTRY)}));
import {
  AnalysisSession,
  checkWorkspace,
  createDefaultRuleRegistry,
} from ${JSON.stringify(CORE_DIST_ENTRY)};

let fileExistsCalls = 0;
const origFileExists = ts.sys.fileExists.bind(ts.sys);
ts.sys.fileExists = (p) => {
  fileExistsCalls += 1;
  return origFileExists(p);
};

const rules = createDefaultRuleRegistry();
const session = new AnalysisSession(${JSON.stringify(root)}, {
  ruleRegistry: rules,
}, {
  registriesAreStable: true,
});

const beforeWarm = fileExistsCalls;
const snapshot = await session.getSnapshot();
const warmFileExistsCalls = fileExistsCalls - beforeWarm;

const beforeCold = fileExistsCalls;
const independent = await checkWorkspace(${JSON.stringify(root)}, {
  ruleRegistry: rules,
});
const coldFileExistsCalls = fileExistsCalls - beforeCold;

const normalize = (report) => ({
  files: [...report.analysis.files].sort(),
  candidateFiles: [...report.analysis.candidateFiles].sort(),
  packages: report.analysis.workspace.packages.map((p) => ({ name: p.name, root: p.root })),
  edges: report.analysis.edges
    .map((e) => ({ from: e.from, to: e.to, specifier: e.specifier, kind: e.kind, targetKind: e.targetKind }))
    .sort((a, b) => \`\${a.from}|\${a.specifier}|\${a.to ?? ''}\`.localeCompare(\`\${b.from}|\${b.specifier}|\${b.to ?? ''}\`)),
  symbols: report.analysis.symbols.map((s) => \`\${s.file}:\${s.name}:\${s.kind}\`).sort(),
  exports: report.analysis.exports.map((e) => \`\${e.file}:\${e.name}:\${e.kind}\`).sort(),
  diagnostics: report.analysis.diagnostics.map((d) => \`\${d.code}:\${d.file ?? ''}|\${d.message}\`.replace('|', ':')).sort(),
  summary: report.check.summary,
  violations: report.check.violations.map((v) => \`\${v.ruleId}:\${v.severity}:\${v.file}:\${v.line}:\${v.message}\`).sort(),
});

console.log(JSON.stringify({
  hit: snapshot.persistentCache.hit,
  status: snapshot.persistentCache.status,
  compatible: snapshot.persistentCache.compatible,
  analysisMode: snapshot.persistentCache.analysisMode,
  analysisGeneration: snapshot.persistentCache.analysisGeneration,
  reusedRecords: snapshot.persistentCache.reusedRecords,
  invalidatedRecords: snapshot.persistentCache.invalidatedRecords,
  reusedInputCount: snapshot.persistentCache.reusedInputCount,
  invalidatedInputCount: snapshot.persistentCache.invalidatedInputCount,
  tsFileExistsCallsDuringWarmSession: warmFileExistsCalls,
  tsFileExistsCallsDuringColdCheckWorkspace: coldFileExistsCalls,
  sessionNormalized: normalize(snapshot.report),
  independentNormalized: normalize(independent),
}));
`,
    );

    expect(process2.hit).toBe(true);
    expect(process2.status).toBe('hit');
    expect(process2.compatible).toBe(true);
    expect(process2.analysisMode).toBe('full');
    expect(process2.analysisGeneration).toBe(process1.analysisGeneration);
    expect(process2.reusedRecords).toEqual(
      expect.arrayContaining([
        'discovery-inventory',
        'workspace-layout',
        'compiler-config-mapping',
        'input-manifest',
        'source-fingerprints',
      ]),
    );
    expect(process2.invalidatedRecords).toEqual([]);
    expect(process2.reusedInputCount).toBeGreaterThan(0);
    expect(process2.invalidatedInputCount).toBe(0);
    // Genuine compiler-config upward probe reduction verified by instrumentation
    expect(process2.tsFileExistsCallsDuringWarmSession).toBeLessThan(
      process2.tsFileExistsCallsDuringColdCheckWorkspace,
    );
    expect(process2.sessionNormalized).toEqual(process2.independentNormalized);
  }, 30_000);

  it('detects source modification, addition, rename, deletion across CLI processes and matches independent full analysis', async () => {
    const root = createTempDir();
    createSampleWorkspace(root);

    const rules = createDefaultRuleRegistry();

    const initRes = runCliJson<{
      analysisGeneration: string;
      cache: { status: string; hit: boolean };
    }>(root, ['index', '--json']);
    expect(initRes.status).toBe(0);
    expect(initRes.json.cache.status).toBe('miss');

    // Warm CLI hit immediately after CLI index
    const warmCliCheck = runCliJson<{
      passed: boolean;
      cache: { status: string; hit: boolean; analysisGeneration: string };
    }>(root, ['check', '--json']);
    expect(warmCliCheck.status).toBe(0);
    expect(warmCliCheck.json.cache.status).toBe('hit');
    expect(warmCliCheck.json.cache.hit).toBe(true);
    expect(warmCliCheck.json.cache.analysisGeneration).toBe(
      initRes.json.analysisGeneration,
    );

    // 1. Source modification
    writeFiles(root, {
      'src/domain/math.ts':
        'export function add(a: number, b: number): number { return a + b; }\nexport function multiply(a: number, b: number): number { return a * b; }\n',
    });
    const modCheck = runCliJson<{
      cache: {
        status: string;
        hit: boolean;
        invalidatedInputCount: number;
        reusedInputCount: number;
        analysisMode: string;
      };
      execution: { analysisGeneration: string };
    }>(root, ['check', '--json']);
    expect(modCheck.status).toBe(0);
    expect(modCheck.json.cache.status).toBe('partial-hit');
    expect(modCheck.json.cache.hit).toBe(true);
    expect(modCheck.json.cache.invalidatedInputCount).toBeGreaterThanOrEqual(1);
    expect(modCheck.json.cache.reusedInputCount).toBeGreaterThanOrEqual(1);
    expect(modCheck.json.cache.analysisMode).toBe('full');
    expect(modCheck.json.execution.analysisGeneration).not.toBe(
      initRes.json.analysisGeneration,
    );

    // 2. Source addition with forbidden import
    writeFiles(root, {
      'src/ui/widget.ts':
        "import { secretToken } from '../restricted/secret.js';\nexport const leaked = secretToken();\n",
    });
    const addCheck = runCliJson<{
      passed: boolean;
      violations: Array<{ ruleId: string; file: string }>;
      cache: { invalidatedRecords: string[] };
    }>(root, ['check', '--json']);
    expect(addCheck.status).toBe(1);
    expect(addCheck.json.passed).toBe(false);
    expect(addCheck.json.cache.invalidatedRecords).toContain(
      'discovery-inventory',
    );
    const oracleAfterAdd = await checkWorkspace(root, { ruleRegistry: rules });
    expect(
      addCheck.json.violations.map((v) => `${v.ruleId}:${v.file}`).sort(),
    ).toEqual(
      oracleAfterAdd.check.violations
        .map((v) => `${v.ruleId}:${v.file}`)
        .sort(),
    );

    // 3. Rename violating file
    rmSync(path.join(root, 'src', 'ui', 'widget.ts'));
    writeFiles(root, {
      'src/ui/renamed-widget.ts':
        "import { secretToken } from '../restricted/secret.js';\nexport const leaked = secretToken();\n",
    });
    const renameCheck = runCliJson<{
      passed: boolean;
      violations: Array<{ file: string }>;
      cache: { invalidatedRecords: string[] };
    }>(root, ['check', '--json']);
    expect(renameCheck.status).toBe(1);
    expect(
      renameCheck.json.violations.some(
        (v) => v.file === 'src/ui/renamed-widget.ts',
      ),
    ).toBe(true);
    expect(
      renameCheck.json.violations.some((v) => v.file === 'src/ui/widget.ts'),
    ).toBe(false);

    // 4. Delete violating file -> clean pass
    rmSync(path.join(root, 'src', 'ui', 'renamed-widget.ts'));
    const deleteCheck = runCliJson<{ passed: boolean; violations: unknown[] }>(
      root,
      ['check', '--json'],
    );
    expect(deleteCheck.status).toBe(0);
    expect(deleteCheck.json.passed).toBe(true);
    expect(deleteCheck.json.violations).toEqual([]);
  }, 30_000);

  it('invalidates cleanly on package export changes, compiler declaration changes, and newly resolvable imports', async () => {
    const root = createTempDir();
    writeFiles(root, {
      'package.json': JSON.stringify({
        name: 'pkg-dep-test',
        version: '1.0.0',
        type: 'module',
      }),
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          strict: true,
        },
        include: ['src/**/*'],
      }),
      'node_modules/ext-lib/package.json': JSON.stringify({
        name: 'ext-lib',
        version: '1.0.0',
        type: 'module',
        exports: {
          '.': {
            types: './dist/v1.d.ts',
            default: './dist/v1.js',
          },
        },
      }),
      'node_modules/ext-lib/dist/v1.d.ts':
        'export declare function greet(): string;\n',
      'node_modules/ext-lib/dist/v1.js':
        'export function greet() { return "hi"; }\n',
      'node_modules/ext-lib/dist/v2.d.ts':
        'export declare function greet(name: string): number;\n',
      'node_modules/ext-lib/dist/v2.js':
        'export function greet(name) { return name.length; }\n',
      'src/app.ts':
        "import { greet } from 'ext-lib';\nexport const val = greet();\n",
    });

    const first = runCliJson<{
      cache: { status: string };
      diagnostics: unknown[];
    }>(root, ['check', '--json']);
    expect(first.status).toBe(0);
    expect(first.json.cache.status).toBe('miss');

    // Change consumed declaration
    writeFiles(root, {
      'node_modules/ext-lib/dist/v1.d.ts':
        'export declare function greet(): string;\nexport declare const buildTag: number;\n',
    });
    const declChanged = runCliJson<{
      cache: { status: string; hit: boolean; invalidatedInputCount: number };
    }>(root, ['check', '--json']);
    expect(declChanged.json.cache.status).toBe('partial-hit');
    expect(declChanged.json.cache.hit).toBe(true);
    expect(declChanged.json.cache.invalidatedInputCount).toBeGreaterThanOrEqual(
      1,
    );

    // Change package exports map to point to v2 (call arity diagnostic changes)
    writeFiles(root, {
      'node_modules/ext-lib/package.json': JSON.stringify({
        name: 'ext-lib',
        version: '1.0.0',
        type: 'module',
        exports: {
          '.': {
            types: './dist/v2.d.ts',
            default: './dist/v2.js',
          },
        },
      }),
    });
    const rules = createDefaultRuleRegistry();
    const exportsChanged = runCliJson<{
      cache: { status: string; invalidatedInputCount: number };
      diagnostics: Array<{ code: string; message: string }>;
    }>(root, ['check', '--json']);
    expect(exportsChanged.json.cache.status).toBe('partial-hit');
    expect(
      exportsChanged.json.cache.invalidatedInputCount,
    ).toBeGreaterThanOrEqual(1);
    const oracleExports = await checkWorkspace(root, { ruleRegistry: rules });
    expect(exportsChanged.json.diagnostics.length).toBe(
      oracleExports.analysis.diagnostics.length,
    );

    // Add config enabling no-unresolved-imports and test missing local & external modules becoming resolvable
    writeFiles(root, {
      'archweave.config.json': JSON.stringify({
        schemaVersion: 1,
        rules: { 'no-unresolved-imports': 'error' },
      }),
      'src/app.ts':
        "import { localFn } from './missing-local.js';\nimport { lateFn } from 'late-arrival';\nexport const x = [localFn, lateFn];\n",
    });
    const unresolvedRun = runCliJson<{
      violations: Array<{ ruleId: string }>;
      diagnostics: Array<{ code: string; message: string }>;
    }>(root, ['check', '--json']);
    expect(unresolvedRun.status).toBe(1);
    expect(
      unresolvedRun.json.violations.some(
        (v) => v.ruleId === 'no-unresolved-imports',
      ),
    ).toBe(true);
    expect(unresolvedRun.json.diagnostics.length).toBeGreaterThan(0);

    writeFiles(root, {
      'src/missing-local.ts': 'export const localFn = () => 1;\n',
      'node_modules/late-arrival/package.json': JSON.stringify({
        name: 'late-arrival',
        version: '1.0.0',
        type: 'module',
        exports: { '.': { types: './index.d.ts', default: './index.js' } },
      }),
      'node_modules/late-arrival/index.d.ts':
        'export declare const lateFn: () => void;\n',
      'node_modules/late-arrival/index.js': 'export const lateFn = () => {};\n',
    });
    const resolvedRun = runCliJson<{
      cache: { status: string; hit: boolean; invalidatedInputCount: number };
      violations: Array<{ ruleId: string }>;
      diagnostics: unknown[];
    }>(root, ['check', '--json']);
    expect(resolvedRun.status).toBe(0);
    expect(resolvedRun.json.cache.status).toBe('partial-hit');
    expect(resolvedRun.json.cache.invalidatedInputCount).toBeGreaterThanOrEqual(
      1,
    );
    expect(
      resolvedRun.json.violations.some(
        (v) => v.ruleId === 'no-unresolved-imports',
      ),
    ).toBe(false);
    expect(resolvedRun.json.diagnostics).toEqual([]);
  }, 30_000);

  it('rejects incompatible config/schema versions, recovers from corrupted records, and prevents tampered cache bypass', () => {
    const root = createTempDir();
    createSampleWorkspace(root, { forbidden: true });

    // Initial failing check writes valid cache
    const initial = runCliJson<{
      passed: boolean;
      violations: Array<{ ruleId: string; file: string }>;
      execution: { analysisGeneration: string };
    }>(root, ['check', '--json']);
    expect(initial.status).toBe(1);
    expect(initial.json.passed).toBe(false);
    expect(initial.json.violations.length).toBeGreaterThan(0);

    const metaPath = path.join(root, '.archweave', 'cache', 'metadata.json');
    const originalMeta = JSON.parse(readFileSync(metaPath, 'utf8')) as {
      schemaVersion: number;
      analyzerVersion: string;
      latestGenerationId: string;
      generations: Array<{ generationId: string; file: string }>;
    };
    const genPath = path.join(
      root,
      '.archweave',
      'cache',
      'generations',
      firstGenerationFile(originalMeta),
    );
    const originalGen = JSON.parse(readFileSync(genPath, 'utf8')) as Record<
      string,
      unknown
    > & {
      discovery: { files: string[]; candidateFiles: string[] };
      metrics: { violations: number };
      payloadDigest: string;
    };

    // Malicious tamper WITH valid recomputed payloadDigest: omit forbidden ui/screen.ts and forge metrics.violations = 0
    const { payloadDigest: _ignoredDigest, ...payloadBody } = originalGen;
    const tamperedPayload = {
      ...payloadBody,
      discovery: {
        ...(originalGen.discovery as Record<string, unknown>),
        files: originalGen.discovery.files.filter(
          (f) => f !== 'src/ui/screen.ts',
        ),
        candidateFiles: originalGen.discovery.candidateFiles.filter(
          (f) => f !== 'src/ui/screen.ts',
        ),
      },
      metrics: {
        ...(originalGen.metrics as Record<string, unknown>),
        violations: 0,
      },
    };
    const forgedDigest = computeCacheGenerationPayloadDigest(
      tamperedPayload as Parameters<
        typeof computeCacheGenerationPayloadDigest
      >[0],
    );
    writeFileSync(
      genPath,
      JSON.stringify(
        { ...tamperedPayload, payloadDigest: forgedDigest },
        null,
        2,
      ),
      'utf8',
    );

    const afterTamper = runCliJson<{
      passed: boolean;
      violations: Array<{ ruleId: string; file: string }>;
      cache: {
        status: string;
        hit: boolean;
        reusedRecords: string[];
        invalidatedRecords: string[];
        recomputedRecords: string[];
      };
    }>(root, ['check', '--json']);
    // Must NEVER trust tampered discovery or metrics to pass a real violation
    expect(afterTamper.status).toBe(1);
    expect(afterTamper.json.passed).toBe(false);
    expect(
      afterTamper.json.violations.some((v) => v.file === 'src/ui/screen.ts'),
    ).toBe(true);
    expect(afterTamper.json.cache.reusedRecords).not.toContain(
      'discovery-inventory',
    );
    expect(afterTamper.json.cache.invalidatedRecords).toContain(
      'discovery-inventory',
    );
    expect(afterTamper.json.cache.recomputedRecords).toContain(
      'rule-evaluations',
    );

    // Also test bad checksum tamper without recomputing payloadDigest -> rejected as corrupted
    const metaAfterTamper = JSON.parse(readFileSync(metaPath, 'utf8')) as {
      generations: Array<{ file: string }>;
    };
    const latestGenPath = path.join(
      root,
      '.archweave',
      'cache',
      'generations',
      firstGenerationFile(metaAfterTamper),
    );
    const latestGen = JSON.parse(readFileSync(latestGenPath, 'utf8')) as Record<
      string,
      unknown
    > & { metrics: Record<string, unknown> };
    writeFileSync(
      latestGenPath,
      JSON.stringify({
        ...latestGen,
        metrics: { ...latestGen.metrics, violations: 0 },
      }),
      'utf8',
    );
    const corruptDigestStatus = runCliJson<{ status: string; valid: boolean }>(
      root,
      ['cache', 'status', '--json'],
    );
    expect(corruptDigestStatus.json.status).toBe('corrupted');
    expect(corruptDigestStatus.json.valid).toBe(false);
    const stillFailsOnCorrupt = runCliJson<{ passed: boolean }>(root, [
      'check',
      '--json',
    ]);
    expect(stillFailsOnCorrupt.status).toBe(1);
    expect(stillFailsOnCorrupt.json.passed).toBe(false);

    // Fix code so checks pass, then test incompatible schema + corruption + strict validation
    createSampleWorkspace(root, { forbidden: false });
    expect(runCliJson(root, ['index', '--json']).status).toBe(0);

    // Incompatible schemaVersion
    const validMeta = JSON.parse(readFileSync(metaPath, 'utf8')) as Record<
      string,
      unknown
    >;
    writeFileSync(
      metaPath,
      JSON.stringify({ ...validMeta, schemaVersion: 999 }),
      'utf8',
    );
    const incompat = runCliJson<{
      status: string;
      compatible: boolean;
      hit: boolean;
    }>(root, ['index', 'status', '--json']);
    expect(incompat.status).toBe(0);
    expect(incompat.json.status).toBe('incompatible');
    expect(incompat.json.compatible).toBe(false);
    expect(incompat.json.hit).toBe(false);

    // Unknown property injected into generation record / tampered inputManifest.complete = true
    expect(runCliJson(root, ['index', 'rebuild', '--json']).status).toBe(0);
    const meta2 = JSON.parse(readFileSync(metaPath, 'utf8')) as {
      generations: Array<{ file: string }>;
    };
    const gen2Path = path.join(
      root,
      '.archweave',
      'cache',
      'generations',
      firstGenerationFile(meta2),
    );
    const gen2 = JSON.parse(readFileSync(gen2Path, 'utf8')) as Record<
      string,
      unknown
    > & { inputManifest: Record<string, unknown> };
    writeFileSync(
      gen2Path,
      JSON.stringify({
        ...gen2,
        inputManifest: { ...gen2.inputManifest, complete: true },
      }),
      'utf8',
    );
    const tamperedCompleteStatus = runCliJson<{
      status: string;
      valid: boolean;
    }>(root, ['cache', 'status', '--json']);
    expect(tamperedCompleteStatus.json.status).toBe('corrupted');
    expect(tamperedCompleteStatus.json.valid).toBe(false);

    // Corrupted metadata JSON recovery (without leaking internal JSON parser details)
    writeFileSync(metaPath, '{broken json', 'utf8');
    const corruptStatus = runCliJson<{
      status: string;
      valid: boolean;
      fallbackReasons: string[];
    }>(root, ['cache', 'status', '--json']);
    expect(corruptStatus.json.status).toBe('corrupted');
    expect(corruptStatus.json.valid).toBe(false);
    const rebuiltFromCorrupt = runCliJson<{ passed: boolean }>(root, [
      'check',
      '--json',
    ]);
    expect(rebuiltFromCorrupt.status).toBe(0);
    expect(rebuiltFromCorrupt.json.passed).toBe(true);

    // Config change -> incompatible fallback
    writeFiles(root, {
      'archweave.config.json': JSON.stringify({
        schemaVersion: 1,
        architecture: { preset: 'clean' },
        rules: { 'no-forbidden-imports': 'warn' },
      }),
    });
    const afterConfig = runCliJson<{ status: string; compatible: boolean }>(
      root,
      ['cache', 'status', '--json'],
    );
    expect(afterConfig.json.status).toBe('incompatible');
    expect(afterConfig.json.compatible).toBe(false);
  }, 30_000);

  it('handles concurrent cache publication, interrupted writes, symlink escapes, resource limits, and safe cache clearing', async () => {
    const root = createTempDir();
    createSampleWorkspace(root);

    // Interrupted writes: stale temp + stale lock inside .archweave/cache
    const cacheDir = path.join(root, '.archweave', 'cache');
    mkdirSync(path.join(cacheDir, 'generations'), { recursive: true });
    const staleTmp = path.join(
      cacheDir,
      '.tmp-999999-11111111-1111-4111-8111-111111111111',
    );
    const staleLock = path.join(cacheDir, '.publish.lock');
    writeFileSync(staleTmp, 'partial', 'utf8');
    writeFileSync(
      staleLock,
      JSON.stringify({ pid: 999999, createdAt: '2020-01-01T00:00:00.000Z' }),
      'utf8',
    );
    const oldTime = new Date(Date.now() - 120_000);
    utimesSync(staleTmp, oldTime, oldTime);
    utimesSync(staleLock, oldTime, oldTime);

    // Concurrent cache publication from 4 parallel CLI processes
    const concurrentRuns = await Promise.all([
      runCliAsync(root, ['check', '--json']),
      runCliAsync(root, ['check', '--json']),
      runCliAsync(root, ['check', '--json']),
      runCliAsync(root, ['index', '--json']),
    ]);
    for (const run of concurrentRuns) {
      expect(run.status).toBe(0);
      expect(() => JSON.parse(run.stdout)).not.toThrow();
    }
    expect(existsSync(staleTmp)).toBe(false);
    expect(existsSync(staleLock)).toBe(false);
    expect(
      readdirSync(cacheDir).some((entry) => entry.startsWith('.tmp-')),
    ).toBe(false);

    // Safe cache clear preserves baseline.json, snapshots, AGENTS.md, config, and src
    writeFiles(root, {
      '.archweave/baseline.json': JSON.stringify({
        schemaVersion: 1,
        marker: 'keep-baseline',
      }),
      '.archweave/snapshots/snap-1.json': JSON.stringify({
        schemaVersion: 1,
        marker: 'keep-snap',
      }),
      'AGENTS.md': '# User custom instructions\nKeep intact.\n',
    });
    const cleared = runCliJson<{
      cleared: boolean;
      removedFiles: number;
      preserved: string[];
    }>(root, ['cache', 'clear', '--json']);
    expect(cleared.status).toBe(0);
    expect(cleared.json.cleared).toBe(true);
    expect(cleared.json.removedFiles).toBeGreaterThan(0);
    expect(existsSync(path.join(root, '.archweave', 'baseline.json'))).toBe(
      true,
    );
    expect(
      existsSync(path.join(root, '.archweave', 'snapshots', 'snap-1.json')),
    ).toBe(true);
    expect(existsSync(path.join(root, 'AGENTS.md'))).toBe(true);
    expect(existsSync(path.join(root, 'archweave.config.json'))).toBe(true);
    expect(existsSync(path.join(root, 'src', 'ui', 'screen.ts'))).toBe(true);

    // Refuse clearing if unexpected/ambiguous file exists inside .archweave/cache
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(
      path.join(cacheDir, 'ambiguous-user-file.txt'),
      'important',
      'utf8',
    );
    const refuseClear = runCli(root, ['cache', 'clear', '--json']);
    expect(refuseClear.status).not.toBe(0);
    expect(existsSync(path.join(cacheDir, 'ambiguous-user-file.txt'))).toBe(
      true,
    );
    rmSync(path.join(cacheDir, 'ambiguous-user-file.txt'), { force: true });

    // Resource limits: oversized metadata (> MAX_CACHE_METADATA_BYTES)
    writeFileSync(
      path.join(cacheDir, 'metadata.json'),
      ' '.repeat(MAX_CACHE_METADATA_BYTES + 64),
      'utf8',
    );
    const oversizedMetaStatus = runCliJson<{
      status: string;
      compatible: boolean;
    }>(root, ['cache', 'status', '--json']);
    expect(oversizedMetaStatus.json.status).toBe('corrupted');
    expect(oversizedMetaStatus.json.compatible).toBe(false);
    rmSync(cacheDir, { recursive: true, force: true });

    // Resource limits: oversized generation (> MAX_CACHE_GENERATION_BYTES) & aggregate (> MAX_CACHE_AGGREGATE_BYTES)
    expect(runCliJson(root, ['index', '--json']).status).toBe(0);
    const metaGenLimit = JSON.parse(
      readFileSync(path.join(cacheDir, 'metadata.json'), 'utf8'),
    ) as { generations: Array<{ file: string }> };
    const activeGenFile = firstGenerationFile(metaGenLimit);
    writeFileSync(
      path.join(cacheDir, 'generations', activeGenFile),
      Buffer.alloc(MAX_CACHE_GENERATION_BYTES + 128, ' '),
    );
    const oversizedGenStatus = runCliJson<{
      status: string;
      compatible: boolean;
    }>(root, ['cache', 'status', '--json']);
    expect(oversizedGenStatus.json.status).toBe('corrupted');
    expect(oversizedGenStatus.json.compatible).toBe(false);
    rmSync(cacheDir, { recursive: true, force: true });

    // Aggregate bytes exceeded across retained generation files
    mkdirSync(path.join(cacheDir, 'generations'), { recursive: true });
    const halfChunk = Math.floor(MAX_CACHE_GENERATION_BYTES * 0.8);
    writeFileSync(
      path.join(cacheDir, 'generations', `${'1'.repeat(64)}.json`),
      Buffer.alloc(halfChunk, ' '),
    );
    writeFileSync(
      path.join(cacheDir, 'generations', `${'2'.repeat(64)}.json`),
      Buffer.alloc(halfChunk, ' '),
    );
    writeFileSync(
      path.join(cacheDir, 'generations', `${'3'.repeat(64)}.json`),
      Buffer.alloc(MAX_CACHE_AGGREGATE_BYTES - 2 * halfChunk + 1024, ' '),
    );
    const overAggregateStatus = runCliJson<{ status: string }>(root, [
      'cache',
      'status',
      '--json',
    ]);
    expect(overAggregateStatus.json.status).toBe('corrupted');
    rmSync(cacheDir, { recursive: true, force: true });

    // Directory entry count limit
    mkdirSync(path.join(cacheDir, 'generations'), { recursive: true });
    for (let i = 0; i <= MAX_CACHE_DIR_ENTRIES; i += 1) {
      writeFileSync(
        path.join(
          cacheDir,
          'generations',
          `${String(i).padStart(64, '0')}.json`,
        ),
        '{}',
        'utf8',
      );
    }
    const tooManyEntries = runCliJson<{ status: string }>(root, [
      'cache',
      'status',
      '--json',
    ]);
    expect(['corrupted', 'unsafe']).toContain(tooManyEntries.json.status);
    rmSync(cacheDir, { recursive: true, force: true });

    // Symlink escape detection & safe clear refusal
    const outsideTarget = createTempDir('archweave-outside-');
    writeFileSync(
      path.join(outsideTarget, 'sentinel.txt'),
      'do-not-delete',
      'utf8',
    );
    createDirSymlink(outsideTarget, cacheDir);
    expect(lstatSync(cacheDir).isSymbolicLink()).toBe(true);

    const unsafeCacheStatus = runCliJson<{
      status: string;
      compatible: boolean;
    }>(root, ['cache', 'status', '--json']);
    expect(unsafeCacheStatus.status).toBe(2);
    expect(unsafeCacheStatus.json.status).toBe('unsafe');
    expect(unsafeCacheStatus.json.compatible).toBe(false);

    const unsafeClear = runCli(root, ['cache', 'clear']);
    expect(unsafeClear.status).not.toBe(0);
    expect(existsSync(path.join(outsideTarget, 'sentinel.txt'))).toBe(true);

    // Fallback check must still run cleanly without touching outside symlink target
    const safeCheck = runCliJson<{
      passed: boolean;
      cache: { status: string };
    }>(root, ['check', '--json']);
    expect(safeCheck.status).toBe(0);
    expect(safeCheck.json.passed).toBe(true);
    expect(safeCheck.json.cache.status).toBe('unsafe');
    expect(existsSync(path.join(outsideTarget, 'sentinel.txt'))).toBe(true);
  }, 30_000);

  it('integrates cache reporting across index, cache, scan, graph, check, context, and impact CLI commands', () => {
    const root = createTempDir();
    createSampleWorkspace(root);

    const rebuild = runCliJson<{
      analysisGeneration: string;
      cache: { status: string; recomputedInputCount: number };
      metrics: { files: number };
    }>(root, ['index', 'rebuild', '--json']);
    expect(rebuild.status).toBe(0);
    expect(rebuild.json.cache.status).toBe('miss');
    expect(rebuild.json.cache.recomputedInputCount).toBe(
      rebuild.json.metrics.files,
    );

    const idxStatus = runCliJson<{
      status: string;
      hit: boolean;
      compatible: boolean;
      analysisGeneration: string;
    }>(root, ['index', 'status', '--json']);
    expect(idxStatus.status).toBe(0);
    expect(idxStatus.json.status).toBe('hit');
    expect(idxStatus.json.hit).toBe(true);
    expect(idxStatus.json.analysisGeneration).toBe(
      rebuild.json.analysisGeneration,
    );

    const scanRes = runCliJson<{ cache: { status: string; hit: boolean } }>(
      root,
      ['scan', '--json'],
    );
    expect(scanRes.status).toBe(0);
    expect(scanRes.json.cache.status).toBe('hit');
    expect(scanRes.json.cache.hit).toBe(true);

    const graphRes = runCliJson<{ cache: { status: string; hit: boolean } }>(
      root,
      ['graph', '--json'],
    );
    expect(graphRes.status).toBe(0);
    expect(graphRes.json.cache.status).toBe('hit');

    const contextRes = runCliJson<{ cache: { status: string; hit: boolean } }>(
      root,
      ['context', 'renderSum', '--json'],
    );
    expect(contextRes.status).toBe(0);
    expect(contextRes.json.cache.status).toBe('hit');

    const impactRes = runCliJson<{ cache: { status: string; hit: boolean } }>(
      root,
      ['impact', 'src/domain/math.ts', '--json'],
    );
    expect(impactRes.status).toBe(0);
    expect(impactRes.json.cache.status).toBe('hit');

    // Human-readable outputs must stay clean and non-empty
    const humanCacheStatus = runCli(root, ['cache', 'status']);
    expect(humanCacheStatus.status).toBe(0);
    expect(humanCacheStatus.stdout).toContain('status=hit');

    const humanIndexStatus = runCli(root, ['index', 'status']);
    expect(humanIndexStatus.status).toBe(0);
    expect(humanIndexStatus.stdout).toContain('Index status: hit');
  }, 30_000);
});
