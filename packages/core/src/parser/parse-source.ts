import { isBuiltin } from 'node:module';
import path from 'node:path';
import ts from 'typescript';
import type {
  AnalysisDiagnostic,
  AnalysisEdge,
  AnalysisExport,
  AnalysisSymbol,
} from '../analysis-types.js';
import { slash } from '../discovery/source-files.js';
import { declarationSymbol } from '../symbols/declarations.js';
import type { TimingCollector } from '../performance.js';

export function sourceLocation(
  source: ts.SourceFile,
  node: ts.Node,
): { line: number; column: number } {
  const pos = source.getLineAndCharacterOfPosition(node.getStart(source));
  return { line: pos.line + 1, column: pos.character + 1 };
}

/** Extract syntax facts; semantic references are handled separately by the checker. */
export function parseSource(input: {
  root: string;
  file: string;
  source: ts.SourceFile;
  checker: ts.TypeChecker;
  options: ts.CompilerOptions;
  host: ts.ModuleResolutionHost;
  known: ReadonlySet<string>;
  edges: AnalysisEdge[];
  symbols: AnalysisSymbol[];
  exports: AnalysisExport[];
  diagnostics: AnalysisDiagnostic[];
  timings?: TimingCollector;
}): void {
  const {
    root,
    file,
    source,
    checker,
    options,
    host,
    known,
    edges,
    symbols,
    diagnostics,
  } = input;
  const exportFacts = input.exports;
  function addEdge(
    specifier: ts.StringLiteralLike,
    kind: AnalysisEdge['kind'],
  ): void {
    const value = specifier.text;
    const resolve = () =>
      ts.resolveModuleName(value, source.fileName, options, host)
        .resolvedModule;
    const resolved = input.timings
      ? input.timings.measure('moduleResolution', resolve)
      : resolve();
    let target: string | null = null;
    let resolution: AnalysisEdge['resolution'] = 'unresolved';
    if (resolved) {
      const resolvedFile =
        host.realpath?.(resolved.resolvedFileName) ?? resolved.resolvedFileName;
      const relative = slash(path.relative(root, path.resolve(resolvedFile)));
      if (known.has(relative)) {
        target = relative;
        resolution = 'resolved';
      } else if (resolved.isExternalLibraryImport) resolution = 'external';
    } else if (isBuiltin(value)) {
      resolution = 'external';
    }
    edges.push({
      from: file,
      to: target,
      specifier: value,
      kind,
      resolution,
      ...sourceLocation(source, specifier),
    });
    if (resolution === 'unresolved')
      diagnostics.push({
        file,
        message: `Unresolved module: ${value}`,
        ...sourceLocation(source, specifier),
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
          clause.namedBindings.elements.every((element) => element.isTypeOnly));
      addEdge(node.moduleSpecifier, onlyTypes ? 'type-import' : 'import');
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      const onlyTypes =
        node.isTypeOnly ||
        (!!node.exportClause &&
          ts.isNamedExports(node.exportClause) &&
          node.exportClause.elements.length > 0 &&
          node.exportClause.elements.every((element) => element.isTypeOnly));
      addEdge(node.moduleSpecifier, onlyTypes ? 'type-re-export' : 're-export');
    } else if (
      ts.isCallExpression(node) &&
      node.arguments.length === 1 &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword)
        addEdge(node.arguments[0], 'dynamic-import');
      else if (
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'require' &&
        !(
          checker
            .getSymbolAtLocation(node.expression)
            ?.declarations?.some((declaration) =>
              known.has(
                slash(
                  path.relative(
                    root,
                    path.resolve(declaration.getSourceFile().fileName),
                  ),
                ),
              ),
            ) ?? false
        )
      )
        addEdge(node.arguments[0], 'require');
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteralLike(node.moduleReference.expression)
    ) {
      addEdge(
        node.moduleReference.expression,
        node.isTypeOnly ? 'type-import' : 'require',
      );
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteralLike(node.argument.literal)
    ) {
      addEdge(node.argument.literal, 'type-import');
    }
    const symbol = input.timings
      ? input.timings.measure('symbolExtraction', () =>
          declarationSymbol(root, node, known),
        )
      : declarationSymbol(root, node, known);
    if (symbol) symbols.push(symbol);
    if (ts.isExportDeclaration(node)) {
      const specifier =
        node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)
          ? node.moduleSpecifier.text
          : undefined;
      if (!node.exportClause)
        exportFacts.push({
          file,
          name: '*',
          kind: 'export-all',
          ...(specifier ? { specifier } : {}),
          typeOnly: node.isTypeOnly,
          ...sourceLocation(source, node),
        });
      else if (ts.isNamedExports(node.exportClause)) {
        for (const element of node.exportClause.elements)
          exportFacts.push({
            file,
            name: element.name.text,
            kind: specifier ? 're-export' : 'named',
            localName: element.propertyName?.text ?? element.name.text,
            ...(specifier ? { specifier } : {}),
            typeOnly: node.isTypeOnly || element.isTypeOnly,
            ...sourceLocation(source, element.name),
          });
      } else if (ts.isNamespaceExport(node.exportClause))
        exportFacts.push({
          file,
          name: node.exportClause.name.text,
          kind: 're-export',
          ...(specifier ? { specifier } : {}),
          typeOnly: node.isTypeOnly,
          ...sourceLocation(source, node.exportClause.name),
        });
    } else if (ts.isExportAssignment(node) && !node.isExportEquals) {
      exportFacts.push({
        file,
        name: 'default',
        kind: 'default',
        ...(ts.isIdentifier(node.expression)
          ? { localName: node.expression.text }
          : {}),
        typeOnly: false,
        ...sourceLocation(source, node),
      });
    } else if (ts.canHaveModifiers(node)) {
      const modifiers = ts.getModifiers(node);
      if (
        modifiers?.some(
          (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
        )
      ) {
        const isDefault = modifiers.some(
          (modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword,
        );
        const typeOnly =
          ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node);
        const names = ts.isVariableStatement(node)
          ? node.declarationList.declarations.map(
              (declaration) => declaration.name,
            )
          : [(node as ts.NamedDeclaration).name];
        if (isDefault)
          exportFacts.push({
            file,
            name: 'default',
            kind: 'default',
            ...(symbol ? { localName: symbol.name } : {}),
            typeOnly,
            ...sourceLocation(source, node),
          });
        else
          for (const name of names)
            if (name && ts.isIdentifier(name))
              exportFacts.push({
                file,
                name: name.text,
                kind: 'named',
                localName: name.text,
                typeOnly,
                ...sourceLocation(source, name),
              });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  const parsed = source as ts.SourceFile & {
    parseDiagnostics: readonly ts.DiagnosticWithLocation[];
  };
  for (const diagnostic of parsed.parseDiagnostics) {
    const pos = source.getLineAndCharacterOfPosition(diagnostic.start);
    diagnostics.push({
      file,
      category: 'incomplete',
      message: ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'),
      line: pos.line + 1,
      column: pos.character + 1,
    });
  }
}
