import path from 'node:path';
import ts from 'typescript';
import type { AnalysisSymbol } from '../analysis-types.js';
import { slash } from '../discovery/source-files.js';

export function declarationSymbol(
  root: string,
  node: ts.Node,
  known: ReadonlySet<string>,
): AnalysisSymbol | undefined {
  let kind: string | undefined;
  if (ts.isFunctionDeclaration(node)) kind = 'function';
  else if (ts.isClassDeclaration(node)) kind = 'class';
  else if (ts.isInterfaceDeclaration(node)) kind = 'interface';
  else if (ts.isTypeAliasDeclaration(node)) kind = 'type';
  else if (ts.isEnumDeclaration(node)) kind = 'enum';
  else if (ts.isVariableDeclaration(node)) kind = 'variable';
  else if (ts.isMethodDeclaration(node)) kind = 'method';
  const name = (node as ts.NamedDeclaration).name;
  if (!kind || !name || !ts.isIdentifier(name)) return undefined;
  const source = node.getSourceFile();
  const file = slash(path.relative(root, path.resolve(source.fileName)));
  if (!known.has(file)) return undefined;
  const pos = source.getLineAndCharacterOfPosition(name.getStart(source));
  const line = pos.line + 1;
  const column = pos.character + 1;
  return {
    id: JSON.stringify([file, kind, name.text, line, column]),
    file,
    name: name.text,
    kind,
    line,
    column,
  };
}
