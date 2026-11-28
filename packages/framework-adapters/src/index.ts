import {
  dependencyConstraint,
  type FrameworkAdapter,
  type FrameworkAdapterRegistry,
} from '@archweave/core';

/** Detection and candidate discovery only. No framework semantic analysis is implemented yet. */
function detectionAdapter(
  id: string,
  dependency: string,
  candidate: RegExp,
): FrameworkAdapter {
  return {
    id,
    detect(project) {
      const versionConstraint = dependencyConstraint(project, dependency);
      if (!versionConstraint) return undefined;
      return {
        adapter: id,
        confidence: 'high',
        versionConstraint,
        evidence: [{ kind: 'dependency', value: dependency }],
      };
    },
    discoverFiles(project) {
      return project.files.filter((file) => candidate.test(file));
    },
  };
}

/** These adapters identify candidate files only; they do not imply complete framework support. */
export const frameworkDetectionAdapters: readonly FrameworkAdapter[] = [
  detectionAdapter('react', 'react', /\.[jt]sx$/i),
  detectionAdapter(
    'nextjs',
    'next',
    /(?:^|\/)(?:(?:app|pages)\/.*\.[jt]sx?|next\.config\.[cm]?[jt]s)$/i,
  ),
  detectionAdapter('vue', 'vue', /\.vue$/i),
  detectionAdapter(
    'nuxt',
    'nuxt',
    /(?:\.vue$|(?:^|\/)nuxt\.config\.[cm]?[jt]s$|(?:^|\/)server\/.*\.[jt]s$)/i,
  ),
  detectionAdapter(
    'nestjs',
    '@nestjs/core',
    /\.(?:module|controller|service)\.[jt]s$/i,
  ),
  detectionAdapter(
    'angular',
    '@angular/core',
    /\.(?:component|directive|pipe|service|module)\.[jt]s$/i,
  ),
];

/** Adds detection adapters to a caller-owned registry so selections can be composed. */
export function registerFrameworkDetectionAdapters(
  registry: FrameworkAdapterRegistry,
): void {
  for (const adapter of frameworkDetectionAdapters) registry.register(adapter);
}
