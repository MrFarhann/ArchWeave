import type { ProjectAnalysis } from '../analysis-types.js';
import type {
  ArchitectureConfig,
  ArchitectureObservation,
  ArchitecturePreset,
  BoundaryRuleConfig,
  EffectiveArchitectureModel,
  LayerDefinitionConfig,
  ModuleDefinitionConfig,
  NormalizedLayerDefinition,
  NormalizedModuleDefinition,
  NormalizedSliceGroup,
  SliceGroupConfig,
} from './types.js';

export interface PresetDefinition {
  readonly id: ArchitecturePreset;
  readonly description: string;
  readonly modules: Readonly<Record<string, readonly string[]>>;
  readonly layers: readonly {
    name: string;
    patterns: readonly string[];
    allowedTargets?: readonly string[];
    allowSameLayer?: boolean;
  }[];
  readonly features?: readonly string[];
  readonly domains?: readonly string[];
  readonly slicedLayers?: readonly string[];
  readonly publicApi?: readonly string[];
  readonly boundaries: readonly BoundaryRuleConfig[];
  readonly recommendedRules: Readonly<
    Record<string, 'off' | 'info' | 'warn' | 'error'>
  >;
}

const DEFAULT_PUBLIC_API = [
  'index.ts',
  'index.tsx',
  'index.js',
  'index.jsx',
  'index.mts',
  'index.cts',
  'index.mjs',
  'index.cjs',
  'public-api.ts',
  'public-api.js',
];

export const PRESET_DEFINITIONS: Readonly<
  Record<ArchitecturePreset, PresetDefinition>
