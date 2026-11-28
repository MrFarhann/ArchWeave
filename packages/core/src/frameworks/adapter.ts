import type { ArchitectureRule } from '../rules/types.js';

/** Facts collected by project discovery for one package, never for the whole workspace. */
export interface FrameworkPackage {
  readonly root: string;
  /** Normalized, package-relative paths. Discovery is responsible for ignore rules. */
  readonly files: readonly string[];
  readonly manifest?: Readonly<{
    dependencies?: Readonly<Record<string, string>>;
    devDependencies?: Readonly<Record<string, string>>;
    peerDependencies?: Readonly<Record<string, string>>;
    optionalDependencies?: Readonly<Record<string, string>>;
  }>;
}

export interface DetectionEvidence {
  readonly kind: 'file' | 'dependency' | 'configuration';
  readonly value: string;
}

export interface FrameworkDetection {
  readonly adapter: string;
  readonly confidence: 'high' | 'medium' | 'low';
  /** The manifest's version constraint, not a claim about the installed version. */
  readonly versionConstraint?: string;
  readonly evidence: readonly DetectionEvidence[];
}

/**
 * Adapters only report facts. Discovery, graph construction and diagnostics remain
 * shared engine responsibilities. Additional analysis hooks can be introduced
 * when their graph and diagnostic contracts are implemented.
 */
export interface FrameworkAdapter {
  readonly id: string;
  detect(project: FrameworkPackage): FrameworkDetection | undefined;
  discoverFiles(project: FrameworkPackage): readonly string[];
  /** Optional framework-specific architectural rules contributed to the shared rule engine. */
  readonly rules?: readonly ArchitectureRule[];
  createRules?(): readonly ArchitectureRule[];
}

export function dependencyConstraint(
  project: FrameworkPackage,
  name: string,
): string | undefined {
  const manifest = project.manifest;
  return (
    manifest?.dependencies?.[name] ??
    manifest?.devDependencies?.[name] ??
    manifest?.peerDependencies?.[name] ??
    manifest?.optionalDependencies?.[name]
  );
}
