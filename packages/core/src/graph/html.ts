import type { WorkspaceCheckReport } from '../analysis-service.js';
import type { ArchitecturePreset } from '../architecture/types.js';
import { writeContainedTextFile } from '../fs-contained.js';
import { prepareEffectivePolicy } from '../rules/engine.js';
import type { RuleRegistry } from '../rules/registry.js';

export const DEFAULT_GRAPH_HTML_FILE = '.archweave/graph.html';
const MAX_HTML_SYMBOLS = 25_000;
const PROTECTED_PREFIXES = ['.archweave/cache', '.archweave/snapshots'];

export interface GraphViewerFile {
  readonly path: string;
  readonly packagePath: string;
  readonly module?: string;
  readonly layer?: string;
  readonly feature?: string;
  readonly domain?: string;
  readonly isPublicApi: boolean;
  readonly isInternal?: boolean;
  readonly symbolCount: number;
}

export interface GraphViewerEdge {
  readonly from: string;
  readonly to: string | null;
  readonly specifier: string;
  readonly kind: string;
  readonly resolution: 'resolved' | 'external' | 'unresolved';
  readonly line: number;
  readonly column: number;
  readonly workspaceEvidence?: string;
}

export interface GraphViewerPackage {
  readonly path: string;
  readonly name?: string;
  readonly adapters: readonly string[];
  readonly dependencies: readonly {
    readonly targetPath: string;
    readonly specifier: string;
    readonly evidence: string;
  }[];
}

export interface GraphViewerModel {
  readonly schemaVersion: 1;
  readonly preset: string | null;
  readonly summary: {
    readonly files: number;
    readonly edges: number;
    readonly packages: number;
    readonly symbols: number;
    readonly cycles: number;
    readonly runtimeCycles: number;
    readonly graphNodes: number;
    readonly graphEdges: number;
    readonly errors: number;
    readonly warnings: number;
    readonly info: number;
    readonly totalViolations: number;
    readonly incomplete: boolean;
    readonly symbolsTruncated: boolean;
  };
  readonly packages: readonly GraphViewerPackage[];
  readonly files: readonly GraphViewerFile[];
  readonly edges: readonly GraphViewerEdge[];
  readonly cycles: readonly (readonly string[])[];
  readonly runtimeCycles: readonly (readonly string[])[];
  readonly violations: readonly {
    readonly ruleId: string;
    readonly severity: 'info' | 'warn' | 'error';
    readonly file: string;
    readonly line: number;
    readonly column: number;
    readonly target?: string;
    readonly message: string;
  }[];
  readonly diagnostics: readonly {
    readonly file: string;
    readonly line: number;
    readonly column: number;
    readonly message: string;
    readonly category?: 'incomplete';
  }[];
  readonly symbolsByFile: Readonly<
    Record<
      string,
      readonly {
        readonly name: string;
        readonly kind: string;
        readonly line: number;
        readonly column: number;
      }[]
    >
  >;
}

function serializeJsonForHtmlScript(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
}

/** Build a deterministic, source-free model for the offline HTML graph viewer. */
export function buildGraphViewerModel(
  report: WorkspaceCheckReport,
  options: { ruleRegistry?: RuleRegistry } = {},
): GraphViewerModel {
  const effectiveConfig = report.check.preset
    ? {
        ...(report.config ?? { schemaVersion: 1 as const }),
        architecture: {
          ...(report.config?.architecture ?? {}),
          preset: report.check.preset as ArchitecturePreset,
        },
      }
    : report.config;
  const policy = prepareEffectivePolicy({
    analysis: report.analysis,
    workspace: report.workspace,
    config: effectiveConfig,
    registry: options.ruleRegistry,
  });

  const symbolCounts = new Map<string, number>();
  for (const symbol of report.analysis.symbols) {
    symbolCounts.set(symbol.file, (symbolCounts.get(symbol.file) ?? 0) + 1);
  }

  const sortedSymbols = [...report.analysis.symbols].sort(
    (a, b) =>
      a.file.localeCompare(b.file, 'en') ||
      a.line - b.line ||
      a.column - b.column ||
      a.name.localeCompare(b.name, 'en'),
  );
  const symbolsTruncated = sortedSymbols.length > MAX_HTML_SYMBOLS;
  const symbolsByFile: Record<
    string,
    Array<{ name: string; kind: string; line: number; column: number }>
  > = {};
  for (const symbol of sortedSymbols.slice(0, MAX_HTML_SYMBOLS)) {
    let list = symbolsByFile[symbol.file];
    if (!list) {
      list = [];
      symbolsByFile[symbol.file] = list;
    }
    list.push({
      name: symbol.name,
      kind: symbol.kind,
      line: symbol.line,
      column: symbol.column,
    });
  }

  const files: GraphViewerFile[] = [...report.analysis.files]
    .sort((a, b) => a.localeCompare(b, 'en'))
    .map((file) => {
      const cls = policy.classification.classifications.get(file);
      return {
        path: file,
        packagePath: cls?.packagePath ?? '.',
        ...(cls?.module ? { module: cls.module } : {}),
        ...(cls?.layer ? { layer: cls.layer } : {}),
        ...(cls?.feature ? { feature: cls.feature } : {}),
        ...(cls?.domain ? { domain: cls.domain } : {}),
        isPublicApi: cls?.isPublicApi ?? false,
        ...(cls ? { isInternal: cls.isInternal } : {}),
        symbolCount: symbolCounts.get(file) ?? 0,
      };
    });

  const edges: GraphViewerEdge[] = [...report.analysis.edges]
    .sort(
      (a, b) =>
        a.from.localeCompare(b.from, 'en') ||
        (a.to ?? a.specifier).localeCompare(b.to ?? b.specifier, 'en') ||
        a.line - b.line ||
        a.column - b.column ||
        a.kind.localeCompare(b.kind, 'en'),
    )
    .map((edge) => ({
      from: edge.from,
      to: edge.to,
      specifier: edge.specifier,
      kind: edge.kind,
      resolution: edge.resolution,
      line: edge.line,
      column: edge.column,
      ...(edge.workspaceEvidence
        ? { workspaceEvidence: edge.workspaceEvidence }
        : {}),
    }));

  const packages: GraphViewerPackage[] = [...report.analysis.workspace.packages]
    .sort((a, b) => a.path.localeCompare(b.path, 'en'))
    .map((pkg) => ({
      path: pkg.path,
      ...(pkg.name ? { name: pkg.name } : {}),
      adapters: pkg.adapters.map((adapter) => adapter.adapter).sort(),
      dependencies: [...pkg.dependencies]
        .sort(
          (a, b) =>
            a.targetPath.localeCompare(b.targetPath, 'en') ||
            a.specifier.localeCompare(b.specifier, 'en'),
        )
        .map((dep) => ({
          targetPath: dep.targetPath,
          specifier: dep.specifier,
          evidence: dep.evidence,
        })),
    }));

  const violations = [...report.check.violations]
    .sort(
      (a, b) =>
        a.file.localeCompare(b.file, 'en') ||
        a.line - b.line ||
        a.column - b.column ||
        a.ruleId.localeCompare(b.ruleId, 'en'),
    )
    .map((v) => ({
      ruleId: v.ruleId,
      severity: v.severity,
      file: v.file,
      line: v.line,
      column: v.column,
      ...(v.target ? { target: v.target } : {}),
      message: v.message,
    }));

  const diagnostics = [...report.analysis.diagnostics]
    .sort(
      (a, b) =>
        a.file.localeCompare(b.file, 'en') ||
        a.line - b.line ||
        a.column - b.column ||
        a.message.localeCompare(b.message, 'en'),
    )
    .map((d) => ({
      file: d.file,
      line: d.line,
      column: d.column,
      message: d.message,
      ...(d.category ? { category: d.category } : {}),
    }));

  const incomplete = diagnostics.some((d) => d.category === 'incomplete');

  return {
    schemaVersion: 1,
    preset: report.check.preset ?? null,
    summary: {
      files: report.analysis.files.length,
      edges: report.analysis.edges.length,
      packages: report.analysis.workspace.packages.length,
      symbols: report.analysis.symbols.length,
      cycles: report.analysis.cycles.length,
      runtimeCycles: report.analysis.runtimeCycles.length,
      graphNodes: report.graph.nodes.length,
      graphEdges: report.graph.edges.length,
      errors: report.check.summary.errors,
      warnings: report.check.summary.warnings,
      info: report.check.summary.info,
      totalViolations: report.check.summary.total,
      incomplete,
      symbolsTruncated,
    },
    packages,
    files,
    edges,
    cycles: report.analysis.cycles,
    runtimeCycles: report.analysis.runtimeCycles,
    violations,
    diagnostics,
    symbolsByFile,
  };
}