> = {
  'type-based': {
    id: 'type-based',
    description:
      'Organizes modules by technical role (pages, components, hooks, services, models, utils).',
    modules: {
      app: ['src/app/**', 'app/**'],
      pages: ['src/pages/**', 'pages/**', 'src/routes/**', 'routes/**'],
      components: ['src/components/**', 'components/**'],
      hooks: ['src/hooks/**', 'hooks/**'],
      services: ['src/services/**', 'services/**', 'src/api/**', 'api/**'],
      utils: [
        'src/utils/**',
        'utils/**',
        'src/helpers/**',
        'helpers/**',
        'src/lib/**',
        'lib/**',
      ],
      models: ['src/models/**', 'models/**', 'src/types/**', 'types/**'],
    },
    layers: [
      {
        name: 'app',
        patterns: ['src/app/**', 'app/**'],
        allowedTargets: [
          'pages',
          'components',
          'hooks',
          'services',
          'utils',
          'models',
        ],
      },
      {
        name: 'pages',
        patterns: ['src/pages/**', 'pages/**', 'src/routes/**', 'routes/**'],
        allowedTargets: ['components', 'hooks', 'services', 'utils', 'models'],
      },
      {
        name: 'components',
        patterns: ['src/components/**', 'components/**'],
        allowedTargets: ['components', 'hooks', 'utils', 'models'],
      },
      {
        name: 'hooks',
        patterns: ['src/hooks/**', 'hooks/**'],
        allowedTargets: ['hooks', 'services', 'utils', 'models'],
      },
      {
        name: 'services',
        patterns: ['src/services/**', 'services/**', 'src/api/**', 'api/**'],
        allowedTargets: ['services', 'utils', 'models'],
      },
      {
        name: 'utils',
        patterns: [
          'src/utils/**',
          'utils/**',
          'src/helpers/**',
          'helpers/**',
          'src/lib/**',
          'lib/**',
        ],
        allowedTargets: ['utils', 'models'],
      },
      {
        name: 'models',
        patterns: ['src/models/**', 'models/**', 'src/types/**', 'types/**'],
        allowedTargets: ['models'],
      },
    ],
    boundaries: [],
    recommendedRules: {
      'no-circular-dependencies': 'error',
      'no-forbidden-imports': 'error',
      'no-layer-violations': 'error',
    },
  },
  'feature-based': {
    id: 'feature-based',
    description:
      'Organizes code into app shell, isolated feature slices, and shared modules.',
    modules: {
      app: ['src/app/**', 'app/**'],
      features: ['src/features/**', 'features/**'],
      shared: ['src/shared/**', 'shared/**', 'src/common/**', 'common/**'],
    },
    layers: [
      {
        name: 'app',
        patterns: ['src/app/**', 'app/**'],
        allowedTargets: ['features', 'shared'],
      },
      {
        name: 'features',
        patterns: ['src/features/**', 'features/**'],
        allowedTargets: ['shared'],
        allowSameLayer: true,
      },
      {
        name: 'shared',
        patterns: ['src/shared/**', 'shared/**', 'src/common/**', 'common/**'],
        allowedTargets: [],
      },
    ],
    features: ['src/features/**', 'features/**'],
    publicApi: DEFAULT_PUBLIC_API,
    boundaries: [],
    recommendedRules: {
      'no-circular-dependencies': 'error',
      'no-forbidden-imports': 'error',
      'no-layer-violations': 'error',
      'no-cross-feature-imports': 'error',
      'enforce-public-api': 'warn',
    },
  },
  'domain-based': {
    id: 'domain-based',
    description:
      'Organizes code around isolated business domains and shared kernel utilities.',
    modules: {
      app: ['src/app/**', 'app/**'],
      domains: ['src/domains/**', 'domains/**', 'src/domain/**', 'domain/**'],
      shared: ['src/shared/**', 'shared/**', 'src/kernel/**', 'kernel/**'],
    },
    layers: [
      {
        name: 'app',
        patterns: ['src/app/**', 'app/**'],
        allowedTargets: ['domains', 'shared'],
      },
      {
        name: 'domains',
        patterns: [
          'src/domains/**',
          'domains/**',
          'src/domain/**',
          'domain/**',
        ],
        allowedTargets: ['shared'],
        allowSameLayer: true,
      },
      {
        name: 'shared',
        patterns: ['src/shared/**', 'shared/**', 'src/kernel/**', 'kernel/**'],
        allowedTargets: [],
      },
    ],
    domains: ['src/domains/**', 'domains/**', 'src/domain/**', 'domain/**'],
    publicApi: DEFAULT_PUBLIC_API,
    boundaries: [],
    recommendedRules: {
      'no-circular-dependencies': 'error',
      'no-forbidden-imports': 'error',
      'no-layer-violations': 'error',
      'no-cross-domain-imports': 'error',
      'enforce-public-api': 'warn',
    },
  },
  'feature-sliced-design': {
    id: 'feature-sliced-design',
    description:
      'Enforces Feature-Sliced Design layers (app -> processes -> pages -> widgets -> features -> entities -> shared) with slice isolation and public APIs.',
    modules: {
      app: ['src/app/**', 'app/**'],
      processes: ['src/processes/**', 'processes/**'],
      pages: ['src/pages/**', 'pages/**'],
      widgets: ['src/widgets/**', 'widgets/**'],
      features: ['src/features/**', 'features/**'],
      entities: ['src/entities/**', 'entities/**'],
      shared: ['src/shared/**', 'shared/**'],
    },
    layers: [
      { name: 'app', patterns: ['src/app/**', 'app/**'] },
      { name: 'processes', patterns: ['src/processes/**', 'processes/**'] },
      { name: 'pages', patterns: ['src/pages/**', 'pages/**'] },
      { name: 'widgets', patterns: ['src/widgets/**', 'widgets/**'] },
      { name: 'features', patterns: ['src/features/**', 'features/**'] },
      { name: 'entities', patterns: ['src/entities/**', 'entities/**'] },
      { name: 'shared', patterns: ['src/shared/**', 'shared/**'] },
    ],
    features: ['src/features/**', 'features/**'],
    slicedLayers: ['pages', 'widgets', 'features', 'entities'],
    publicApi: DEFAULT_PUBLIC_API,
    boundaries: [],
    recommendedRules: {
      'no-circular-dependencies': 'error',
      'no-forbidden-imports': 'error',
      'no-layer-violations': 'error',
      'no-cross-feature-imports': 'error',
      'enforce-public-api': 'error',
    },
  },
  'atomic-design': {
    id: 'atomic-design',
    description:
      'Enforces Atomic Design UI hierarchy (pages -> templates -> organisms -> molecules -> atoms -> shared).',
    modules: {
      pages: [
        'src/pages/**',
        'pages/**',
        'src/components/pages/**',
        'components/pages/**',
      ],
      templates: [
        'src/templates/**',
        'templates/**',
        'src/components/templates/**',
        'components/templates/**',
      ],
      organisms: [
        'src/organisms/**',
        'organisms/**',
        'src/components/organisms/**',
        'components/organisms/**',
      ],
      molecules: [
        'src/molecules/**',
        'molecules/**',
        'src/components/molecules/**',
        'components/molecules/**',
      ],
      atoms: [
        'src/atoms/**',
        'atoms/**',
        'src/components/atoms/**',
        'components/atoms/**',
      ],
      shared: [
        'src/tokens/**',
        'tokens/**',
        'src/shared/**',
        'shared/**',
        'src/utils/**',
        'utils/**',
      ],
    },
    layers: [
      {
        name: 'pages',
        patterns: [
          'src/pages/**',
          'pages/**',
          'src/components/pages/**',
          'components/pages/**',
        ],
      },
      {
        name: 'templates',
        patterns: [
          'src/templates/**',
          'templates/**',
          'src/components/templates/**',
          'components/templates/**',
        ],
      },
      {
        name: 'organisms',
        patterns: [
          'src/organisms/**',
          'organisms/**',
          'src/components/organisms/**',
          'components/organisms/**',
        ],
      },
      {
        name: 'molecules',
        patterns: [
          'src/molecules/**',
          'molecules/**',
          'src/components/molecules/**',
          'components/molecules/**',
        ],
      },
      {
        name: 'atoms',
        patterns: [
          'src/atoms/**',
          'atoms/**',
          'src/components/atoms/**',
          'components/atoms/**',
        ],
      },
      {
        name: 'shared',
        patterns: [
          'src/tokens/**',
          'tokens/**',
          'src/shared/**',
          'shared/**',
          'src/utils/**',
          'utils/**',
        ],
      },
    ],
    publicApi: DEFAULT_PUBLIC_API,
    boundaries: [],
    recommendedRules: {
      'no-circular-dependencies': 'error',
      'no-forbidden-imports': 'error',
      'no-layer-violations': 'error',
    },
  },
  layered: {
    id: 'layered',
    description:
      'Enforces classic top-down layered dependencies (presentation -> application -> domain -> infrastructure).',
    modules: {
      presentation: [
        'src/presentation/**',
        'presentation/**',
        'src/ui/**',
        'ui/**',
        'src/controllers/**',
        'controllers/**',
      ],
      application: [
        'src/application/**',
        'application/**',
        'src/services/**',
        'services/**',
      ],
      domain: ['src/domain/**', 'domain/**'],
      infrastructure: [
        'src/infrastructure/**',
        'infrastructure/**',
        'src/data/**',
        'data/**',
        'src/repositories/**',
        'repositories/**',
      ],
    },
    layers: [
      {
        name: 'presentation',
        patterns: [
          'src/presentation/**',
          'presentation/**',
          'src/ui/**',
          'ui/**',
          'src/controllers/**',
          'controllers/**',
        ],
      },
      {
        name: 'application',
        patterns: [
          'src/application/**',
          'application/**',
          'src/services/**',
          'services/**',
        ],
      },
      { name: 'domain', patterns: ['src/domain/**', 'domain/**'] },
      {
        name: 'infrastructure',
        patterns: [
          'src/infrastructure/**',
          'infrastructure/**',
          'src/data/**',
          'data/**',
          'src/repositories/**',
          'repositories/**',
        ],
      },
    ],
    publicApi: DEFAULT_PUBLIC_API,
    boundaries: [],
    recommendedRules: {
      'no-circular-dependencies': 'error',
      'no-forbidden-imports': 'error',
      'no-layer-violations': 'error',
    },
  },
  clean: {
    id: 'clean',
    description:
      'Enforces Clean Architecture inward dependency rule (frameworks -> adapters -> application -> entities).',
    modules: {
      frameworks: [
        'src/frameworks/**',
        'frameworks/**',
        'src/infrastructure/**',
        'infrastructure/**',
        'src/web/**',
        'web/**',
      ],
      adapters: [
        'src/adapters/**',
        'adapters/**',
        'src/interface-adapters/**',
        'interface-adapters/**',
        'src/controllers/**',
        'controllers/**',
        'src/presenters/**',
        'presenters/**',
      ],
      application: [
        'src/application/**',
        'application/**',
        'src/use-cases/**',
        'use-cases/**',
        'src/usecases/**',
        'usecases/**',
      ],
      entities: [
        'src/entities/**',
        'entities/**',
        'src/domain/**',
        'domain/**',
      ],
    },
    layers: [
      {
        name: 'frameworks',
        patterns: [
          'src/frameworks/**',
          'frameworks/**',
          'src/infrastructure/**',
          'infrastructure/**',
          'src/web/**',
          'web/**',
        ],
      },
      {
        name: 'adapters',
        patterns: [
          'src/adapters/**',
          'adapters/**',
          'src/interface-adapters/**',
          'interface-adapters/**',
          'src/controllers/**',
          'controllers/**',
          'src/presenters/**',
          'presenters/**',
        ],
      },
      {
        name: 'application',
        patterns: [
          'src/application/**',
          'application/**',
          'src/use-cases/**',
          'use-cases/**',
          'src/usecases/**',
          'usecases/**',
        ],
      },
      {
        name: 'entities',
        patterns: [
          'src/entities/**',
          'entities/**',
          'src/domain/**',
          'domain/**',
        ],
      },
    ],
    publicApi: DEFAULT_PUBLIC_API,
    boundaries: [],
    recommendedRules: {
      'no-circular-dependencies': 'error',
      'no-forbidden-imports': 'error',
      'no-layer-violations': 'error',
    },
  },
  hexagonal: {
    id: 'hexagonal',
    description:
      'Enforces Ports & Adapters (Hexagonal) dependency inversion (adapters -> application/ports -> domain).',
    modules: {
      adapters: [
        'src/adapters/**',
        'adapters/**',
        'src/infrastructure/**',
        'infrastructure/**',
      ],
      application: [
        'src/application/**',
        'application/**',
        'src/ports/**',
        'ports/**',
      ],
      domain: ['src/domain/**', 'domain/**', 'src/core/**', 'core/**'],
    },
    layers: [
      {
        name: 'adapters',
        patterns: [
          'src/adapters/**',
          'adapters/**',
          'src/infrastructure/**',
          'infrastructure/**',
        ],
      },
      {
        name: 'application',
        patterns: [
          'src/application/**',
          'application/**',
          'src/ports/**',
          'ports/**',
        ],
      },
      {
        name: 'domain',
        patterns: ['src/domain/**', 'domain/**', 'src/core/**', 'core/**'],
      },
    ],
    publicApi: DEFAULT_PUBLIC_API,
    boundaries: [],
    recommendedRules: {
      'no-circular-dependencies': 'error',
      'no-forbidden-imports': 'error',
      'no-layer-violations': 'error',
    },
  },
  custom: {
    id: 'custom',
    description:
      'User-defined modules, layers, boundaries, and naming rules without preset defaults.',
    modules: {},
    layers: [],
    boundaries: [],
    recommendedRules: {},
  },
};

