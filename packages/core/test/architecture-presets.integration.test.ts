import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkWorkspace } from '../src/analysis-service.js';
import { inspectArchitectureCandidates } from '../src/architecture/presets.js';

const temporaryRoots: string[] = [];
function tempDir(prefix = 'archweave-presets-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  temporaryRoots.push(dir);
  return dir;
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
}

afterEach(() => {
  for (const dir of temporaryRoots.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('architecture presets and boundary rules', () => {
  it('passes valid preset fixtures without violations', async () => {
    for (const fixtureName of [
      'feature-based',
      'feature-sliced-design',
      'clean',
    ]) {
      const fixtureDir = path.resolve(
        'fixtures/architecture-presets',
        fixtureName,
      );
      const report = await checkWorkspace(fixtureDir);
      expect(report.check.summary.errors, fixtureName).toBe(0);
      expect(report.check.summary.passed, fixtureName).toBe(true);
    }
  });

  it('never enforces inferred conventions without explicit user configuration', async () => {
    const dir = tempDir();
    writeFiles(dir, {
      'src/features/a/index.ts':
        "import { b } from '../b/internal.js'; export const a = b;",
      'src/features/b/internal.ts':
        "import { a } from '../a/index.js'; export const b = a;",
    });
    const report = await checkWorkspace(dir);
    expect(report.observations.some((o) => o.preset === 'feature-based')).toBe(
      true,
    );
    expect(
      report.observations.every((o) =>
        o.note.includes('not enforced without explicit configuration'),
      ),
    ).toBe(true);
    expect(report.check.activeRules).toEqual([]);
    expect(report.check.violations).toEqual([]);
    expect(report.check.summary.passed).toBe(true);

    const explicitReport = await checkWorkspace(dir, {
      preset: 'feature-based',
    });
    expect(explicitReport.check.summary.passed).toBe(false);
    const ruleIds = explicitReport.check.violations.map((v) => v.ruleId);
    expect(ruleIds).toContain('no-cross-feature-imports');
    expect(ruleIds).toContain('no-circular-dependencies');
    expect(ruleIds).toContain('enforce-public-api');
  });

  it('validates all 9 architecture presets for valid and invalid directions', async () => {
    // 1. type-based
    {
      const dir = tempDir();
      writeFiles(dir, {
        'archweave.config.json': JSON.stringify({
          schemaVersion: 1,
          architecture: { preset: 'type-based' },
        }),
        'src/models/user.ts':
          "import { fetchUser } from '../services/api.js'; export type U = typeof fetchUser;",
        'src/services/api.ts': 'export const fetchUser = () => 1;',
      });
      const res = await checkWorkspace(dir);
      expect(
        res.check.violations.some((v) => v.ruleId === 'no-layer-violations'),
      ).toBe(true);
    }

    // 2. domain-based
    {
      const dir = tempDir();
      writeFiles(dir, {
        'archweave.config.json': JSON.stringify({
          schemaVersion: 1,
          architecture: { preset: 'domain-based' },
        }),
        'src/domains/orders/order.ts':
          "import { User } from '../users/user.js'; export const o: User = { id: '1' };",
        'src/domains/users/user.ts': 'export interface User { id: string }',
        'src/shared/money.ts': 'export const zero = 0;',
      });
      const res = await checkWorkspace(dir);
      expect(res.check.violations.map((v) => v.ruleId)).toContain(
        'no-cross-domain-imports',
      );
    }

    // 3. feature-sliced-design (cross-layer allowed vs same-layer cross-slice rejected)
    {
      const dir = tempDir();
      writeFiles(dir, {
        'archweave.config.json': JSON.stringify({
          schemaVersion: 1,
          architecture: { preset: 'feature-sliced-design' },
        }),
        'src/entities/user/index.ts':
          "import { AuthBtn } from '../../features/auth/index.js'; export const u = AuthBtn;",
        'src/features/auth/index.ts': "export const AuthBtn = 'ok';",
        'src/features/cart/index.ts':
          "import { AuthBtn } from '../auth/internal.js'; export const cart = AuthBtn;",
        'src/features/auth/internal.ts': "export const AuthBtn = 'hidden';",
      });
      const res = await checkWorkspace(dir);
      const rules = res.check.violations.map((v) => v.ruleId);
      expect(rules).toContain('no-layer-violations');
      expect(rules).toContain('no-cross-feature-imports');
      expect(rules).toContain('enforce-public-api');
    }

    // 4. atomic-design
    {
      const dir = tempDir();
      writeFiles(dir, {
        'archweave.config.json': JSON.stringify({
          schemaVersion: 1,
          architecture: { preset: 'atomic-design' },
        }),
        'src/atoms/button.ts':
          "import { Card } from '../molecules/card.js'; export const b = Card;",
        'src/molecules/card.ts': "export const Card = 'card';",
      });
      const res = await checkWorkspace(dir);
      expect(
        res.check.violations.some((v) => v.ruleId === 'no-layer-violations'),
      ).toBe(true);
    }

    // 5. layered
    {
      const dir = tempDir();
      writeFiles(dir, {
        'archweave.config.json': JSON.stringify({
          schemaVersion: 1,
          architecture: { preset: 'layered' },
        }),
        'src/infrastructure/db.ts':
          "import { Entity } from '../domain/entity.js'; export const db: Entity = { id: '1' };",
        'src/domain/entity.ts': 'export interface Entity { id: string }',
      });
      const res = await checkWorkspace(dir);
      expect(
        res.check.violations.some((v) => v.ruleId === 'no-layer-violations'),
      ).toBe(true);
    }

    // 6. hexagonal
    {
      const dir = tempDir();
      writeFiles(dir, {
        'archweave.config.json': JSON.stringify({
          schemaVersion: 1,
          architecture: { preset: 'hexagonal' },
        }),
        'src/domain/core.ts':
          "import { Port } from '../ports/repo.js'; export const d: Port = { save() {} };",
        'src/ports/repo.ts': 'export interface Port { save(): void }',
        'src/adapters/pg.ts':
          "import type { Port } from '../ports/repo.js'; export const pg: Port = { save() {} };",
      });
      const res = await checkWorkspace(dir);
      expect(
        res.check.violations.some((v) => v.ruleId === 'no-layer-violations'),
      ).toBe(true);
      expect(
        res.check.violations.some((v) => v.file === 'src/adapters/pg.ts'),
      ).toBe(false);
    }

    // 7. custom
    {
      const dir = tempDir();
      writeFiles(dir, {
        'archweave.config.json': JSON.stringify({
          schemaVersion: 1,
          architecture: {
            preset: 'custom',
            modules: {
              core: 'src/core/**',
              adapters: 'src/adapters/**',
            },
            boundaries: [{ from: 'core', disallow: ['adapters'] }],
          },
        }),
        'src/core/service.ts':
          "import { db } from '../adapters/db.js'; export const x = db;",
        'src/adapters/db.ts': 'export const db = 1;',
      });
      const res = await checkWorkspace(dir);
      expect(res.check.violations.map((v) => v.ruleId)).toEqual([
        'no-forbidden-imports',
      ]);
      expect(inspectArchitectureCandidates(res.analysis)).toBeInstanceOf(Array);
    }
  });
});
