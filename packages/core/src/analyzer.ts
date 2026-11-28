import {
  readdirSync,
  readFileSync,
  existsSync,
  realpathSync,
  lstatSync,
} from 'node:fs';
import path from 'node:path';
import ignore, { type Ignore } from 'ignore';
import ts from 'typescript';

export interface AnalysisEdge {
  from: string;
  to: string | null;
  specifier: string;
  kind:
    | 'import'
    | 'type-import'
    | 're-export'
    | 'type-re-export'
    | 'dynamic-import'
    | 'require';
  resolution: 'resolved' | 'external' | 'unresolved';
  line: number;
  column: number;
}
export interface AnalysisSymbol {
  file: string;
  name: string;
  kind: string;
  line: number;
  column: number;
}
export interface AnalysisDiagnostic {
  file: string;
  message: string;
  line: number;
  column: number;
}
export interface AnalysisResult {
  schemaVersion: 1;
  root: string;
  files: string[];
  /** Discovered source and framework configuration paths; Vue files are not parsed. */
  candidateFiles: string[];
  edges: AnalysisEdge[];
  symbols: AnalysisSymbol[];
  diagnostics: AnalysisDiagnostic[];
  cycles: string[][];
}
const sourcePattern = /\.(?:[cm]?[jt]sx?)$/i;
const candidatePattern = /\.(?:[cm]?[jt]sx?|vue)$/i;
const candidateConfigs = new Set([
  'angular.json',
  'nest-cli.json',
  'package.json',
  'tsconfig.json',
  'jsconfig.json',
]);
const excluded = new Set([
  'node_modules',
  '.git',
  '.archweave',
  'dist',
  'build',
  'coverage',
  '.next',
  '.nuxt',
]);
const slash = (value: string): string => value.split(path.sep).join('/');