function asPatternList(
  value: string | readonly string[] | undefined,
): string[] {
  if (!value) return [];
  return typeof value === 'string' ? [value] : [...value];
}

function normalizeModule(
  name: string,
  def: ModuleDefinitionConfig,
  fromPreset: boolean,
): NormalizedModuleDefinition {
  if (typeof def === 'string' || Array.isArray(def)) {
    return {
      name,
      patterns: asPatternList(def),
      publicApi: [],
      internal: [],
      allowSameModule: true,
      fromPreset,
    };
  }
  return {
    name,
    patterns: asPatternList(def.pattern),
    publicApi: [...(def.publicApi ?? [])],
    internal: [...(def.internal ?? [])],
    allowSameModule: def.allowSameModule ?? true,
    ...(def.description ? { description: def.description } : {}),
    fromPreset,
  };
}

function normalizeSliceGroup(
  def: SliceGroupConfig | undefined,
  fromPreset: boolean,
): NormalizedSliceGroup | undefined {
  if (!def) return undefined;
  if (typeof def === 'string' || Array.isArray(def)) {
    return {
      patterns: asPatternList(def),
      publicApi: [],
      internal: [],
      fromPreset,
    };
  }
  return {
    patterns: asPatternList(def.pattern),
    publicApi: [...(def.publicApi ?? [])],
    internal: [...(def.internal ?? [])],
    fromPreset,
  };
}

