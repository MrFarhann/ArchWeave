import { lstat, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';

export interface ProjectConfig {
  schemaVersion: 1;
}
export const CONFIG_FILE = 'archweave.config.json';

/** A data-only config; no project code is loaded or executed. */
export async function readProjectConfig(
  directory: string,
): Promise<ProjectConfig | undefined> {
  const root = await realpath(directory);
  const file = path.join(root, CONFIG_FILE);
  try {
    const stat = await lstat(file);
    if (stat.isSymbolicLink() || !stat.isFile())
      throw new Error(`Configuration must be a regular file: ${file}`);
    if (stat.size > 65536)
      throw new Error(`Configuration exceeds 64 KiB: ${file}`);
    let config: unknown;
    try {
      config = JSON.parse(await readFile(file, 'utf8'));
    } catch (error) {
      throw new Error(
        `Invalid JSON in ${file}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (
      !config ||
      typeof config !== 'object' ||
      Array.isArray(config) ||
      (config as Record<string, unknown>).schemaVersion !== 1 ||
      Object.keys(config).some((key) => key !== 'schemaVersion')
    )
      throw new Error(
        `Invalid configuration in ${file}: expected only schemaVersion: 1`,
      );
    return { schemaVersion: 1 };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Initialize a config only if none exists; never replace existing content. */
export async function initializeProject(directory: string): Promise<string> {
  const root = await realpath(directory);
  const file = path.join(root, CONFIG_FILE);
  await writeFile(file, '{\n  "schemaVersion": 1\n}\n', {
    encoding: 'utf8',
    flag: 'wx',
  });
  return file;
}
