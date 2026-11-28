import type { AnalysisSymbol } from '../analysis-types.js';
/** Case-insensitive substring search of discovered symbol names. */
export function searchSymbols(
  symbols: readonly AnalysisSymbol[],
  query: string,
): AnalysisSymbol[] {
  const normalized = query.toLowerCase();
  return symbols.filter((symbol) =>
    symbol.name.toLowerCase().includes(normalized),
  );
}