/** Merge preset defaults (when explicitly configured) with user architecture settings. */
export function resolveArchitectureModel(
  config?: ArchitectureConfig,
): EffectiveArchitectureModel {
  const presetId = config?.preset;
  const preset = presetId ? PRESET_DEFINITIONS[presetId] : undefined;
  const modules = new Map<string, NormalizedModuleDefinition>();
  if (preset) {
    for (const [name, patterns] of Object.entries(preset.modules)) {
      modules.set(name, normalizeModule(name, [...patterns], true));
    }
  }
  if (config?.modules) {
    for (const [name, def] of Object.entries(config.modules)) {
      modules.set(name, normalizeModule(name, def, false));
    }
  }

  let layers: NormalizedLayerDefinition[] = [];
  if (config?.layers && config.layers.length > 0) {
    if (typeof config.layers[0] === 'string') {
      const names = config.layers as string[];
      layers = names.map((name, rank) => {
        const mod = modules.get(name);
        const presetLayer = preset?.layers.find((entry) => entry.name === name);
        return {
          name,
          rank,
          patterns:
            mod?.patterns ?? (presetLayer ? [...presetLayer.patterns] : []),
          allowSameLayer: presetLayer?.allowSameLayer ?? true,
          publicApi: mod?.publicApi ?? [],
          internal: mod?.internal ?? [],
          fromPreset: !mod && Boolean(presetLayer),
        };
      });
    } else {
      const defs = config.layers as LayerDefinitionConfig[];
      layers = defs.map((entry, rank) => {
        const mod = modules.get(entry.name);
        return {
          name: entry.name,
          rank,
          patterns: entry.pattern
            ? asPatternList(entry.pattern)
            : (mod?.patterns ?? []),
          ...(entry.allow ? { allowedTargets: [...entry.allow] } : {}),
          ...(entry.disallow ? { disallowedTargets: [...entry.disallow] } : {}),
          allowSameLayer: entry.allowSameLayer ?? true,
          publicApi: [...(entry.publicApi ?? mod?.publicApi ?? [])],
          internal: [...(entry.internal ?? mod?.internal ?? [])],
          fromPreset: false,
        };
      });
    }
  } else if (preset) {
    layers = preset.layers.map((entry, rank) => {
      const userModule = config?.modules?.[entry.name];
      const mod = modules.get(entry.name);
      return {
        name: entry.name,
        rank,
        patterns: mod?.patterns ?? [...entry.patterns],
        ...(entry.allowedTargets
          ? { allowedTargets: [...entry.allowedTargets] }
          : {}),
        allowSameLayer: entry.allowSameLayer ?? true,
        publicApi: mod?.publicApi ?? [],
        internal: mod?.internal ?? [],
        fromPreset: !userModule,
      };
    });
  }

  const features =
    normalizeSliceGroup(config?.features, false) ??
    (preset?.features
      ? normalizeSliceGroup([...preset.features], true)
      : undefined);
  const domains =
    normalizeSliceGroup(config?.domains, false) ??
    (preset?.domains
      ? normalizeSliceGroup([...preset.domains], true)
      : undefined);

  const publicApi = [
    ...(config?.publicApi ?? preset?.publicApi ?? DEFAULT_PUBLIC_API),
  ];
  const internal = [...(config?.internal ?? [])];
  const boundaries = [
    ...(preset?.boundaries ?? []),
    ...(config?.boundaries ?? []),
  ];
  const naming = {
    files: [...(config?.naming?.files ?? [])],
    directories: [...(config?.naming?.directories ?? [])],
  };
  const slicedLayers = new Set<string>(preset?.slicedLayers ?? []);

  return {
    ...(presetId ? { preset: presetId } : {}),
    modules,
    layers,
    ...(features ? { features } : {}),
    ...(domains ? { domains } : {}),
    publicApi,
    internal,
    boundaries,
    naming,
    slicedLayers,
  };
}

