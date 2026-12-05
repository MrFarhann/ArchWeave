import { lstatSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import type { InputTracker } from '../input-tracking.js';
import type { CompilerSourceCache } from './source-cache.js';
import type { TimingCollector } from '../performance.js';
import type {
  AnalysisDiagnostic,
  SemanticModuleResolver,
} from '../analysis-types.js';
import {
  isSensitiveComponent,
  MAX_INPUT_BYTES,
  slash,
} from '../discovery/source-files.js';

export interface PreverifiedFileEntry {
  readonly actualPath: string;
  readonly text: string;
  readonly trackerDigest: string;
  readonly size: number;
}

export interface CompilerContextHints {
  readonly preverifiedFiles?: ReadonlyMap<string, PreverifiedFileEntry>;
  readonly verifiedCompilerConfigs?: ReadonlyMap<string, string>;
}

/** Compiler and configuration reads are constrained to real paths under the root. */
export function createCompilerContext(
  root: string,
  diagnostics: AnalysisDiagnostic[],
  knownFiles: readonly string[],
  resolveSemanticModule?: SemanticModuleResolver,
  tracker?: InputTracker,
  sourceCache?: CompilerSourceCache,
  timings?: TimingCollector,
  hints?: CompilerContextHints,
) {
  const knownSet = new Set(knownFiles);
  const allowedCache = new Map<string, string | null>();
  const fileExistsCache = new Map<string, boolean>();
  const directoryExistsCache = new Map<string, boolean>();
  const fileTextCache = new Map<string, string | undefined>();
  const within = (candidate: string) => {
    const relative = path.relative(root, candidate);
    return (
      relative === '' ||
      (!relative.startsWith(`..${path.sep}`) &&
        relative !== '..' &&
        !path.isAbsolute(relative))
    );
  };
  const sensitive = (candidate: string) =>
    candidate.split(path.sep).some(isSensitiveComponent);
  const resolveAllowed = (file: string): string | undefined => {
    const absolute = path.resolve(file);
    const cached = allowedCache.get(absolute);
    if (cached !== undefined) return cached ?? undefined;
    if (!within(absolute) || sensitive(absolute)) {
      allowedCache.set(absolute, null);
      return undefined;
    }
    const entry = lstatSync(absolute, { throwIfNoEntry: false });
    if (!entry) {
      allowedCache.set(absolute, null);
      return undefined;
    }
    try {
      const actual = realpathSync.native(absolute);
      const valid = within(actual) && !sensitive(actual) ? actual : null;
      allowedCache.set(absolute, valid);
      return valid ?? undefined;
    } catch {
      allowedCache.set(absolute, null);
      return undefined;
    }
  };
  const allowed = (file: string): boolean => resolveAllowed(file) !== undefined;
  const reported = new Set<string>();
  const report = (file: string, message: string) => {
    const relative = slash(path.relative(root, file));
    if (reported.has(relative)) return;
    reported.add(relative);
    diagnostics.push({
      file: relative,
      line: 1,
      column: 1,
      message,
      category: 'incomplete',
    });
  };
  const configExists = (file: string): boolean => {
    const absolute = path.resolve(file);
    const pre = hints?.preverifiedFiles?.get(absolute);
    if (pre && pre.size <= MAX_INPUT_BYTES) {
      allowedCache.set(absolute, pre.actualPath);
      fileExistsCache.set(absolute, true);
      return true;
    }
    const cached = fileExistsCache.get(absolute);
    if (cached !== undefined) return cached;
    const result = allowed(absolute) && ts.sys.fileExists(absolute);
    fileExistsCache.set(absolute, result);
    return result;
  };
  const fileExists = (file: string): boolean => {
    const absolute = path.resolve(file);
    const pre = hints?.preverifiedFiles?.get(absolute);
    if (pre && pre.size <= MAX_INPUT_BYTES) {
      tracker?.observePreverified(absolute, pre.trackerDigest);
      allowedCache.set(absolute, pre.actualPath);
      fileExistsCache.set(absolute, true);
      return true;
    }
    tracker?.observe(absolute);
    const cached = fileExistsCache.get(absolute);
    if (cached !== undefined) return cached;
    const result = allowed(absolute) && ts.sys.fileExists(absolute);
    fileExistsCache.set(absolute, result);
    return result;
  };
  const readFile = (file: string): string | undefined => {
    const absolute = path.resolve(file);
    const pre = hints?.preverifiedFiles?.get(absolute);
    if (pre && pre.size <= MAX_INPUT_BYTES) {
      tracker?.observePreverified(absolute, pre.trackerDigest);
      allowedCache.set(absolute, pre.actualPath);
      fileTextCache.set(absolute, pre.text);
      return pre.text;
    }
    tracker?.observe(absolute, true);
    if (fileTextCache.has(absolute)) return fileTextCache.get(absolute);
    const actual = resolveAllowed(absolute);
    if (!actual) {
      fileTextCache.set(absolute, undefined);
      return undefined;
    }
    try {
      if (statSync(actual).size > MAX_INPUT_BYTES) {
        report(
          absolute,
          `Input exceeds ${MAX_INPUT_BYTES} byte limit; file skipped`,
        );
        fileTextCache.set(absolute, undefined);
        return undefined;
      }
      const read = () => ts.sys.readFile(actual);
      const text = timings ? timings.measure('fileReading', read) : read();
      fileTextCache.set(absolute, text);
      return text;
    } catch (error) {
      report(
        absolute,
        `Could not read file: ${error instanceof Error ? error.message : String(error)}`,
      );
      fileTextCache.set(absolute, undefined);
      return undefined;
    }
  };
  const directoryExists = (directory: string): boolean => {
    const absolute = path.resolve(directory);
    tracker?.observe(absolute);
    const cached = directoryExistsCache.get(absolute);
    if (cached !== undefined) return cached;
    const actual = resolveAllowed(absolute);
    if (!actual) {
      directoryExistsCache.set(absolute, false);
      return false;
    }
    try {
      const result = statSync(actual).isDirectory();
      directoryExistsCache.set(absolute, result);
      return result;
    } catch {
      directoryExistsCache.set(absolute, false);
      return false;
    }
  };
  const host: ts.ModuleResolutionHost = {
    fileExists,
    readFile,
    directoryExists,
    getCurrentDirectory: () => root,
    getDirectories: () => [],
    realpath: (file) => resolveAllowed(file) ?? file,
  };
  const cache = new Map<string, ts.CompilerOptions>();
  const defaults: ts.CompilerOptions = {
    allowJs: true,
    moduleResolution: ts.ModuleResolutionKind.Node10,
    jsx: ts.JsxEmit.Preserve,
  };
  function optionsFor(file: string): {
    key: string;
    options: ts.CompilerOptions;
  } {
    const relative = slash(path.relative(root, path.resolve(file)));
    const mappedConfig = hints?.verifiedCompilerConfigs?.get(relative);
    let config: string | undefined;
    if (mappedConfig !== undefined) {
      if (mappedConfig === '') return { key: '', options: defaults };
      config = path.join(root, mappedConfig);
    } else {
      let directory = path.dirname(file);
      while (true) {
        config = ['tsconfig.json', 'jsconfig.json']
          .map((name) => path.join(directory, name))
          .find(configExists);
        if (config || directory === root) break;
        const parent = path.dirname(directory);
        if (parent === directory) break;
        directory = parent;
      }
      if (!config) return { key: '', options: defaults };
    }
    const cached = cache.get(config);
    if (cached) return { key: config, options: cached };
    const read = ts.readConfigFile(config, readFile);
    if (read.error) {
      diagnostics.push({
        file: slash(path.relative(root, config)),
        category: 'incomplete',
        message: ts.flattenDiagnosticMessageText(read.error.messageText, '\n'),
        line: 1,
        column: 1,
      });
      cache.set(config, defaults);
      return { key: config, options: defaults };
    }
    const parsed = ts.parseJsonConfigFileContent(
      read.config,
      {
        useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
        fileExists,
        readFile,
        // The caller supplies discovered roots; config globbing must not traverse outside them.
        readDirectory: () => [],
      },
      path.dirname(config),
      undefined,
      config,
    );
    for (const error of parsed.errors) {
      if (error.code === 18003) continue; // Discovery, not the config parser, supplies root files.
      diagnostics.push({
        file: slash(path.relative(root, config)),
        category: 'incomplete',
        message: ts.flattenDiagnosticMessageText(error.messageText, '\n'),
        line: 1,
        column: 1,
      });
    }
    cache.set(config, parsed.options);
    return { key: config, options: parsed.options };
  }
  function createProgram(
    files: string[],
    options: ts.CompilerOptions,
    group: string,
  ): ts.Program {
    const programOptions: ts.CompilerOptions = {
      ...options,
      noEmit: true,
      noLib: true,
      types: [],
      allowJs: true,
    };
    const compilerHost: ts.CompilerHost = {
      ...host,
      getSourceFile(
        fileName,
        languageVersion,
        _onError,
        shouldCreateNewSourceFile,
      ) {
        const text = readFile(fileName);
        if (text === undefined) return undefined;
        const relative = slash(path.relative(root, path.resolve(fileName)));
        return sourceCache && knownSet.has(relative)
          ? sourceCache.sourceFile(
              group,
              fileName,
              text,
              languageVersion,
              shouldCreateNewSourceFile === true,
              timings,
            )
          : timings
            ? timings.measure('sourceParsing', () =>
                ts.createSourceFile(fileName, text, languageVersion, true),
              )
            : ts.createSourceFile(fileName, text, languageVersion, true);
      },
      getDefaultLibFileName: () => '',
      getCurrentDirectory: () => root,
      writeFile: () => {},
      getCanonicalFileName: (fileName) =>
        ts.sys.useCaseSensitiveFileNames ? fileName : fileName.toLowerCase(),
      useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
      getNewLine: () => '\n',
      fileExists,
      readFile,
      // Reused programs otherwise carry resolution results without calling our
      // constrained host or recording the probes in this generation's tracker.
      hasInvalidatedResolutions: () => true,
      resolveModuleNameLiterals(
        literals,
        containingFile,
        redirectedReference,
        compilerOptions,
      ) {
        return literals.map((literal) => {
          const resolve = () => {
            const standard = ts.resolveModuleName(
              literal.text,
              containingFile,
              compilerOptions,
              host,
              undefined,
              redirectedReference,
            );
            if (
              (standard.resolvedModule &&
                !standard.resolvedModule.isExternalLibraryImport) ||
              !resolveSemanticModule ||
              !(
                ts.isImportDeclaration(literal.parent) ||
                ts.isExportDeclaration(literal.parent)
              )
            )
              return standard;
            const from = slash(path.relative(root, containingFile));
            const target = resolveSemanticModule(
              from,
              literal.text,
              knownFiles,
            );
            if (!target || !knownSet.has(target)) return standard;
            const absolute = path.join(root, target);
            if (!fileExists(absolute)) return standard;
            const extension = /\.tsx$/i.test(target)
              ? ts.Extension.Tsx
              : /\.mts$/i.test(target)
                ? ts.Extension.Mts
                : /\.cts$/i.test(target)
                  ? ts.Extension.Cts
                  : /\.jsx$/i.test(target)
                    ? ts.Extension.Jsx
                    : /\.mjs$/i.test(target)
                      ? ts.Extension.Mjs
                      : /\.cjs$/i.test(target)
                        ? ts.Extension.Cjs
                        : /\.js$/i.test(target)
                          ? ts.Extension.Js
                          : ts.Extension.Ts;
            return {
              resolvedModule: {
                resolvedFileName: absolute,
                extension,
                isExternalLibraryImport: false,
              },
            };
          };
          const trackedResolve = () =>
            tracker ? tracker.withOwner(containingFile, resolve) : resolve();
          return timings
            ? timings.measure('moduleResolution', trackedResolve)
            : trackedResolve();
        });
      },
    };
    const previous = sourceCache?.previousProgram(group, files, programOptions);
    const create = () =>
      ts.createProgram(files, programOptions, compilerHost, previous);
    const program = timings
      ? timings.measure('programConstruction', create)
      : create();
    sourceCache?.recordProgram(group, files, programOptions, program);
    return program;
  }
  return { host, optionsFor, createProgram };
}