/** Analyze source without executing project code or following symbolic links. */
export function analyzeProject(projectRoot: string): AnalysisResult {
  const root = realpathSync(path.resolve(projectRoot));
  const files: string[] = [];
  const candidateFiles: string[] = [];
  const diagnostics: AnalysisDiagnostic[] = [];
  function walk(
    directory: string,
    parents: Array<{ base: string; matcher: Ignore }>,
  ): void {
    const ignoreFile = path.join(directory, '.gitignore');
    const rules = [...parents];
    if (existsSync(ignoreFile) && !lstatSync(ignoreFile).isSymbolicLink()) {
      rules.push({
        base: directory,
        matcher: ignore().add(readFileSync(ignoreFile, 'utf8')),
      });
    }
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort(
      (a, b) => a.name.localeCompare(b.name),
    )) {
      if (entry.isSymbolicLink() || entry.name.toLowerCase().startsWith('.env'))
        continue;
      const absolute = path.join(directory, entry.name);
      let ignored = false;
      for (const rule of rules) {
        const relative =
          slash(path.relative(rule.base, absolute)) +
          (entry.isDirectory() ? '/' : '');
        const result = rule.matcher.test(relative);
        if (result.ignored) ignored = true;
        else if (result.unignored) ignored = false;
      }
      if (ignored) continue;
      if (entry.isDirectory()) {
        if (!excluded.has(entry.name)) walk(absolute, rules);
      } else if (entry.isFile()) {
        const relative = slash(path.relative(root, absolute));
        if (
          candidatePattern.test(entry.name) ||
          candidateConfigs.has(entry.name)
        )
          candidateFiles.push(relative);
        if (sourcePattern.test(entry.name) && !entry.name.endsWith('.d.ts'))
          files.push(relative);
      }
    }
  }
  walk(root, []);
  files.sort();
  candidateFiles.sort();
  const known = new Set(files);
  const edges: AnalysisEdge[] = [];
  const symbols: AnalysisSymbol[] = [];
  const configCache = new Map<string, ts.CompilerOptions>();
  function optionsFor(file: string): ts.CompilerOptions {
    let directory = path.dirname(file);
    let config: string | undefined;
    while (true) {
      config = ['tsconfig.json', 'jsconfig.json']
        .map((name) => path.join(directory, name))
        .find(
          (candidate) =>
            existsSync(candidate) && !lstatSync(candidate).isSymbolicLink(),
        );
      if (config || directory === root) break;
      const parent = path.dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
    if (!config)
      return {
        allowJs: true,
        moduleResolution: ts.ModuleResolutionKind.Node10,
        jsx: ts.JsxEmit.Preserve,
      };
    const cached = configCache.get(config);
    if (cached) return cached;
    const read = ts.readConfigFile(config, ts.sys.readFile);
    if (read.error) {
      diagnostics.push({
        file: slash(path.relative(root, config)),
        message: ts.flattenDiagnosticMessageText(read.error.messageText, '\n'),
        line: 1,
        column: 1,
      });
      return {};
    }
    const parsed = ts.parseJsonConfigFileContent(
      read.config,
      ts.sys,
      path.dirname(config),
      undefined,
      config,
    );
    for (const error of parsed.errors)
      diagnostics.push({
        file: slash(path.relative(root, config)),
        message: ts.flattenDiagnosticMessageText(error.messageText, '\n'),
        line: 1,
        column: 1,
      });
    configCache.set(config, parsed.options);
    return parsed.options;
  }
  for (const file of files) {
    const absolute = path.join(root, file);
    const text = readFileSync(absolute, 'utf8');
    const source = ts.createSourceFile(
      absolute,
      text,
      ts.ScriptTarget.Latest,
      true,
    );
    const compilerOptions = optionsFor(absolute);
    // Without a program-level symbol table, suppress CommonJS calls if the name is
    // declared anywhere in this file; this favors missing an edge over inventing one.
    let requireShadowed = false;
    function findRequireDeclaration(node: ts.Node): void {
      if (
        (ts.isVariableDeclaration(node) ||
          ts.isParameter(node) ||
          ts.isFunctionDeclaration(node) ||
          ts.isClassDeclaration(node) ||
          ts.isImportClause(node) ||
          ts.isImportSpecifier(node)) &&
        node.name &&
        ts.isIdentifier(node.name) &&
        node.name.text === 'require'
      )
        requireShadowed = true;
      ts.forEachChild(node, findRequireDeclaration);
    }
    findRequireDeclaration(source);
    const location = (node: ts.Node) => {
      const pos = source.getLineAndCharacterOfPosition(node.getStart(source));
      return { line: pos.line + 1, column: pos.character + 1 };
    };
    function addEdge(
      specifier: ts.StringLiteralLike,
      kind: AnalysisEdge['kind'],
    ): void {
      const value = specifier.text;
      const resolved = ts.resolveModuleName(
        value,
        absolute,
        compilerOptions,
        ts.sys,
      ).resolvedModule;
      let target: string | null = null;
      let resolution: AnalysisEdge['resolution'] = 'unresolved';
      if (resolved) {
        const relative = slash(
          path.relative(root, path.resolve(resolved.resolvedFileName)),
        );
        if (known.has(relative)) {
          target = relative;
          resolution = 'resolved';
        } else if (resolved.isExternalLibraryImport) resolution = 'external';
      } else if (!value.startsWith('.') && !path.isAbsolute(value)) {
        // A package name alone does not prove it exists; retain the unresolved reference.
        resolution = 'unresolved';
      }
      edges.push({
        from: file,
        to: target,
        specifier: value,
        kind,
        resolution,
        ...location(specifier),
      });
      if (resolution === 'unresolved')
        diagnostics.push({
          file,
          message: `Unresolved module: ${value}`,
          ...location(specifier),
        });
    }
    function visit(node: ts.Node): void {
      if (
        ts.isImportDeclaration(node) &&
        ts.isStringLiteralLike(node.moduleSpecifier)
      ) {
        const clause = node.importClause;
        const onlyTypes =
          clause?.isTypeOnly ||
          (!!clause &&
            !clause.name &&
            !!clause.namedBindings &&
            ts.isNamedImports(clause.namedBindings) &&
            clause.namedBindings.elements.length > 0 &&
            clause.namedBindings.elements.every(
              (element) => element.isTypeOnly,
            ));
        addEdge(node.moduleSpecifier, onlyTypes ? 'type-import' : 'import');
      } else if (
        ts.isExportDeclaration(node) &&
        node.moduleSpecifier &&
        ts.isStringLiteralLike(node.moduleSpecifier)
      )
        addEdge(
          node.moduleSpecifier,
          node.isTypeOnly ? 'type-re-export' : 're-export',
        );
      else if (
        ts.isCallExpression(node) &&
        node.arguments.length === 1 &&
        ts.isStringLiteralLike(node.arguments[0])
      ) {
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword)
          addEdge(node.arguments[0], 'dynamic-import');
        else if (
          ts.isIdentifier(node.expression) &&
          node.expression.text === 'require' &&
          !requireShadowed
        )
          addEdge(node.arguments[0], 'require');
      }
      let kind: string | undefined;
      if (ts.isFunctionDeclaration(node)) kind = 'function';
      else if (ts.isClassDeclaration(node)) kind = 'class';
      else if (ts.isInterfaceDeclaration(node)) kind = 'interface';
      else if (ts.isTypeAliasDeclaration(node)) kind = 'type';
      else if (ts.isEnumDeclaration(node)) kind = 'enum';
      else if (ts.isVariableDeclaration(node)) kind = 'variable';
      else if (ts.isMethodDeclaration(node)) kind = 'method';
      const named = node as ts.NamedDeclaration;
      if (kind && named.name && ts.isIdentifier(named.name))
        symbols.push({
          file,
          name: named.name.text,
          kind,
          ...location(named.name),
        });
      ts.forEachChild(node, visit);
    }
    visit(source);
    // createSourceFile keeps parse diagnostics even though the public SourceFile type omits them.
    const parsed = source as ts.SourceFile & {
      parseDiagnostics: readonly ts.DiagnosticWithLocation[];
    };
    for (const diagnostic of parsed.parseDiagnostics) {
      const pos = source.getLineAndCharacterOfPosition(diagnostic.start);
      diagnostics.push({
        file,
        message: ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'),
        line: pos.line + 1,
        column: pos.character + 1,
      });
    }
  }
  return {
    schemaVersion: 1,
    root,
    files,
    candidateFiles,
    edges,
    symbols,
    diagnostics,
    cycles: findCycles(files, edges),
  };
}

