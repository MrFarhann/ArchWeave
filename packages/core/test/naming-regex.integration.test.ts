import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkWorkspace } from '../src/analysis-service.js';
import { validateProjectConfig } from '../src/config/index.js';
import { assertNonEmptyRegExp } from '../src/rules/schema.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

describe('safe naming regular expressions', () => {
  it('handles a nested-quantifier attack and preserves unanchored matching', () => {
    const pattern = assertNonEmptyRegExp('test', '^(a+)+$');
    expect(pattern.test('a'.repeat(10000))).toBe(true);
    expect(pattern.test(`${'a'.repeat(10000)}!`)).toBe(false);
    expect(assertNonEmptyRegExp('test', 'foo').test('xfooy')).toBe(true);
    expect(assertNonEmptyRegExp('test', '^foo$').test('xfooy')).toBe(false);
  });

  it.each(['(?=foo)foo', '(?<=foo)bar', '(a)\\1'])(
    'rejects unsupported non-RE2 syntax during configuration validation',
    (regex) => {
      expect(() =>
        validateProjectConfig({
          schemaVersion: 1,
          architecture: { naming: { files: [{ regex }] } },
        }),
      ).toThrow('Invalid or unsupported RE2 regex');
      expect(() =>
        validateProjectConfig({
          schemaVersion: 1,
          rules: {
            'file-naming-convention': ['error', { rules: [{ regex }] }],
          },
        }),
      ).toThrow('Invalid or unsupported RE2 regex');
    },
  );

  it('checks file and directory naming with validated RE2 syntax', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-regex-'));
    roots.push(root);
    mkdirSync(path.join(root, 'src', 'BadDir'), { recursive: true });
    writeFileSync(path.join(root, 'src', 'xfooy.ts'), 'export const x = 1;');
    writeFileSync(path.join(root, 'src', 'bar.ts'), 'export const y = 1;');
    writeFileSync(
      path.join(root, 'src', 'BadDir', 'foo.ts'),
      'export const z = 1;',
    );
    writeFileSync(
      path.join(root, 'archweave.config.json'),
      JSON.stringify({
        schemaVersion: 1,
        architecture: {
          naming: {
            files: [{ regex: 'foo' }],
            directories: [{ regex: '^[a-z]+$' }],
          },
        },
        rules: {
          'file-naming-convention': 'error',
          'directory-naming-convention': 'error',
        },
      }),
    );
    const { check } = await checkWorkspace(root);
    expect(check.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: 'file-naming-convention',
          file: 'src/bar.ts',
        }),
        expect.objectContaining({
          ruleId: 'directory-naming-convention',
          file: 'src/BadDir',
        }),
      ]),
    );
    expect(
      check.violations.some(
        (item) =>
          item.ruleId === 'file-naming-convention' &&
          item.file === 'src/xfooy.ts',
      ),
    ).toBe(false);
  });
});