/** Render a deterministic, self-contained, offline interactive HTML graph viewer. */
export function renderGraphHtml(
  report: WorkspaceCheckReport,
  options: { ruleRegistry?: RuleRegistry } = {},
): string {
  const model = buildGraphViewerModel(report, options);
  const embeddedJson = serializeJsonForHtmlScript(model);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:;" />
<title>ArchWeave Dependency Graph</title>
<style>
  :root {
    color-scheme: dark;
    --bg: #0b101b;
    --panel: #111827;
    --panel-2: #172033;
    --border: #25324a;
    --text: #e5ecf6;
    --muted: #93a4bf;
    --accent: #38bdf8;
    --ok: #34d399;
    --warn: #fbbf24;
    --err: #f87171;
    --cycle: #c084fc;
    --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    --sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    height: 100%;
    background: var(--bg);
    color: var(--text);
    font-family: var(--sans);
    overflow: hidden;
  }
  .app {
    display: grid;
    grid-template-rows: auto auto 1fr;
    height: 100vh;
  }
  .topbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 16px;
    background: var(--panel);
    border-bottom: 1px solid var(--border);
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
    font-weight: 700;
    font-size: 15px;
    letter-spacing: 0.01em;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    border: 1px solid var(--border);
    background: var(--panel-2);
    color: var(--muted);
  }
  .badge.ok { color: var(--ok); border-color: rgba(52, 211, 153, 0.35); }
  .badge.warn { color: var(--warn); border-color: rgba(251, 191, 36, 0.35); }
  .badge.err { color: var(--err); border-color: rgba(248, 113, 113, 0.45); }
  .badge.cycle { color: var(--cycle); border-color: rgba(192, 132, 252, 0.4); }
  .stats {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 8px 16px;
    background: var(--panel-2);
    border-bottom: 1px solid var(--border);
  }
  .toolbar input, .toolbar select, .toolbar button {
    background: var(--panel);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 5px 10px;
    font-size: 12px;
    font-family: var(--sans);
  }
  .toolbar input { min-width: 210px; }
  .toolbar button { cursor: pointer; font-weight: 500; }
  .toolbar button:hover { border-color: var(--accent); }
  .toolbar button.active {
    background: rgba(56, 189, 248, 0.16);
    border-color: var(--accent);
    color: #bae6fd;
  }
  .sep {
    width: 1px;
    height: 20px;
    background: var(--border);
    margin: 0 2px;
  }
  .workspace {
    display: grid;
    grid-template-columns: 1fr 360px;
    min-height: 0;
  }
  @media (max-width: 960px) {
    .workspace { grid-template-columns: 1fr; grid-template-rows: 1fr 280px; }
  }
  .canvas-wrap {
    position: relative;
    overflow: hidden;
    background:
      radial-gradient(circle at 1px 1px, rgba(147, 164, 191, 0.12) 1px, transparent 0) 0 0 / 24px 24px,
      var(--bg);
  }
  svg#graph-svg {
    width: 100%;
    height: 100%;
    display: block;
    cursor: grab;
    user-select: none;
  }
  svg#graph-svg.panning { cursor: grabbing; }
  .legend {
    position: absolute;
    left: 12px;
    bottom: 12px;
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    padding: 7px 11px;
    border-radius: 8px;
    background: rgba(17, 24, 39, 0.92);
    border: 1px solid var(--border);
    font-size: 11px;
    color: var(--muted);
    pointer-events: none;
  }
  .legend-item { display: inline-flex; align-items: center; gap: 5px; }
  .dot { width: 9px; height: 9px; border-radius: 50%; display: inline-block; }
  .sidebar {
    background: var(--panel);
    border-left: 1px solid var(--border);
    overflow-y: auto;
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .card {
    background: var(--panel-2);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 10px 12px;
  }
  .card h3 {
    margin: 0 0 8px 0;
    font-size: 12px;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--muted);
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .mono { font-family: var(--mono); font-size: 11.5px; word-break: break-word; }
  .list { display: flex; flex-direction: column; gap: 5px; max-height: 220px; overflow-y: auto; }
  .list-item {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 6px 8px;
    border-radius: 6px;
    background: var(--panel);
    border: 1px solid transparent;
    cursor: pointer;
    text-align: left;
    color: var(--text);
  }
  .list-item:hover { border-color: var(--accent); }
  .muted { color: var(--muted); font-size: 11.5px; }
  .banner {
    padding: 8px 16px;
    background: rgba(251, 191, 36, 0.12);
    border-bottom: 1px solid rgba(251, 191, 36, 0.4);
    color: #fde68a;
    font-size: 12px;
  }
  .empty-state {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--muted);
    font-size: 14px;
    pointer-events: none;
  }
