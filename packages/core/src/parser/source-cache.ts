import path from 'node:path';
import ts from 'typescript';

interface CachedSource {
  text: string;
  settings: string;
  source: ts.SourceFile;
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

/** Session-private parsed syntax cache. A fresh compiler program and checker are
 * always constructed; no ArchWeave semantic records are cached here. */
export class CompilerSourceCache {
  readonly #previous: ReadonlyMap<string, CachedSource>;
  readonly #entries = new Map<string, CachedSource>();
  readonly #reused = new Set<string>();
  readonly #parsed = new Set<string>();
  readonly #reanalyzed = new Set<string>();

  constructor(
    previous?: CompilerSourceCache,
    private readonly parse: typeof ts.createSourceFile = ts.createSourceFile,
  ) {
    this.#previous = previous ? previous.#entries : new Map();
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
  ): ts.SourceFile {
    const absolute = path.resolve(fileName);
    const key = JSON.stringify([group, absolute]);
    const settings = JSON.stringify(languageVersion);
    const previous = this.#previous.get(key);
    if (
      !forceNew &&
      previous?.text === text &&
      previous.settings === settings
    ) {
      this.#entries.set(key, previous);
      this.#reused.add(absolute);
      return previous.source;
    }
    const source = this.parse(fileName, text, languageVersion, true);
    this.#entries.set(key, { text, settings, source });
    this.#parsed.add(absolute);
    return source;
  }
}
