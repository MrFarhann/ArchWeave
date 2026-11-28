import {
  dependencyConstraint,
  type FrameworkAdapter,
  type FrameworkDetection,
  type FrameworkPackage,
} from '@archweave/core';

const TYPESCRIPT_FILE = /\.(?:[cm]?ts|tsx)$/i;
const TSCONFIG = /(?:^|\/)tsconfig(?:\.[^/]*)?\.json$/i;

export const typescriptAdapter: FrameworkAdapter = {
  id: 'typescript',
  detect(project: FrameworkPackage): FrameworkDetection | undefined {
    const file = project.files
      .filter((path) => TYPESCRIPT_FILE.test(path))
      .sort()[0];
    const config = project.files
      .filter((path) => TSCONFIG.test(path))
      .sort()[0];
    const versionConstraint = dependencyConstraint(project, 'typescript');
    if (!file && !config && !versionConstraint) return undefined;
    const evidence: FrameworkDetection['evidence'][number][] = [];
    if (file) evidence.push({ kind: 'file', value: file });
    if (config) evidence.push({ kind: 'configuration', value: config });
    if (versionConstraint)
      evidence.push({ kind: 'dependency', value: 'typescript' });
    return {
      adapter: 'typescript',
      confidence: file || config ? 'high' : 'medium',
      ...(versionConstraint ? { versionConstraint } : {}),
      evidence,
    };
  },
  discoverFiles(project: FrameworkPackage): readonly string[] {
    return project.files.filter((file) => TYPESCRIPT_FILE.test(file));
  },
};