</style>
</head>
<body>
<div class="app">
  <header class="topbar">
    <div class="brand">
      <span>ArchWeave · Dependency Graph</span>
      <span id="preset-badge" class="badge"></span>
    </div>
    <div id="stats" class="stats"></div>
  </header>
  <div>
    <div id="incomplete-banner" class="banner" style="display:none"></div>
    <div class="toolbar">
      <button id="mode-files" class="active" type="button">Files</button>
      <button id="mode-packages" type="button">Packages</button>
      <div class="sep"></div>
      <button id="layout-flow" class="active" type="button">Clustered Flow</button>
      <button id="layout-force" type="button">Force Settled</button>
      <div class="sep"></div>
      <input id="search-input" type="search" placeholder="Filter files, modules, packages..." />
      <select id="group-filter"><option value="">All groups</option></select>
      <button id="toggle-types" class="active" type="button">Type Imports</button>
      <button id="toggle-external" type="button">External</button>
      <button id="toggle-cycles" type="button">Cycles Only</button>
      <button id="toggle-violations" type="button">Violations Only</button>
      <button id="toggle-isolate" type="button">Isolate 1-Hop</button>
      <div class="sep"></div>
      <button id="zoom-in" type="button">+</button>
      <button id="zoom-out" type="button">-</button>
      <button id="zoom-fit" type="button">Fit</button>
      <button id="clear-selection" type="button">Reset</button>
    </div>
  </div>
  <main class="workspace">
    <div class="canvas-wrap" id="canvas-wrap">
      <svg id="graph-svg" xmlns="http://www.w3.org/2000/svg"></svg>
      <div id="empty-state" class="empty-state" style="display:none"></div>
      <div class="legend">
        <span class="legend-item"><span class="dot" style="background:#38bdf8"></span>Outgoing dep</span>
        <span class="legend-item"><span class="dot" style="background:#34d399"></span>Incoming dependent</span>
        <span class="legend-item"><span class="dot" style="background:#c084fc"></span>Cycle</span>
        <span class="legend-item"><span class="dot" style="background:#f87171"></span>Violation / Unresolved</span>
      </div>
    </div>
    <aside class="sidebar" id="sidebar"></aside>
  </main>
