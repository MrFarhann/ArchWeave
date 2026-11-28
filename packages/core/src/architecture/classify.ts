import path from 'node:path';
import picomatch from 'picomatch';
import type { DetectedPackage, ProjectAnalysis } from '../analysis-types.js';
import type { Workspace } from '../workspace/index.js';
import { resolveWorkspacePackagePublicFiles } from '../workspace/resolve.js';
import type {
  ClassificationContext,
  EffectiveArchitectureModel,
  FileArchitectureClassification,
} from './types.js';

const matcherCache = new Map<string, (value: string) => boolean>();

export function getGlobMatcher(pattern: string): (value: string) => boolean {
  const normalized = pattern.replace(/^\.\//, '');
  let fn = matcherCache.get(normalized);
  if (!fn) {
    fn = picomatch(normalized, { dot: true });
    matcherCache.set(normalized, fn);
  }
  return fn;
}

export function matchAnyPattern(
  patterns: readonly string[],
  value: string,
): string | undefined {
  let bestPattern: string | undefined;
  let bestScore = -1;
  for (const pattern of patterns) {
    if (!getGlobMatcher(pattern)(value)) continue;
    const score = staticPrefixLength(pattern);
    if (score > bestScore) {
      bestScore = score;
      bestPattern = pattern;
    }
  }
  return bestPattern;
}

function staticPrefixLength(pattern: string): number {
  const normalized = pattern.replace(/^\.\//, '');
  const wildcard = normalized.search(/[*?[{!]/);
  return wildcard === -1 ? normalized.length + 1000 : wildcard;
}

function staticDirectoryPrefix(pattern: string): string {
  const normalized = pattern.replace(/^\.\//, '');
  const wildcard = normalized.search(/[*?[{!]/);
  const head = wildcard === -1 ? normalized : normalized.slice(0, wildcard);
  const slashIndex = head.lastIndexOf('/');
  return slashIndex === -1 ? '' : head.slice(0, slashIndex + 1);
}

function stripExtension(name: string): string {
  const dot = name.indexOf('.');
  return dot <= 0 ? name : name.slice(0, dot);
}

function extractSlice(
  patterns: readonly string[],
  targetPath: string,
):
  | { sliceName: string; sliceRoot: string; isSingleFileSlice: boolean }
  | undefined {
  const matched = matchAnyPattern(patterns, targetPath);
  if (!matched) return undefined;
  const prefix = staticDirectoryPrefix(matched);
  if (!targetPath.startsWith(prefix)) return undefined;
  const remainder = targetPath.slice(prefix.length);
  if (!remainder) return undefined;
  const parts = remainder.split('/');
  if (parts.length > 1) {
    const sliceName = parts[0];
    return {
      sliceName,
      sliceRoot: `${prefix}${sliceName}/`,
      isSingleFileSlice: false,
    };
  }
  const stem = stripExtension(parts[0]);
  if (stem === 'index' || stem === 'public-api') return undefined;
  return {
    sliceName: stem,
    sliceRoot: prefix,
    isSingleFileSlice: true,
  };
}

function matchesPublicApiPattern(
  patterns: readonly string[],
  relativeWithinUnit: string,
  packageRelativeFile: string,
  workspaceFile: string,
): boolean {
  for (const pattern of patterns) {
    const normalized = pattern.replace(/^\.\//, '');
    const matcher = getGlobMatcher(normalized);
    if (normalized.includes('/')) {
      if (
        matcher(relativeWithinUnit) ||
        matcher(packageRelativeFile) ||
        matcher(workspaceFile)
      )
        return true;
    } else if (matcher(relativeWithinUnit)) {
      return true;
    }
  }
  return false;
}

export function ownerPackageForFile(
  file: string,
  packages: readonly DetectedPackage[],
): DetectedPackage | undefined {
  let best: DetectedPackage | undefined;
  for (const pkg of packages) {
    if (pkg.path === '.' || file.startsWith(`${pkg.path}/`)) {
      if (!best || pkg.path.length > best.path.length) best = pkg;
    }
  }
  return best;
}

export type { ClassificationContext };

/**
 * Classify every discovered source file against effective architecture models
 * (workspace model + optional per-package models).
 */
export function classifyWorkspaceArchitecture(
  analysis: ProjectAnalysis,
  workspaceModel: EffectiveArchitectureModel,
  packageModels?: ReadonlyMap<string, EffectiveArchitectureModel>,
  workspace?: Workspace,
): ClassificationContext {
  const classifications = new Map<string, FileArchitectureClassification>();
  const modelByFile = new Map<string, EffectiveArchitectureModel>();
  const packagePublicFiles = new Map<string, Set<string>>();

  if (workspace) {
    for (const pkg of workspace.packages) {
      const entries = resolveWorkspacePackagePublicFiles(pkg, analysis.files);
      if (entries.size > 0) packagePublicFiles.set(pkg.relativePath, entries);
    }
  }

  for (const file of analysis.files) {
    const pkg = ownerPackageForFile(file, analysis.workspace.packages);
    const packagePath = pkg?.path ?? '.';
    const packageName = pkg?.name;
    const prefix = packagePath === '.' ? '' : `${packagePath}/`;
    const packageRelativeFile = file.startsWith(prefix)
      ? file.slice(prefix.length)
      : file;

    const packageScopedModel = packageModels?.get(packagePath);
    const model = packageScopedModel ?? workspaceModel;
    const isPackageScoped = packageScopedModel !== undefined;
    modelByFile.set(file, model);

    // Match module
    let bestModule: { name: string; score: number; prefix: string } | undefined;
    for (const mod of model.modules.values()) {
      const target =
        mod.fromPreset || isPackageScoped ? packageRelativeFile : file;
      const matched = matchAnyPattern(mod.patterns, target);
      if (!matched) continue;
      const score = staticPrefixLength(matched);
      if (!bestModule || score > bestModule.score) {
        bestModule = {
          name: mod.name,
          score,
          prefix: staticDirectoryPrefix(matched),
        };
      }
    }

    // Match layer
    let bestLayer:
      | { name: string; rank: number; score: number; prefix: string }
      | undefined;
    for (const layer of model.layers) {
      const target =
        layer.fromPreset || isPackageScoped ? packageRelativeFile : file;
      const matched = matchAnyPattern(layer.patterns, target);
      if (!matched) continue;
      const score = staticPrefixLength(matched);
      if (!bestLayer || score > bestLayer.score) {
        bestLayer = {
          name: layer.name,
          rank: layer.rank,
          score,
          prefix: staticDirectoryPrefix(matched),
        };
      }
    }

    // Match feature slice (explicit features config or sliced layers like FSD)
    let featureSlice:
      | { sliceName: string; sliceRoot: string; isSingleFileSlice: boolean }
      | undefined;
    if (model.features) {
      const target =
        model.features.fromPreset || isPackageScoped
          ? packageRelativeFile
          : file;
      featureSlice = extractSlice(model.features.patterns, target);
    }
    if (!featureSlice && bestLayer && model.slicedLayers.has(bestLayer.name)) {
      const layerDef = model.layers.find(
        (entry) => entry.name === bestLayer.name,
      );
      if (layerDef) {
        const target =
          layerDef.fromPreset || isPackageScoped ? packageRelativeFile : file;
        featureSlice = extractSlice(layerDef.patterns, target);
      }
    }

    // Match domain slice
    let domainSlice:
      | { sliceName: string; sliceRoot: string; isSingleFileSlice: boolean }
      | undefined;
    if (model.domains) {
      const target =
        model.domains.fromPreset || isPackageScoped
          ? packageRelativeFile
          : file;
      domainSlice = extractSlice(model.domains.patterns, target);
    }

    const moduleDef = bestModule
      ? model.modules.get(bestModule.name)
      : undefined;
    const layerDef = bestLayer
      ? model.layers.find((entry) => entry.name === bestLayer.name)
      : undefined;

    const unitRoot =
      featureSlice?.sliceRoot ??
      domainSlice?.sliceRoot ??
      bestModule?.prefix ??
      bestLayer?.prefix ??
      '';
    const relativeTarget =
      (moduleDef?.fromPreset ?? layerDef?.fromPreset ?? isPackageScoped)
        ? packageRelativeFile
        : file;
    const relativeWithinUnit = relativeTarget.startsWith(unitRoot)
      ? relativeTarget.slice(unitRoot.length)
      : path.posix.basename(relativeTarget);

    const internalPatterns = [
      ...model.internal,
      ...(moduleDef?.internal ?? []),
      ...(layerDef?.internal ?? []),
      ...(model.features && featureSlice ? model.features.internal : []),
      ...(model.domains && domainSlice ? model.domains.internal : []),
    ];
    const isInternal = matchesPublicApiPattern(
      internalPatterns,
      relativeWithinUnit,
      packageRelativeFile,
      file,
    );

    const publicPatterns = [
      ...(moduleDef?.publicApi.length ? moduleDef.publicApi : []),
      ...(layerDef?.publicApi.length ? layerDef.publicApi : []),
      ...(model.features && featureSlice && model.features.publicApi.length
        ? model.features.publicApi
        : []),
      ...(model.domains && domainSlice && model.domains.publicApi.length
        ? model.domains.publicApi
        : []),
    ];
    const effectivePublicPatterns = publicPatterns.length
      ? publicPatterns
      : model.publicApi;

    const pkgPublicSet = packagePublicFiles.get(packagePath);
    const isPkgPublic = pkgPublicSet?.has(file) ?? false;
    const isUnitPublic =
      !isInternal &&
      (matchesPublicApiPattern(
        effectivePublicPatterns,
        relativeWithinUnit,
        packageRelativeFile,
        file,
      ) ||
        Boolean(featureSlice?.isSingleFileSlice) ||
        Boolean(domainSlice?.isSingleFileSlice));

    const hasExplicitUnitPublicApi =
      Boolean(
        moduleDef && !moduleDef.fromPreset && moduleDef.publicApi.length > 0,
      ) ||
      Boolean(
        layerDef && !layerDef.fromPreset && layerDef.publicApi.length > 0,
      ) ||
      Boolean(bestModule && moduleDef && !moduleDef.fromPreset) ||
      Boolean(model.features && featureSlice && !model.features.fromPreset) ||
      Boolean(model.domains && domainSlice && !model.domains.fromPreset);

    const publicApiExpected =
      Boolean(featureSlice) ||
      Boolean(domainSlice) ||
      hasExplicitUnitPublicApi ||
      Boolean(pkgPublicSet && pkgPublicSet.size > 0);

    const featureKey = featureSlice
      ? `${packagePath}::${bestLayer && model.slicedLayers.has(bestLayer.name) ? `${bestLayer.name}/` : ''}${featureSlice.sliceName}`
      : undefined;
    const domainKey = domainSlice
      ? `${packagePath}::${domainSlice.sliceName}`
      : undefined;
    const moduleScopeKey = bestModule
      ? `${packagePath}::${bestModule.name}`
      : undefined;

    classifications.set(file, {
      file,
      packagePath,
      ...(packageName ? { packageName } : {}),
      packageRelativeFile,
      ...(bestModule ? { module: bestModule.name, moduleScopeKey } : {}),
      ...(bestLayer
        ? { layer: bestLayer.name, layerRank: bestLayer.rank }
        : {}),
      ...(featureKey && featureSlice
        ? { feature: featureKey, featureName: featureSlice.sliceName }
        : {}),
      ...(domainKey && domainSlice
        ? { domain: domainKey, domainName: domainSlice.sliceName }
        : {}),
      isPublicApi: isPkgPublic || isUnitPublic,
      isInternal,
      publicApiExpected,
    });
  }

  return {
    classifications,
    packagePublicFiles,
    modelByFile,
  };
}

/** Match a boundary selector against a file's architectural classification or package/path. */
export function matchesArchitectureSelector(
  classification: FileArchitectureClassification,
  selector: string,
): boolean {
  if (selector === '*') return true;
  if (
    classification.module === selector ||
    classification.layer === selector ||
    classification.packagePath === selector ||
    classification.packageName === selector ||
    classification.featureName === selector ||
    classification.domainName === selector
  )
    return true;
  if (
    selector.includes('*') ||
    selector.includes('?') ||
    selector.includes('/')
  ) {
    const match = getGlobMatcher(selector);
    if (
      match(classification.file) ||
      match(classification.packagePath) ||
      (classification.packageName ? match(classification.packageName) : false)
    )
      return true;
  }
  return false;
}
