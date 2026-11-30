import path from 'node:path';
import ts from 'typescript';
import type { TimingCollector } from '../performance.js';

interface CachedSource {
  text: string;
  settings: string;
  source: ts.SourceFile;
}

interface CachedProgram {
  signature: string;
  program: ts.Program;
}

/** A deliberately narrow subset: ordinary external modules with no ambient
 * namespaces, augmentations, reference directives or syntax errors. */
function isSafeModule(source: ts.SourceFile): boolean {
  const diagnostics = (
    source as ts.SourceFile & {
      parseDiagnostics: readonly ts.Diagnostic[];
    }
  ).parseDiagnostics;
  if (
    source.isDeclarationFile ||
    !ts.isExternalModule(source) ||
    source.referencedFiles.length > 0 ||
    source.typeReferenceDirectives.length > 0 ||
    source.libReferenceDirectives.length > 0 ||
    source.hasNoDefaultLib ||
    !Array.isArray(diagnostics) ||
    diagnostics.length > 0 ||
    source.amdDependencies.length > 0 ||
    source.moduleName !== undefined
  )
    return false;
  let safe = true;
  const visit = (node: ts.Node): void => {
    if (ts.isModuleDeclaration(node)) {
      safe = false;
      return;
    }
    if (safe) ts.forEachChild(node, visit);
  };
  visit(source);
  return safe;
}

/** Classify only the changed candidate; parse in isolation without project code. */
export function isSafeModuleText(file: string, text: string): boolean {
  try {
    return isSafeModule(
      ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true),
    );
  } catch {
    return false;
  }
}

/** Session-private compiler inputs. No ArchWeave semantic records are cached. */
export class CompilerSourceCache {
  #previous: ReadonlyMap<string, CachedSource> | undefined;
  #previousPrograms: ReadonlyMap<string, CachedProgram> | undefined;
  readonly #entries = new Map<string, CachedSource>();
  readonly #programs = new Map<string, CachedProgram>();
  #programReuseAttempts = 0;
  readonly #reused = new Set<string>();
  readonly #parsed = new Set<string>();
  readonly #reanalyzed = new Set<string>();

  constructor(
    previous?: CompilerSourceCache,
    private readonly parse: typeof ts.createSourceFile = ts.createSourceFile,
  ) {
    this.#previous = previous ? previous.#entries : undefined;
    this.#previousPrograms = previous ? previous.#programs : undefined;
  }

  /** Drop old generations once all groups have been constructed. */
  finishGeneration(): void {
    this.#previous = undefined;
    this.#previousPrograms = undefined;
  }

  /** Programs supplied as oldProgram; TypeScript chooses what it can reuse. */
  get programReuseAttempts(): number {
    return this.#programReuseAttempts;
  }

  /** Only reuse a group whose complete root list and compiler options match. */
  previousProgram(
    group: string,
    files: readonly string[],
    options: ts.CompilerOptions,
  ): ts.Program | undefined {
    const signature = JSON.stringify([files, options]);
    const previous = this.#previousPrograms?.get(group);
    if (!previous || previous.signature !== signature) return undefined;
    this.#programReuseAttempts++;
    return previous.program;
  }

  recordProgram(
    group: string,
    files: readonly string[],
    options: ts.CompilerOptions,
    program: ts.Program,
  ): void {
    this.#programs.set(group, {
      signature: JSON.stringify([files, options]),
      program,
    });
  }

  get reusedFiles(): number {
    return [...this.#reused].filter((file) => !this.#parsed.has(file)).length;
  }

  get reparsedFiles(): number {
    return this.#parsed.size;
  }

  get reanalyzedFiles(): number {
    return this.#reanalyzed.size;
  }

  recordReanalysis(file: string): void {
    this.#reanalyzed.add(path.resolve(file));
  }

  /** Check the already parsed copy from every compiler group that saw a file. */
  isSafeModule(file: string): boolean {
    const absolute = path.resolve(file);
    const candidates = [...this.#entries.values()].filter(
      (entry) => path.resolve(entry.source.fileName) === absolute,
    );
    return (
      candidates.length > 0 &&
      candidates.every((entry) => isSafeModule(entry.source))
    );
  }

  sourceFile(
    group: string,
    fileName: string,
    text: string,
    languageVersion: ts.ScriptTarget | ts.CreateSourceFileOptions,
    forceNew: boolean,
    timings?: TimingCollector,
  ): ts.SourceFile {
    const absolute = path.resolve(fileName);
    const key = JSON.stringify([group, absolute]);
    const settings = JSON.stringify(languageVersion);
    const current = this.#entries.get(key);
    if (!forceNew && current?.text === text && current.settings === settings)
      return current.source;
    const previous = this.#previous?.get(key);
    if (
      !forceNew &&
      previous?.text === text &&
      previous.settings === settings
    ) {
      this.#entries.set(key, previous);
      this.#reused.add(absolute);
      return previous.source;
    }
    const parse = () => this.parse(fileName, text, languageVersion, true);
    const source = timings ? timings.measure('sourceParsing', parse) : parse();
    this.#entries.set(key, { text, settings, source });
    this.#parsed.add(absolute);
    return source;
  }
}
