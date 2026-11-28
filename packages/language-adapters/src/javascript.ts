import type {
  FrameworkAdapter,
  FrameworkDetection,
  FrameworkPackage,
} from '@archweave/core';

const JAVASCRIPT_FILE = /\.(?:[cm]?js|jsx)$/i;

export const javascriptAdapter: FrameworkAdapter = {
  id: 'javascript',
  detect(project: FrameworkPackage): FrameworkDetection | undefined {
    const firstFile = project.files
      .filter((file) => JAVASCRIPT_FILE.test(file))
      .sort()[0];
    if (!firstFile) return undefined;
    return {
      adapter: 'javascript',
      confidence: 'high',
      evidence: [{ kind: 'file', value: firstFile }],
    };
  },
  discoverFiles(project: FrameworkPackage): readonly string[] {
    return project.files.filter((file) => JAVASCRIPT_FILE.test(file));
  },
};
