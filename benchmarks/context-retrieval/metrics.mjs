/** Precision uses the requested K as denominator, even when fewer files are returned. */
export function scoreRetrieval(ranked, expected, k) {
  if (!Number.isSafeInteger(k) || k < 1)
    throw new Error('k must be a positive integer');
  if (!Array.isArray(ranked) || !Array.isArray(expected) || !expected.length)
    throw new Error('ranked and non-empty expected arrays are required');
  const expectedSet = new Set(expected);
  const top = ranked.slice(0, k);
  const hits = new Set(top.filter((file) => expectedSet.has(file))).size;
  return {
    hits,
    precisionAtK: hits / k,
    recallAtK: hits / expectedSet.size,
    covered: hits > 0,
  };
}

/** Constraint labels are curated substrings checked against actual returned constraints. */
export function scoreConstraints(actual, expected) {
  if (!Array.isArray(actual) || !Array.isArray(expected))
    throw new Error('constraint arrays are required');
  const labels = [...new Set(expected)];
  if (!labels.length) return { matched: 0, expected: 0, recall: null };
  const matched = labels.filter((label) =>
    actual.some((constraint) => constraint.includes(label)),
  ).length;
  return { matched, expected: labels.length, recall: matched / labels.length };
}

/** Nearest-rank percentile; inputs must be observed measurements. */
export function percentile(values, p) {
  if (!values.length || p < 0 || p > 1)
    throw new Error(
      'A non-empty sample and percentile from 0 to 1 are required',
    );
  const ordered = [...values].sort((a, b) => a - b);
  return ordered[Math.max(0, Math.ceil(p * ordered.length) - 1)];
}

/** Deterministic chars/4 token estimation heuristic; not a model tokenizer count. */
export function estimateTokensHeuristic(chars) {
  if (!Number.isSafeInteger(chars) || chars < 0)
    throw new Error('chars must be a non-negative safe integer');
  return Math.ceil(chars / 4);
}

/** Measure JSON payload size in bytes, chars, and deterministic heuristic tokens. */
export function measureContextPayload(value) {
  const json = JSON.stringify(value);
  return {
    chars: json.length,
    bytes: Buffer.byteLength(json, 'utf8'),
    estimatedTokensHeuristic: estimateTokensHeuristic(json.length),
  };
}
