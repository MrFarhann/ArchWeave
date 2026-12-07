import { describe, expect, it } from 'vitest';
import {
  estimateTokensHeuristic,
  measureContextPayload,
  percentile,
  scoreConstraints,
  scoreRetrieval,
} from './metrics.mjs';

describe('context benchmark metrics', () => {
  it('counts unique matches and uses requested K as the precision denominator', () => {
    expect(scoreRetrieval(['a', 'a', 'c'], ['a', 'b'], 3)).toEqual({
      hits: 1,
      precisionAtK: 1 / 3,
      recallAtK: 1 / 2,
      covered: true,
    });
    expect(scoreRetrieval([], ['a'], 5)).toEqual({
      hits: 0,
      precisionAtK: 0,
      recallAtK: 0,
      covered: false,
    });
  });
  it('scores real returned constraints and nearest-rank observed latency', () => {
    expect(
      scoreConstraints(
        ['from checkout disallow payments'],
        ['checkout', 'unknown'],
      ),
    ).toEqual({ matched: 1, expected: 2, recall: 0.5 });
    expect(scoreConstraints([], [])).toEqual({
      matched: 0,
      expected: 0,
      recall: null,
    });
    expect(percentile([9, 2, 3, 1], 0.5)).toBe(2);
    expect(percentile([9, 2, 3, 1], 0.95)).toBe(9);
    expect(estimateTokensHeuristic(0)).toBe(0);
    expect(estimateTokensHeuristic(5)).toBe(2);
    expect(measureContextPayload({ a: 'x' })).toEqual({
      chars: 9,
      bytes: 9,
      estimatedTokensHeuristic: 3,
    });
  });
});
