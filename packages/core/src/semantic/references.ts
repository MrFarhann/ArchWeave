import ts from 'typescript';
import type { SemanticReference } from '../analysis-types.js';
import { sourceLocation } from '../parser/parse-source.js';
import { declarationSymbol } from '../symbols/declarations.js';

function isDeclarationIdentifier(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (
    ts.isImportSpecifier(parent) ||
    ts.isImportClause(parent) ||
    ts.isNamespaceImport(parent) ||
    ts.isExportSpecifier(parent)
  )
    return true;
  return (
    (ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isInterfaceDeclaration(parent) ||
      ts.isTypeAliasDeclaration(parent) ||
      ts.isEnumDeclaration(parent) ||
      ts.isEnumMember(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isBindingElement(parent)) &&
    parent.name === node
  );
}

function relation(node: ts.Identifier): SemanticReference['kind'] {
  const parent = node.parent;
  if (ts.isCallExpression(parent) && parent.expression === node) return 'call';
  if (
    ts.isPropertyAccessExpression(parent) &&
    parent.name === node &&
    ts.isCallExpression(parent.parent) &&
    parent.parent.expression === parent
  )
    return 'call';
  const expression = ts.isPropertyAccessExpression(parent)
    ? parent.parent
    : parent;
  if (
    ts.isExpressionWithTypeArguments(expression) &&
    ts.isHeritageClause(expression.parent)
  ) {
    return expression.parent.token === ts.SyntaxKind.ExtendsKeyword
      ? 'extends'
      : 'implements';
  }
  return 'reference';
}

/** Only emits relationships with a concrete declaration in the discovered source set. */
export function collectReferences(
  root: string,
  file: string,
  source: ts.SourceFile,
  checker: ts.TypeChecker,
  known: ReadonlySet<string>,
): SemanticReference[] {
  const references: SemanticReference[] = [];
  function visit(node: ts.Node): void {
    if (ts.isIdentifier(node) && !isDeclarationIdentifier(node)) {
      let symbol = checker.getSymbolAtLocation(node);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias)
        symbol = checker.getAliasedSymbol(symbol);
      const candidates = (symbol?.declarations ?? [])
        .flatMap((declaration) => {
          const target = declarationSymbol(root, declaration, known);
          return target ? [target] : [];
        })
        .sort(
          (a, b) =>
            a.file.localeCompare(b.file, 'en') ||
            a.line - b.line ||
            a.column - b.column,
        );
      const target = candidates[0];
      if (target) {
        let ancestor: ts.Node | undefined = node.parent;
        let sourceId: string | undefined;
        while (ancestor && ancestor !== source) {
          sourceId = declarationSymbol(root, ancestor, known)?.id;
          if (sourceId) break;
          ancestor = ancestor.parent;
        }
        references.push({
          file,
          ...sourceLocation(source, node),
          ...(sourceId ? { sourceId } : {}),
          target: {
            id: target.id,
            file: target.file,
            name: target.name,
            line: target.line,
            column: target.column,
          },
          kind: relation(node),
        });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return references;
}
