import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { analyzeProject } from '../src/analyzer.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function fixture(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-ignore-'));
  roots.push(root);
  return root;
}

function file(root: string, relative: string, content = ''): void {
  const absolute = path.join(root, relative);
  mkdirSync(path.dirname(absolute), { recursive: true });
  writeFileSync(absolute, content);
}

describe('scanner ignore handling', () => {
  it('honors nested rules and negation for discovery and candidate paths', () => {
    const root = fixture();
    file(root, '.gitignore', 'private/\n*.generated.ts\n!keep.generated.ts\n');
    file(root, 'private/secret.ts', 'export const secret = 1;');
    file(root, 'app.generated.ts');
    file(root, 'keep.generated.ts');
    file(root, 'src/.gitignore', '*.vue\n!Visible.vue\n');
    file(root, 'src/Hidden.vue', '<template>hidden</template>');
    file(root, 'src/Visible.vue', '<template>visible</template>');
    file(root, 'src/index.ts', 'export const index = 1;');
    file(root, 'angular.json', '{}');
    file(root, 'notes.txt', 'not an analysis candidate');
    file(root, '.env.local.ts', 'export const secret = 1;');
    const result = analyzeProject(root);
    expect(result.files).toEqual(['keep.generated.ts', 'src/index.ts']);
    expect(result.candidateFiles).toEqual([
      'angular.json',
      'keep.generated.ts',
      'src/Visible.vue',
      'src/index.ts',
    ]);
    expect(result.symbols.map((symbol) => symbol.name)).toEqual(['index']);
  });

  it('does not read nested ignore files inside an ignored directory', () => {
    const root = fixture();
    file(root, '.gitignore', 'ignored/\n');
    file(root, 'ignored/.gitignore', '!restore.ts\n');
    file(root, 'ignored/restore.ts', 'export const restored = true;');
    expect(analyzeProject(root).candidateFiles).toEqual([]);
  });

  it('keeps sensitive directories out of discovery and compiler resolution', () => {
    const root = fixture();
    file(root, '.ssh/key.ts', 'export const sshSecret = 1;');
    file(root, '.gnupg/private.ts', 'export const pgpSecret = 1;');
    file(root, 'credentials/private.ts', 'export const credentialSecret = 1;');
    file(root, '.env.local.ts', 'export const envSecret = 1;');
    file(root, 'src/secret-helper.ts', 'export const usefulCode = 1;');
    file(
      root,
      'src/index.ts',
      "import { sshSecret } from '../.ssh/key.js';\nexport const value = sshSecret;\n",
    );
    const result = analyzeProject(root);
    expect(result.files).toEqual(['src/index.ts', 'src/secret-helper.ts']);
    expect(result.symbols.map((symbol) => symbol.name)).not.toContain(
      'sshSecret',
    );
    expect(result.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          specifier: '../.ssh/key.js',
          resolution: 'unresolved',
        }),
      ]),
    );
  });
});