/** Iterative strongly connected components, so cycles cannot recurse forever. */
export function findCycles(files: string[], edges: AnalysisEdge[]): string[][] {
  const forward = new Map(files.map((file) => [file, [] as string[]]));
  const reverse = new Map(files.map((file) => [file, [] as string[]]));
  for (const edge of edges)
    if (edge.to && forward.has(edge.from) && reverse.has(edge.to)) {
      forward.get(edge.from)?.push(edge.to);
      reverse.get(edge.to)?.push(edge.from);
    }
  const seen = new Set<string>();
  const order: string[] = [];
  for (const start of files) {
    if (seen.has(start)) continue;
    seen.add(start);
    const stack: Array<[string, number]> = [[start, 0]];
    while (stack.length) {
      const current = stack[stack.length - 1];
      const next = forward.get(current[0])?.[current[1]++];
      if (next !== undefined) {
        if (!seen.has(next)) {
          seen.add(next);
          stack.push([next, 0]);
        }
      } else {
        order.push(current[0]);
        stack.pop();
      }
    }
  }
  seen.clear();
  const cycles: string[][] = [];
  for (const start of order.reverse()) {
    if (seen.has(start)) continue;
    const component: string[] = [];
    const stack = [start];
    seen.add(start);
    while (stack.length) {
      const node = stack.pop();
      if (node === undefined) break;
      component.push(node);
      for (const next of reverse.get(node) ?? [])
        if (!seen.has(next)) {
          seen.add(next);
          stack.push(next);
        }
    }
    if (component.length > 1 || forward.get(start)?.includes(start))
      cycles.push(component.sort());
  }
  return cycles.sort((a, b) => a[0].localeCompare(b[0]));
}
