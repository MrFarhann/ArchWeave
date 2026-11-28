import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import type { AnalysisDiagnostic } from '../analysis-types.js';
import type { SemanticModuleResolver } from '../analyzer.js';
import { MAX_INPUT_BYTES, slash } from '../discovery/source-files.js';

/** Compiler and configuration reads are constrained to real paths under the root. */
export function createCompilerContext(
  root: string,
  diagnostics: AnalysisDiagnostic[],
  knownFiles: readonly string[],
  resolveSemanticModule?: SemanticModuleResolver,
) {
  const allowed = (file: string): boolean => {
    const absolute = path.resolve(file);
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
      candidate
        .split(path.sep)
        .some((part) => part.toLowerCase().startsWith('.env'));
    if (!within(absolute) || sensitive(absolute)) return false;
    try {
      const actual = realpathSync(absolute);
      return within(actual) && !sensitive(actual);
    } catch {
      return false;
    }
  };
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
  const fileExists = (file: string) => allowed(file) && ts.sys.fileExists(file);
  const readFile = (file: string): string | undefined => {
    if (!allowed(file)) return undefined;
    try {
      if (statSync(file).size > MAX_INPUT_BYTES) {
        report(
          file,
          `Input exceeds ${MAX_INPUT_BYTES} byte limit; file skipped`,
        );
        return undefined;
      }
      return ts.sys.readFile(file);
    } catch (error) {
      report(
        file,
        `Could not read file: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }
  };
  const directoryExists = (directory: string) => {
    if (!allowed(directory)) return false;
    try {
      return statSync(directory).isDirectory();
    } catch {
      return false;
    }
  };
  const host: ts.ModuleResolutionHost = {
    fileExists,
    readFile,
    directoryExists,
    getCurrentDirectory: () => root,
    getDirectories: () => [],
    realpath: (file) => (allowed(file) ? realpathSync(file) : file),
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
    let directory = path.dirname(file);
    let config: string | undefined;
    while (true) {
      config = ['tsconfig.json', 'jsconfig.json']
        .map((name) => path.join(directory, name))
        .find(fileExists);
      if (config || directory === root) break;
      const parent = path.dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
    if (!config) return { key: '', options: defaults };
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
      getSourceFile(fileName, languageVersion) {
        const text = readFile(fileName);
        return text === undefined
          ? undefined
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
      resolveModuleNameLiterals(
        literals,
        containingFile,
        redirectedReference,
        compilerOptions,
      ) {
        return literals.map((literal) => {
          const standard = ts.resolveModuleName(
            literal.text,
            containingFile,
            compilerOptions,
            host,
            undefined,
            redirectedReference,
          );
          if (
            standard.resolvedModule ||
            !resolveSemanticModule ||
            !(
              ts.isImportDeclaration(literal.parent) ||
              ts.isExportDeclaration(literal.parent)
            )
          )
            return standard;
          const from = slash(path.relative(root, containingFile));
          const target = resolveSemanticModule(from, literal.text, knownFiles);
          if (!target || !knownFiles.includes(target)) return standard;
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
        });
      },
    };
    return ts.createProgram(files, programOptions, compilerHost);
  }
  return { host, optionsFor, createProgram };
}
