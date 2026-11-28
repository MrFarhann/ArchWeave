export const ARCHITECTURE_PRESETS = [
  'type-based',
  'feature-based',
  'domain-based',
  'feature-sliced-design',
  'atomic-design',
  'layered',
  'clean',
  'hexagonal',
  'custom',
] as const;

export type ArchitecturePreset = (typeof ARCHITECTURE_PRESETS)[number];

export const NAMING_STYLES = [
  'kebab-case',
  'camelCase',
  'PascalCase',
  'snake_case',
  'SCREAMING_SNAKE_CASE',
] as const;

export type NamingStyle = (typeof NAMING_STYLES)[number];

export interface ModuleObjectConfig {
  pattern: string | string[];
  publicApi?: string[];
  internal?: string[];
  allowSameModule?: boolean;
  description?: string;
}

export type ModuleDefinitionConfig = string | string[] | ModuleObjectConfig;

export interface LayerDefinitionConfig {
  name: string;
  pattern?: string | string[];
  allow?: string[];
  disallow?: string[];
  allowSameLayer?: boolean;
  publicApi?: string[];
  internal?: string[];
}

export interface SliceGroupObjectConfig {
  pattern: string | string[];
  publicApi?: string[];
  internal?: string[];
}

export type SliceGroupConfig = string | string[] | SliceGroupObjectConfig;

export interface BoundaryRuleConfig {
  from: string | string[];
  allow?: string[];
  disallow?: string[];
  dependencyKind?: 'all' | 'runtime' | 'type';
  allowTypeOnly?: boolean;
  message?: string;
}

export interface NamingRuleConfig {
  match?: string | string[];
  ignore?: string | string[];
  style?: NamingStyle;
  regex?: string;
  prefix?: string;
  suffix?: string;
  stripAllExtensions?: boolean;
  message?: string;
}

export interface NamingConfig {
  files?: NamingRuleConfig[];
  directories?: NamingRuleConfig[];
}

export interface ArchitectureConfig {
  preset?: ArchitecturePreset;
  modules?: Record<string, ModuleDefinitionConfig>;
  layers?: string[] | LayerDefinitionConfig[];
  features?: SliceGroupConfig;
  domains?: SliceGroupConfig;
  publicApi?: string[];
  internal?: string[];
  boundaries?: BoundaryRuleConfig[];
  naming?: NamingConfig;
}

export interface NormalizedModuleDefinition {
  name: string;
  patterns: string[];
  publicApi: string[];
  internal: string[];
  allowSameModule: boolean;
  description?: string;
  fromPreset: boolean;
}

export interface NormalizedLayerDefinition {
  name: string;
  rank: number;
  patterns: string[];
  allowedTargets?: string[];
  disallowedTargets?: string[];
  allowSameLayer: boolean;
  publicApi: string[];
  internal: string[];
  fromPreset: boolean;
}

export interface NormalizedSliceGroup {
  patterns: string[];
  publicApi: string[];
  internal: string[];
  fromPreset: boolean;
}

export interface EffectiveArchitectureModel {
  preset?: ArchitecturePreset;
  modules: Map<string, NormalizedModuleDefinition>;
  layers: NormalizedLayerDefinition[];
  features?: NormalizedSliceGroup;
  domains?: NormalizedSliceGroup;
  publicApi: string[];
  internal: string[];
  boundaries: BoundaryRuleConfig[];
  naming: NamingConfig;
  slicedLayers: Set<string>;
}

export interface FileArchitectureClassification {
  file: string;
  packagePath: string;
  packageName?: string;
  packageRelativeFile: string;
  module?: string;
  moduleScopeKey?: string;
  layer?: string;
  layerRank?: number;
  feature?: string;
  featureName?: string;
  domain?: string;
  domainName?: string;
  isPublicApi: boolean;
  isInternal: boolean;
  publicApiExpected: boolean;
}

export interface ArchitectureObservation {
  preset: ArchitecturePreset;
  confidence: 'high' | 'medium' | 'low';
  evidence: string[];
  note: string;
}

export interface ClassificationContext {
  classifications: Map<string, FileArchitectureClassification>;
  packagePublicFiles: Map<string, Set<string>>;
  modelByFile: Map<string, EffectiveArchitectureModel>;
}