</div>
<script id="archweave-graph-data" type="application/json">${embeddedJson}</script>
<script>
(() => {
  const dataEl = document.getElementById('archweave-graph-data');
  const DATA = JSON.parse(dataEl.textContent || '{}');
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const PALETTE = ['#38bdf8', '#34d399', '#a78bfa', '#fbbf24', '#fb7185', '#2dd4bf', '#60a5fa', '#f472b6'];

  function el(tag, attrs, text) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v !== undefined && v !== null) node.setAttribute(k, String(v));
      }
    }
    if (text !== undefined) node.textContent = String(text);
    return node;
  }

  function svgEl(tag, attrs, text) {
    const node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v !== undefined && v !== null) node.setAttribute(k, String(v));
      }
    }
    if (text !== undefined) node.textContent = String(text);
    return node;
  }

  const presetBadge = document.getElementById('preset-badge');
  presetBadge.textContent = DATA.preset ? 'preset: ' + DATA.preset : 'preset: none';

  const statsEl = document.getElementById('stats');
  const statDefs = [
    ['Files: ' + DATA.summary.files, ''],
    ['Edges: ' + DATA.summary.edges, ''],
    ['Packages: ' + DATA.summary.packages, ''],
    ['Cycles: ' + DATA.summary.cycles + ' (' + DATA.summary.runtimeCycles + ' runtime)', DATA.summary.cycles > 0 ? 'cycle' : 'ok'],
    ['Violations: ' + DATA.summary.totalViolations, DATA.summary.errors > 0 ? 'err' : DATA.summary.warnings > 0 ? 'warn' : 'ok'],
  ];
  for (const [label, cls] of statDefs) {
    statsEl.appendChild(el('span', { class: 'badge ' + cls }, label));
  }

  if (DATA.summary.incomplete) {
    const banner = document.getElementById('incomplete-banner');
    banner.style.display = 'block';
    banner.textContent = 'Analysis is incomplete; graph may omit unresolved files or dependencies.';
  }

  const cycleFiles = new Set();
  for (const cycle of DATA.cycles) for (const f of cycle) cycleFiles.add(f);
  const runtimeCyclePairs = new Set();
  for (const cycle of DATA.runtimeCycles) {
    for (let i = 0; i < cycle.length; i++) {
      runtimeCyclePairs.add(cycle[i] + '->' + cycle[(i + 1) % cycle.length]);
    }
  }
  const cyclePairs = new Set();
  for (const cycle of DATA.cycles) {
    for (let i = 0; i < cycle.length; i++) {
      cyclePairs.add(cycle[i] + '->' + cycle[(i + 1) % cycle.length]);
    }
  }

  const violationsByFile = new Map();
  for (const v of DATA.violations) {
    const arr = violationsByFile.get(v.file) || [];
    arr.push(v);
    violationsByFile.set(v.file, arr);
  }
  const fileByPath = new Map(DATA.files.map((f) => [f.path, f]));

  const state = {
    viewMode: 'files',
    layoutMode: 'flow',
    search: '',
    groupFilter: '',
    showTypes: true,
    showExternal: false,
    cyclesOnly: false,
    violationsOnly: false,
    isolate: false,
    selectedId: null,
    selectedCycleIndex: null,
    zoom: 1,
    panX: 40,
    panY: 40,
    positions: new Map(),
  };

  function fileGroup(file) {
    if (DATA.packages.length > 1) return file.packagePath || '.';
    if (file.module) return file.module;
    if (file.layer) return file.layer;
    if (file.feature) return file.feature;
    if (file.domain) return file.domain;
    const parts = file.path.split('/');
    return parts.length > 1 ? parts.slice(0, Math.min(2, parts.length - 1)).join('/') : '.';
  }

  function buildScene() {
    const nodes = [];
    const edges = [];
    const nodeMap = new Map();

    if (state.viewMode === 'packages') {
      const pkgMap = new Map();
      for (const pkg of DATA.packages) {
        const pkgViolations = DATA.violations.filter((v) => {
          const f = fileByPath.get(v.file);
          return f && f.packagePath === pkg.path;
        });
        const node = {
          id: 'pkg:' + pkg.path,
          kind: 'package',
          label: pkg.name || pkg.path,
          sublabel: pkg.path,
          group: pkg.path,
          violations: pkgViolations,
          inCycle: false,
          isPublicApi: true,
          pkg,
        };
        nodes.push(node);
        nodeMap.set(node.id, node);
        pkgMap.set(pkg.path, node);
      }
      const pairEdges = new Map();
      for (const e of DATA.edges) {
        if (!e.to) continue;
        if (!state.showTypes && (e.kind === 'type-import' || e.kind === 'type-re-export')) continue;
        const fromFile = fileByPath.get(e.from);
        const toFile = fileByPath.get(e.to);
        if (!fromFile || !toFile || fromFile.packagePath === toFile.packagePath) continue;
        const key = fromFile.packagePath + '->' + toFile.packagePath;
        const rec = pairEdges.get(key) || { from: 'pkg:' + fromFile.packagePath, to: 'pkg:' + toFile.packagePath, count: 0, typeOnly: true, manifest: false };
        rec.count += 1;
        if (e.kind !== 'type-import' && e.kind !== 'type-re-export') rec.typeOnly = false;
        pairEdges.set(key, rec);
      }
      for (const pkg of DATA.packages) {
        for (const dep of pkg.dependencies) {
          const key = pkg.path + '->' + dep.targetPath;
          const rec = pairEdges.get(key) || { from: 'pkg:' + pkg.path, to: 'pkg:' + dep.targetPath, count: 0, typeOnly: false, manifest: true };
          rec.manifest = true;
          pairEdges.set(key, rec);
        }
      }
      for (const rec of pairEdges.values()) {
        if (nodeMap.has(rec.from) && nodeMap.has(rec.to)) {
          edges.push({
            from: rec.from,
            to: rec.to,
            kind: rec.typeOnly ? 'type-import' : 'import',
            resolution: 'resolved',
            inCycle: false,
            label: (rec.count ? rec.count + ' imports' : 'manifest'),
          });
        }
      }
      return { nodes, edges, nodeMap };
    }

    for (const f of DATA.files) {
      const node = {
        id: f.path,
        kind: 'file',
        label: f.path.split('/').pop() || f.path,
        sublabel: f.path,
        group: fileGroup(f),
        file: f,
        violations: violationsByFile.get(f.path) || [],
        inCycle: cycleFiles.has(f.path),
        isPublicApi: f.isPublicApi,
      };
      nodes.push(node);
      nodeMap.set(node.id, node);
    }

    const externalSeen = new Set();
    const unresolvedSeen = new Set();
    for (const e of DATA.edges) {
      if (!state.showTypes && (e.kind === 'type-import' || e.kind === 'type-re-export')) continue;
      if (e.resolution === 'resolved' && e.to && nodeMap.has(e.from) && nodeMap.has(e.to)) {
        edges.push({
          from: e.from,
          to: e.to,
          kind: e.kind,
          resolution: e.resolution,
          inCycle: cyclePairs.has(e.from + '->' + e.to),
          isRuntimeCycle: runtimeCyclePairs.has(e.from + '->' + e.to),
          line: e.line,
        });
      } else if (e.resolution === 'external' && state.showExternal && nodeMap.has(e.from)) {
        const extId = 'ext:' + e.specifier;
        if (!externalSeen.has(extId)) {
          externalSeen.add(extId);
          const extNode = {
            id: extId,
            kind: 'external',
            label: e.specifier,
            sublabel: 'external: ' + e.specifier,
            group: '(external)',
            violations: [],
            inCycle: false,
            isPublicApi: false,
          };
          nodes.push(extNode);
          nodeMap.set(extId, extNode);
        }
        edges.push({ from: e.from, to: extId, kind: e.kind, resolution: 'external', inCycle: false, line: e.line });
      } else if (e.resolution === 'unresolved' && nodeMap.has(e.from)) {
        const unresId = 'unresolved:' + e.specifier;
        if (!unresolvedSeen.has(unresId)) {
          unresolvedSeen.add(unresId);
          const unresNode = {
            id: unresId,
            kind: 'unresolved',
            label: e.specifier,
            sublabel: 'unresolved: ' + e.specifier,
            group: '(unresolved)',
            violations: [],
            inCycle: false,
            isPublicApi: false,
          };
          nodes.push(unresNode);
          nodeMap.set(unresId, unresNode);
        }
        edges.push({ from: e.from, to: unresId, kind: e.kind, resolution: 'unresolved', inCycle: false, line: e.line });
      }
    }
    return { nodes, edges, nodeMap };
  }

  function applyFilters(scene) {
    const query = state.search.trim().toLowerCase();
    const directOut = new Set();
    const directIn = new Set();
    if (state.selectedId && scene.nodeMap.has(state.selectedId)) {
      for (const e of scene.edges) {
        if (e.from === state.selectedId) directOut.add(e.to);
        if (e.to === state.selectedId) directIn.add(e.from);
      }
    }

    const visibleIds = new Set();
    for (const n of scene.nodes) {
      if (state.groupFilter && n.group !== state.groupFilter) continue;
      if (state.cyclesOnly && !n.inCycle) continue;
      if (state.violationsOnly && n.violations.length === 0 && n.kind !== 'unresolved') continue;
      if (query) {
        const hay = (n.label + ' ' + n.sublabel + ' ' + n.group).toLowerCase();
        if (!hay.includes(query)) continue;
      }
      if (state.isolate && state.selectedId && scene.nodeMap.has(state.selectedId)) {
        if (n.id !== state.selectedId && !directOut.has(n.id) && !directIn.has(n.id)) continue;
      }
      visibleIds.add(n.id);
    }

    const nodes = scene.nodes.filter((n) => visibleIds.has(n.id));
    const edges = scene.edges.filter((e) => visibleIds.has(e.from) && visibleIds.has(e.to));
    return { nodes, edges, directOut, directIn };
  }

  function computeRanks(nodes, edges) {
    const outAdj = new Map(nodes.map((n) => [n.id, []]));
    for (const e of edges) {
      if (outAdj.has(e.from) && e.from !== e.to) outAdj.get(e.from).push(e.to);
    }
    const rank = new Map(nodes.map((n) => [n.id, 0]));
    for (let pass = 0; pass < Math.min(nodes.length, 16); pass++) {
      let changed = false;
      for (const n of nodes) {
        for (const dep of outAdj.get(n.id) || []) {
          const next = (rank.get(dep) || 0) + 1;
          if (next > (rank.get(n.id) || 0) && next <= 12) {
            rank.set(n.id, next);
            changed = true;
          }
        }
      }
      if (!changed) break;
    }
    return rank;
  }

  function layoutNodes(nodes, edges) {
    const groups = new Map();
    for (const n of nodes) {
      const list = groups.get(n.group) || [];
      list.push(n);
      groups.set(n.group, list);
    }
    const ranks = computeRanks(nodes, edges);
    const sortedGroupNames = [...groups.keys()].sort((a, b) => a.localeCompare(b, 'en'));
    const cols = Math.max(1, Math.ceil(Math.sqrt(sortedGroupNames.length)));
    const boxPad = 36;
    const nodeGapX = 190;
    const nodeGapY = 64;

    const placedBoxes = [];
    let curX = 0;
    let curY = 0;
    let rowMaxH = 0;

    const pos = new Map();
    for (let gi = 0; gi < sortedGroupNames.length; gi++) {
      const gName = sortedGroupNames[gi];
      const members = groups.get(gName).sort((a, b) =>
        (ranks.get(b.id) || 0) - (ranks.get(a.id) || 0) || a.id.localeCompare(b.id, 'en')
      );
      const innerCols = Math.max(1, Math.min(3, Math.ceil(Math.sqrt(members.length))));
      const innerRows = Math.ceil(members.length / innerCols);
      const width = innerCols * nodeGapX + boxPad * 2;
      const height = innerRows * nodeGapY + boxPad * 2 + 18;

      if (gi > 0 && gi % cols === 0) {
        curX = 0;
        curY += rowMaxH + 40;
        rowMaxH = 0;
      }

      placedBoxes.push({ name: gName, x: curX, y: curY, width, height, index: gi });
      for (let mi = 0; mi < members.length; mi++) {
        const col = mi % innerCols;
        const row = Math.floor(mi / innerCols);
        pos.set(members[mi].id, {
          x: curX + boxPad + col * nodeGapX + nodeGapX * 0.45,
          y: curY + boxPad + 20 + row * nodeGapY + 20,
        });
      }
      curX += width + 44;
      if (height > rowMaxH) rowMaxH = height;
    }

    if (state.layoutMode === 'force' && nodes.length > 1 && nodes.length <= 450) {
      const ids = nodes.map((n) => n.id);
      const vel = new Map(ids.map((id) => [id, { vx: 0, vy: 0 }]));
      for (let iter = 0; iter < 110; iter++) {
        for (let i = 0; i < ids.length; i++) {
          const a = pos.get(ids[i]);
          const va = vel.get(ids[i]);
          for (let j = i + 1; j < ids.length; j++) {
            const b = pos.get(ids[j]);
            const vb = vel.get(ids[j]);
            const dx = b.x - a.x || 0.5;
            const dy = b.y - a.y || 0.5;
            const distSq = Math.max(400, dx * dx + dy * dy);
            const rep = 22000 / distSq;
            const dist = Math.sqrt(distSq);
            const fx = (dx / dist) * rep;
            const fy = (dy / dist) * rep;
            va.vx -= fx; va.vy -= fy;
            vb.vx += fx; vb.vy += fy;
          }
        }
        for (const e of edges) {
          const a = pos.get(e.from);
          const b = pos.get(e.to);
          if (!a || !b || e.from === e.to) continue;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
          const spring = (dist - 180) * 0.04;
          const fx = (dx / dist) * spring;
          const fy = (dy / dist) * spring;
          vel.get(e.from).vx += fx; vel.get(e.from).vy += fy;
          vel.get(e.to).vx -= fx; vel.get(e.to).vy -= fy;
        }
        for (const id of ids) {
          const p = pos.get(id);
          const v = vel.get(id);
          p.x += Math.max(-18, Math.min(18, v.vx));
          p.y += Math.max(-18, Math.min(18, v.vy));
          v.vx *= 0.55;
          v.vy *= 0.55;
        }
      }
    }

    return { pos, boxes: state.layoutMode === 'flow' ? placedBoxes : [] };
  }

  const svg = document.getElementById('graph-svg');
  const wrap = document.getElementById('canvas-wrap');
  const sidebar = document.getElementById('sidebar');
  const emptyState = document.getElementById('empty-state');
  const groupFilter = document.getElementById('group-filter');

  let currentScene = buildScene();
  let currentFiltered = applyFilters(currentScene);
  let currentLayout = layoutNodes(currentFiltered.nodes, currentFiltered.edges);
  state.positions = currentLayout.pos;

  function populateGroupFilter() {
    const groups = [...new Set(currentScene.nodes.map((n) => n.group))].sort((a, b) => a.localeCompare(b, 'en'));
    const previous = state.groupFilter;
    groupFilter.replaceChildren(el('option', { value: '' }, 'All groups (' + groups.length + ')'));
    for (const g of groups) {
      groupFilter.appendChild(el('option', { value: g }, g));
    }
    state.groupFilter = groups.includes(previous) ? previous : '';
    groupFilter.value = state.groupFilter;
  }

  function groupColor(groupName, allGroups) {
    const idx = Math.max(0, allGroups.indexOf(groupName));
    return PALETTE[idx % PALETTE.length];
  }

  function fitView() {
    const pts = [...state.positions.values()];
    if (!pts.length) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of pts) {
      if (p.x - 95 < minX) minX = p.x - 95;
      if (p.y - 30 < minY) minY = p.y - 30;
      if (p.x + 95 > maxX) maxX = p.x + 95;
      if (p.y + 30 > maxY) maxY = p.y + 30;
    }
    const rect = wrap.getBoundingClientRect();
    const vw = Math.max(200, rect.width - 40);
    const vh = Math.max(200, rect.height - 40);
    const gw = Math.max(100, maxX - minX);
    const gh = Math.max(100, maxY - minY);
    state.zoom = Math.max(0.15, Math.min(1.6, Math.min(vw / gw, vh / gh)));
    state.panX = (rect.width - gw * state.zoom) / 2 - minX * state.zoom;
    state.panY = (rect.height - gh * state.zoom) / 2 - minY * state.zoom;
    applyTransform();
  }

  let viewportG = null;
  function applyTransform() {
    if (viewportG) {
      viewportG.setAttribute('transform', 'translate(' + state.panX + ',' + state.panY + ') scale(' + state.zoom + ')');
    }
  }

  function renderGraph(reflow) {
    currentScene = buildScene();
    populateGroupFilter();
    currentFiltered = applyFilters(currentScene);
    if (reflow) {
      currentLayout = layoutNodes(currentFiltered.nodes, currentFiltered.edges);
      state.positions = currentLayout.pos;
    }

    svg.replaceChildren();
    if (!currentFiltered.nodes.length) {
      emptyState.style.display = 'flex';
      emptyState.textContent = DATA.files.length === 0
        ? 'No source files discovered in this workspace.'
        : 'No nodes match the current filters.';
      renderSidebar();
      return;
    }
    emptyState.style.display = 'none';

    const defs = svgEl('defs');
    const markers = [
      ['arrow-default', '#52607a'],
      ['arrow-out', '#38bdf8'],
      ['arrow-in', '#34d399'],
      ['arrow-cycle', '#c084fc'],
      ['arrow-err', '#f87171'],
    ];
    for (const [id, color] of markers) {
      const m = svgEl('marker', {
        id, viewBox: '0 0 10 10', refX: '9', refY: '5',
        markerWidth: '6', markerHeight: '6', orient: 'auto-start-reverse',
      });
      m.appendChild(svgEl('path', { d: 'M 0 1.5 L 10 5 L 0 8.5 z', fill: color }));
      defs.appendChild(m);
    }
    svg.appendChild(defs);

    viewportG = svgEl('g');
    applyTransform();
    svg.appendChild(viewportG);

    const allGroups = [...new Set(currentFiltered.nodes.map((n) => n.group))].sort((a, b) => a.localeCompare(b, 'en'));
    if (currentLayout.boxes.length) {
      const boxLayer = svgEl('g');
      for (const b of currentLayout.boxes) {
        const col = groupColor(b.name, allGroups);
        boxLayer.appendChild(svgEl('rect', {
          x: b.x, y: b.y, width: b.width, height: b.height, rx: 12,
          fill: 'rgba(17, 24, 39, 0.55)', stroke: col, 'stroke-opacity': '0.35', 'stroke-width': '1',
        }));
        boxLayer.appendChild(svgEl('text', {
          x: b.x + 12, y: b.y + 18, fill: col, 'font-size': '11', 'font-weight': '600',
          'font-family': 'ui-monospace, Consolas, monospace',
        }, b.name));
      }
      viewportG.appendChild(boxLayer);
    }

    const selected = state.selectedId && currentScene.nodeMap.has(state.selectedId) ? state.selectedId : null;
    const activeCycle = state.selectedCycleIndex !== null ? new Set(DATA.cycles[state.selectedCycleIndex] || []) : null;

    const edgeLayer = svgEl('g');
    for (const e of currentFiltered.edges) {
      const a = state.positions.get(e.from);
      const b = state.positions.get(e.to);
      if (!a || !b) continue;
      const isOut = selected && e.from === selected;
      const isIn = selected && e.to === selected;
      const isCycleActive = activeCycle && activeCycle.has(e.from) && activeCycle.has(e.to);
      let stroke = '#52607a';
      let marker = 'url(#arrow-default)';
      let opacity = selected || activeCycle ? '0.14' : '0.58';
      let width = '1.25';

      if (e.resolution === 'unresolved') {
        stroke = '#f87171';
        marker = 'url(#arrow-err)';
      } else if (e.inCycle) {
        stroke = '#c084fc';
        marker = 'url(#arrow-cycle)';
      }
      if (isOut) {
        stroke = '#38bdf8'; marker = 'url(#arrow-out)'; opacity = '0.95'; width = '2';
      } else if (isIn) {
        stroke = '#34d399'; marker = 'url(#arrow-in)'; opacity = '0.95'; width = '2';
      } else if (isCycleActive) {
        stroke = '#c084fc'; marker = 'url(#arrow-cycle)'; opacity = '0.95'; width = '2.2';
      }

      const isType = e.kind === 'type-import' || e.kind === 'type-re-export';
      let pathData;
      if (e.from === e.to) {
        pathData = 'M ' + (a.x + 40) + ' ' + (a.y - 16) + ' C ' + (a.x + 90) + ' ' + (a.y - 55) + ', ' + (a.x + 90) + ' ' + (a.y + 30) + ', ' + (a.x + 45) + ' ' + (a.y + 12);
      } else {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
        const endOffset = Math.min(72, dist * 0.35);
        const ex = b.x - (dx / dist) * endOffset;
        const ey = b.y - (dy / dist) * (Math.abs(dy) > Math.abs(dx) ? 20 : endOffset * 0.35);
        const mx = (a.x + ex) / 2 - dy * 0.08;
        const my = (a.y + ey) / 2 + dx * 0.08;
        pathData = 'M ' + a.x + ' ' + a.y + ' Q ' + mx + ' ' + my + ' ' + ex + ' ' + ey;
      }

      const p = svgEl('path', {
        d: pathData,
        fill: 'none',
        stroke,
        'stroke-width': width,
        'stroke-opacity': opacity,
        ...(isType ? { 'stroke-dasharray': '5 4' } : {}),
        'marker-end': marker,
      });
      edgeLayer.appendChild(p);
    }
    viewportG.appendChild(edgeLayer);

    const nodeLayer = svgEl('g');
    for (const n of currentFiltered.nodes) {
      const p = state.positions.get(n.id);
      if (!p) continue;
      const isSelected = selected === n.id;
      const isNeighbor = selected && (currentFiltered.directOut.has(n.id) || currentFiltered.directIn.has(n.id));
      const inActiveCycle = activeCycle && activeCycle.has(n.id);
      const dimmed = (selected && !isSelected && !isNeighbor) || (activeCycle && !inActiveCycle);
      const col = n.kind === 'unresolved' ? '#f87171' : n.kind === 'external' ? '#93a4bf' : groupColor(n.group, allGroups);
      const hasErr = n.violations.some((v) => v.severity === 'error');
      const hasWarn = n.violations.some((v) => v.severity === 'warn');
      const stroke = isSelected ? '#38bdf8' : hasErr ? '#f87171' : hasWarn ? '#fbbf24' : n.inCycle ? '#c084fc' : col;
      const w = 160;
      const h = 36;

      const g = svgEl('g', {
        transform: 'translate(' + (p.x - w / 2) + ',' + (p.y - h / 2) + ')',
        opacity: dimmed ? '0.2' : '1',
        style: 'cursor: pointer',
      });
      g.appendChild(svgEl('rect', {
        width: w, height: h, rx: 8,
        fill: isSelected ? '#1e293b' : '#111827',
        stroke,
        'stroke-width': isSelected ? '2.5' : (hasErr || n.inCycle ? '2' : '1.2'),
        ...(n.inCycle ? { 'stroke-dasharray': '4 2' } : {}),
      }));
      g.appendChild(svgEl('circle', { cx: 12, cy: h / 2, r: 4, fill: col }));
      const shortLabel = n.label.length > 20 ? n.label.slice(0, 18) + '...' : n.label;
      g.appendChild(svgEl('text', {
        x: 22, y: h / 2 + 4, fill: '#e5ecf6', 'font-size': '11.5',
        'font-family': 'ui-monospace, Consolas, monospace',
      }, shortLabel));
      if (n.isPublicApi && n.kind === 'file') {
        g.appendChild(svgEl('text', {
          x: w - 18, y: 12, fill: '#38bdf8', 'font-size': '9', 'font-weight': '700',
        }, 'API'));
      }
      if (n.violations.length > 0) {
        g.appendChild(svgEl('circle', { cx: w - 8, cy: h - 8, r: 5, fill: hasErr ? '#f87171' : '#fbbf24' }));
      }
      const title = svgEl('title', {}, n.sublabel);
      g.appendChild(title);

      g.addEventListener('mousedown', (ev) => {
        ev.stopPropagation();
        startNodeDrag(ev, n.id);
      });
      nodeLayer.appendChild(g);
    }
    viewportG.appendChild(nodeLayer);
    renderSidebar();
  }

  function renderSidebar() {
    sidebar.replaceChildren();
    const node = state.selectedId ? currentScene.nodeMap.get(state.selectedId) : null;

    if (node) {
      const card = el('div', { class: 'card' });
      const header = el('h3', {}, 'Selected ' + node.kind);
      const backBtn = el('button', { type: 'button', style: 'background:none;border:none;color:#38bdf8;cursor:pointer;font-size:11px;' }, 'Overview');
      backBtn.addEventListener('click', () => { state.selectedId = null; state.isolate = false; syncButtons(); renderGraph(false); });
      header.appendChild(backBtn);
      card.appendChild(header);
      card.appendChild(el('div', { class: 'mono', style: 'margin-bottom:6px;' }, node.sublabel));

      const meta = el('div', { class: 'stats', style: 'margin-bottom:4px;' });
      if (node.file) {
        meta.appendChild(el('span', { class: 'badge' }, 'pkg: ' + node.file.packagePath));
        if (node.file.module) meta.appendChild(el('span', { class: 'badge' }, 'module: ' + node.file.module));
        if (node.file.layer) meta.appendChild(el('span', { class: 'badge' }, 'layer: ' + node.file.layer));
        if (node.file.feature) meta.appendChild(el('span', { class: 'badge' }, 'feature: ' + node.file.feature));
        if (node.file.domain) meta.appendChild(el('span', { class: 'badge' }, 'domain: ' + node.file.domain));
        if (node.file.isPublicApi) meta.appendChild(el('span', { class: 'badge ok' }, 'publicApi'));
        if (node.file.isInternal) meta.appendChild(el('span', { class: 'badge warn' }, 'internal'));
      }
      card.appendChild(meta);
      sidebar.appendChild(card);

      const outEdges = currentScene.edges.filter((e) => e.from === node.id);
      const inEdges = currentScene.edges.filter((e) => e.to === node.id);

      const outCard = el('div', { class: 'card' });
      outCard.appendChild(el('h3', {}, 'Dependencies (' + outEdges.length + ')'));
      const outList = el('div', { class: 'list' });
      for (const e of outEdges) {
        const item = el('button', { type: 'button', class: 'list-item' });
        item.appendChild(el('span', { class: 'mono' }, e.to.replace(/^(ext:|unresolved:|pkg:)/, '')));
        item.appendChild(el('span', { class: 'muted' }, e.kind + ' · ' + e.resolution + (e.label ? ' · ' + e.label : '')));
        item.addEventListener('click', () => selectNode(e.to));
        outList.appendChild(item);
      }
      if (!outEdges.length) outList.appendChild(el('div', { class: 'muted' }, 'None'));
      outCard.appendChild(outList);
      sidebar.appendChild(outCard);

      const inCard = el('div', { class: 'card' });
      inCard.appendChild(el('h3', {}, 'Dependents (' + inEdges.length + ')'));
      const inList = el('div', { class: 'list' });
      for (const e of inEdges) {
        const item = el('button', { type: 'button', class: 'list-item' });
        item.appendChild(el('span', { class: 'mono' }, e.from.replace(/^pkg:/, '')));
        item.appendChild(el('span', { class: 'muted' }, e.kind + (e.label ? ' · ' + e.label : '')));
        item.addEventListener('click', () => selectNode(e.from));
        inList.appendChild(item);
      }
      if (!inEdges.length) inList.appendChild(el('div', { class: 'muted' }, 'None'));
      inCard.appendChild(inList);
      sidebar.appendChild(inCard);

      if (node.violations.length) {
        const vCard = el('div', { class: 'card' });
        vCard.appendChild(el('h3', {}, 'Violations (' + node.violations.length + ')'));
        const vList = el('div', { class: 'list' });
        for (const v of node.violations) {
          const item = el('div', { class: 'list-item' });
          item.appendChild(el('span', { class: 'mono' }, '[' + v.severity.toUpperCase() + '] ' + v.ruleId + ' :' + v.line));
          item.appendChild(el('span', { class: 'muted' }, v.message));
          vList.appendChild(item);
        }
        vCard.appendChild(vList);
        sidebar.appendChild(vCard);
      }

      if (node.file) {
        const syms = DATA.symbolsByFile[node.file.path] || [];
        const sCard = el('div', { class: 'card' });
        sCard.appendChild(el('h3', {}, 'Symbols (' + node.file.symbolCount + ')'));
        const sList = el('div', { class: 'list' });
        for (const s of syms.slice(0, 120)) {
          const item = el('div', { class: 'list-item' });
          item.appendChild(el('span', { class: 'mono' }, s.kind + ' ' + s.name));
          item.appendChild(el('span', { class: 'muted' }, 'line ' + s.line + ':' + s.column));
          sList.appendChild(item);
        }
        if (!syms.length) sList.appendChild(el('div', { class: 'muted' }, 'No discovered declarations'));
        sCard.appendChild(sList);
        sidebar.appendChild(sCard);
      }
      return;
    }

    const cycleCard = el('div', { class: 'card' });
    cycleCard.appendChild(el('h3', {}, 'Dependency Cycles (' + DATA.cycles.length + ')'));
    const cList = el('div', { class: 'list' });
    for (let i = 0; i < DATA.cycles.length; i++) {
      const cycle = DATA.cycles[i];
      const item = el('button', { type: 'button', class: 'list-item' });
      item.appendChild(el('span', { class: 'mono' }, cycle.join(' <-> ')));
      item.appendChild(el('span', { class: 'muted' }, cycle.length + ' files (click to highlight)'));
      item.addEventListener('click', () => {
        state.viewMode = 'files';
        state.selectedId = null;
        state.selectedCycleIndex = state.selectedCycleIndex === i ? null : i;
        syncButtons();
        renderGraph(false);
      });
      cList.appendChild(item);
    }
    if (!DATA.cycles.length) cList.appendChild(el('div', { class: 'muted' }, 'No cycles detected.'));
    cycleCard.appendChild(cList);
    sidebar.appendChild(cycleCard);

    const violCard = el('div', { class: 'card' });
    violCard.appendChild(el('h3', {}, 'Violations (' + DATA.violations.length + ')'));
    const vList = el('div', { class: 'list' });
    for (const v of DATA.violations.slice(0, 200)) {
      const item = el('button', { type: 'button', class: 'list-item' });
      item.appendChild(el('span', { class: 'mono' }, '[' + v.severity.toUpperCase() + '] ' + v.ruleId));
      item.appendChild(el('span', { class: 'muted' }, v.file + ':' + v.line + ' — ' + v.message));
      item.addEventListener('click', () => { state.viewMode = 'files'; selectNode(v.file); });
      vList.appendChild(item);
    }
    if (!DATA.violations.length) vList.appendChild(el('div', { class: 'muted' }, 'No rule violations.'));
    violCard.appendChild(vList);
    sidebar.appendChild(violCard);

    const pkgCard = el('div', { class: 'card' });
    pkgCard.appendChild(el('h3', {}, 'Packages (' + DATA.packages.length + ')'));
    const pList = el('div', { class: 'list' });
    for (const p of DATA.packages) {
      const item = el('button', { type: 'button', class: 'list-item' });
      item.appendChild(el('span', { class: 'mono' }, (p.name || p.path) + ' (' + p.path + ')'));
      item.appendChild(el('span', { class: 'muted' }, (p.adapters.join(', ') || 'no adapters') + ' · ' + p.dependencies.length + ' pkg deps'));
      item.addEventListener('click', () => {
        if (state.viewMode === 'packages') selectNode('pkg:' + p.path);
        else { state.groupFilter = p.path; groupFilter.value = p.path; renderGraph(true); fitView(); }
      });
      pList.appendChild(item);
    }
    pkgCard.appendChild(pList);
    sidebar.appendChild(pkgCard);

    if (DATA.diagnostics.length) {
      const dCard = el('div', { class: 'card' });
      dCard.appendChild(el('h3', {}, 'Diagnostics (' + DATA.diagnostics.length + ')'));
      const dList = el('div', { class: 'list' });
      for (const d of DATA.diagnostics.slice(0, 120)) {
        const item = el('div', { class: 'list-item' });
        item.appendChild(el('span', { class: 'mono' }, d.file + ':' + d.line));
        item.appendChild(el('span', { class: 'muted' }, d.message));
        dList.appendChild(item);
      }
      dCard.appendChild(dList);
      sidebar.appendChild(dCard);
    }
  }

  function selectNode(id) {
    state.selectedCycleIndex = null;
    if (!currentScene.nodeMap.has(id)) renderGraph(true);
    state.selectedId = id;
    syncButtons();
    renderGraph(false);
  }

  let dragState = null;
  function startNodeDrag(ev, id) {
    const startX = ev.clientX;
    const startY = ev.clientY;
    const orig = state.positions.get(id) || { x: 0, y: 0 };
    let moved = false;
    const onMove = (m) => {
      const dx = (m.clientX - startX) / state.zoom;
      const dy = (m.clientY - startY) / state.zoom;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
      if (moved) {
        state.positions.set(id, { x: orig.x + dx, y: orig.y + dy });
        renderGraph(false);
      }
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (!moved) {
        state.selectedCycleIndex = null;
        state.selectedId = state.selectedId === id ? null : id;
        syncButtons();
        renderGraph(false);
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  svg.addEventListener('mousedown', (ev) => {
    dragState = { x: ev.clientX, y: ev.clientY, panX: state.panX, panY: state.panY };
    svg.classList.add('panning');
  });
  window.addEventListener('mousemove', (ev) => {
    if (!dragState) return;
    state.panX = dragState.panX + (ev.clientX - dragState.x);
    state.panY = dragState.panY + (ev.clientY - dragState.y);
    applyTransform();
  });
  window.addEventListener('mouseup', () => {
    dragState = null;
    svg.classList.remove('panning');
  });
  wrap.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    const rect = wrap.getBoundingClientRect();
    const cx = ev.clientX - rect.left;
    const cy = ev.clientY - rect.top;
    const factor = ev.deltaY < 0 ? 1.12 : 0.89;
    const nextZoom = Math.max(0.15, Math.min(3.5, state.zoom * factor));
    state.panX = cx - ((cx - state.panX) / state.zoom) * nextZoom;
    state.panY = cy - ((cy - state.panY) / state.zoom) * nextZoom;
    state.zoom = nextZoom;
    applyTransform();
  }, { passive: false });

  function syncButtons() {
    document.getElementById('mode-files').classList.toggle('active', state.viewMode === 'files');
    document.getElementById('mode-packages').classList.toggle('active', state.viewMode === 'packages');
    document.getElementById('layout-flow').classList.toggle('active', state.layoutMode === 'flow');
    document.getElementById('layout-force').classList.toggle('active', state.layoutMode === 'force');
    document.getElementById('toggle-types').classList.toggle('active', state.showTypes);
    document.getElementById('toggle-external').classList.toggle('active', state.showExternal);
    document.getElementById('toggle-cycles').classList.toggle('active', state.cyclesOnly);
    document.getElementById('toggle-violations').classList.toggle('active', state.violationsOnly);
    document.getElementById('toggle-isolate').classList.toggle('active', state.isolate);
  }

  document.getElementById('mode-files').addEventListener('click', () => {
    state.viewMode = 'files'; state.selectedId = null; state.groupFilter = ''; syncButtons(); renderGraph(true); fitView();
  });
  document.getElementById('mode-packages').addEventListener('click', () => {
    state.viewMode = 'packages'; state.selectedId = null; state.groupFilter = ''; syncButtons(); renderGraph(true); fitView();
  });
  document.getElementById('layout-flow').addEventListener('click', () => {
    state.layoutMode = 'flow'; syncButtons(); renderGraph(true); fitView();
  });
  document.getElementById('layout-force').addEventListener('click', () => {
    state.layoutMode = 'force'; syncButtons(); renderGraph(true); fitView();
  });
  document.getElementById('search-input').addEventListener('input', (e) => {
    state.search = e.target.value; renderGraph(true); fitView();
  });
  groupFilter.addEventListener('change', (e) => {
    state.groupFilter = e.target.value; renderGraph(true); fitView();
  });
  document.getElementById('toggle-types').addEventListener('click', () => {
    state.showTypes = !state.showTypes; syncButtons(); renderGraph(true);
  });
  document.getElementById('toggle-external').addEventListener('click', () => {
    state.showExternal = !state.showExternal; syncButtons(); renderGraph(true); fitView();
  });
  document.getElementById('toggle-cycles').addEventListener('click', () => {
    state.cyclesOnly = !state.cyclesOnly; syncButtons(); renderGraph(true); fitView();
  });
  document.getElementById('toggle-violations').addEventListener('click', () => {
    state.violationsOnly = !state.violationsOnly; syncButtons(); renderGraph(true); fitView();
  });
  document.getElementById('toggle-isolate').addEventListener('click', () => {
    state.isolate = !state.isolate; syncButtons(); renderGraph(true); fitView();
  });
  document.getElementById('zoom-in').addEventListener('click', () => {
    state.zoom = Math.min(3.5, state.zoom * 1.2); applyTransform();
  });
  document.getElementById('zoom-out').addEventListener('click', () => {
    state.zoom = Math.max(0.15, state.zoom / 1.2); applyTransform();
  });
  document.getElementById('zoom-fit').addEventListener('click', () => fitView());
  document.getElementById('clear-selection').addEventListener('click', () => {
    state.selectedId = null;
    state.selectedCycleIndex = null;
    state.search = '';
    state.groupFilter = '';
    state.cyclesOnly = false;
    state.violationsOnly = false;
    state.isolate = false;
    document.getElementById('search-input').value = '';
    syncButtons();
    renderGraph(true);
    fitView();
  });

  syncButtons();
  renderGraph(true);
  fitView();
})();
</script>
</body>
</html>
`;
}

/** Write a serialized graph JSON payload safely inside the workspace root. */
export async function writeGraphJson(
  directory: string,
  payload: unknown,
  targetPath: string,
): Promise<string> {
  return writeContainedTextFile(
    directory,
    targetPath,
    `${JSON.stringify(payload, null, 2)}\n`,
    {
      label: 'graph JSON',
      forbiddenPrefixes: PROTECTED_PREFIXES,
    },
  );
}

/** Write a self-contained offline HTML graph report safely inside the workspace root. */
export async function writeGraphHtml(
  directory: string,
  report: WorkspaceCheckReport,
  targetPath: string = DEFAULT_GRAPH_HTML_FILE,
  options: { ruleRegistry?: RuleRegistry } = {},
): Promise<string> {
  const html = renderGraphHtml(report, options);
  return writeContainedTextFile(directory, targetPath, html, {
    label: 'graph HTML',
    forbiddenPrefixes: PROTECTED_PREFIXES,
  });
}