/**
 * Observe structural conventions present in discovered files without enforcing them.
 * Never returns active policies or enforces inferred conventions automatically.
 */
export function inspectArchitectureCandidates(
  analysis: ProjectAnalysis,
): ArchitectureObservation[] {
  const files = analysis.candidateFiles.length
    ? analysis.candidateFiles
    : analysis.files;
  const has = (re: RegExp) => files.filter((file) => re.test(file));
  const observations: ArchitectureObservation[] = [];

  const fsdSignals = {
    app: has(/(?:^|\/)app\//),
    pages: has(/(?:^|\/)pages\//),
    widgets: has(/(?:^|\/)widgets\//),
    features: has(/(?:^|\/)features\//),
    entities: has(/(?:^|\/)entities\//),
    shared: has(/(?:^|\/)shared\//),
  };
  const fsdHits = Object.entries(fsdSignals)
    .filter(([, list]) => list.length > 0)
    .map(([name]) => name);
  if (fsdHits.includes('entities') || fsdHits.includes('widgets')) {
    observations.push({
      preset: 'feature-sliced-design',
      confidence: fsdHits.length >= 4 ? 'high' : 'medium',
      evidence: fsdHits.map((layer) => `directory:${layer}`),
      note: 'Observation only; not enforced without explicit configuration.',
    });
  }

  const atomicHits = ['atoms', 'molecules', 'organisms', 'templates'].filter(
    (name) => files.some((file) => new RegExp(`(?:^|/)${name}/`).test(file)),
  );
  if (atomicHits.length >= 2) {
    observations.push({
      preset: 'atomic-design',
      confidence: atomicHits.length >= 3 ? 'high' : 'medium',
      evidence: atomicHits.map((layer) => `directory:${layer}`),
      note: 'Observation only; not enforced without explicit configuration.',
    });
  }

  const featureHits = has(/(?:^|\/)features\//);
  if (featureHits.length > 0 && !fsdHits.includes('entities')) {
    observations.push({
      preset: 'feature-based',
      confidence: has(/(?:^|\/)shared\//).length > 0 ? 'high' : 'medium',
      evidence: [
        `features:${featureHits[0]}`,
        ...(has(/(?:^|\/)shared\//).length > 0 ? ['directory:shared'] : []),
      ],
      note: 'Observation only; not enforced without explicit configuration.',
    });
  }

  const domainHits = has(/(?:^|\/)domains?\//);
  if (
    domainHits.length > 0 &&
    has(/(?:^|\/)(?:use-?cases|adapters|frameworks)\//).length === 0
  ) {
    observations.push({
      preset: 'domain-based',
      confidence:
        has(/(?:^|\/)(?:shared|kernel)\//).length > 0 ? 'high' : 'medium',
      evidence: [`domain:${domainHits[0]}`],
      note: 'Observation only; not enforced without explicit configuration.',
    });
  }

  const cleanHits = ['entities', 'use-cases', 'adapters', 'frameworks'].filter(
    (name) =>
      files.some((file) =>
        new RegExp(
          `(?:^|/)${name === 'use-cases' ? 'use-?cases' : name}/`,
        ).test(file),
      ),
  );
  if (
    cleanHits.includes('use-cases') ||
    (cleanHits.includes('adapters') && cleanHits.includes('entities'))
  ) {
    observations.push({
      preset: 'clean',
      confidence: cleanHits.length >= 3 ? 'high' : 'medium',
      evidence: cleanHits.map((layer) => `directory:${layer}`),
      note: 'Observation only; not enforced without explicit configuration.',
    });
  }

  const hexHits = ['ports', 'adapters', 'domain'].filter((name) =>
    files.some((file) => new RegExp(`(?:^|/)${name}/`).test(file)),
  );
  if (
    hexHits.includes('ports') ||
    (hexHits.includes('adapters') && hexHits.includes('domain'))
  ) {
    observations.push({
      preset: 'hexagonal',
      confidence: hexHits.length >= 2 ? 'high' : 'medium',
      evidence: hexHits.map((layer) => `directory:${layer}`),
      note: 'Observation only; not enforced without explicit configuration.',
    });
  }

  const layeredHits = [
    'presentation',
    'application',
    'domain',
    'infrastructure',
  ].filter((name) =>
    files.some((file) => new RegExp(`(?:^|/)${name}/`).test(file)),
  );
  if (layeredHits.length >= 2) {
    observations.push({
      preset: 'layered',
      confidence: layeredHits.length >= 3 ? 'high' : 'medium',
      evidence: layeredHits.map((layer) => `directory:${layer}`),
      note: 'Observation only; not enforced without explicit configuration.',
    });
  }

  const typeHits = [
    'components',
    'hooks',
    'services',
    'utils',
    'models',
    'types',
  ].filter((name) =>
    files.some((file) => new RegExp(`(?:^|/)${name}/`).test(file)),
  );
  if (typeHits.length >= 2) {
    observations.push({
      preset: 'type-based',
      confidence: typeHits.length >= 3 ? 'high' : 'medium',
      evidence: typeHits.map((dir) => `directory:${dir}`),
      note: 'Observation only; not enforced without explicit configuration.',
    });
  }

  const rank = { high: 0, medium: 1, low: 2 };
  return observations.sort(
    (a, b) =>
      rank[a.confidence] - rank[b.confidence] ||
      a.preset.localeCompare(b.preset, 'en'),
  );
}
