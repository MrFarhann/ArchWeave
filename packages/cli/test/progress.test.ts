import { describe, expect, it } from 'vitest';
import { formatHumanReport } from '../src/format.js';
import {
  shouldEnableTerminalProgress,
  TerminalProgressRenderer,
  withTerminalProgress,
} from '../src/progress.js';

function createMockStream(options: { isTTY?: boolean; columns?: number } = {}) {
  const chunks: string[] = [];
  return {
    isTTY: options.isTTY,
    columns: options.columns ?? 80,
    chunks,
    write(chunk: string) {
      chunks.push(chunk);
      return true;
    },
  };
}

describe('CLI terminal progress renderer', () => {
  it('enables progress only on interactive non-CI, non-JSON, non-dumb TTY streams', () => {
    expect(shouldEnableTerminalProgress({ isTTY: true, env: {} })).toBe(true);
    expect(shouldEnableTerminalProgress({ isTTY: false, env: {} })).toBe(false);
    expect(
      shouldEnableTerminalProgress({ isTTY: true, json: true, env: {} }),
    ).toBe(false);
    expect(
      shouldEnableTerminalProgress({ isTTY: true, noProgress: true, env: {} }),
    ).toBe(false);
    expect(
      shouldEnableTerminalProgress({ isTTY: true, env: { CI: 'true' } }),
    ).toBe(false);
    expect(
      shouldEnableTerminalProgress({ isTTY: true, env: { TERM: 'dumb' } }),
    ).toBe(false);
  });

  it('updates a single line on mocked TTY stderr and clears it on stop and failure', async () => {
    const stream = createMockStream({ isTTY: true, columns: 80 });
    const renderer = new TerminalProgressRenderer({
      stream,
      env: { WT_SESSION: '1' },
      platform: 'win32',
      spinnerIntervalMs: 0,
      registerSignals: false,
    });

    renderer.start('Analyzing');
    renderer.handleEvent({
      type: 'stage-start',
      stage: 'source-parsing',
      message: 'Parsing',
    });
    renderer.handleEvent({
      type: 'progress',
      stage: 'source-parsing',
      completed: 3,
      total: 10,
      message: 'Parsed 3/10',
    });
    renderer.stop();

    const combined = stream.chunks.join('');
    expect(combined).not.toContain('\n');
    expect(combined).toContain('Parsing source files (3/10)...');
    expect(stream.chunks[stream.chunks.length - 1]).toBe('\r\x1b[2K');

    const failStream = createMockStream({ isTTY: true, columns: 60 });
    await expect(
      withTerminalProgress(
        {
          stream: failStream,
          env: { NO_COLOR: '1' },
          platform: 'linux',
          spinnerIntervalMs: 0,
          registerSignals: false,
        },
        async (onProgress) => {
          onProgress({
            type: 'stage-start',
            stage: 'rule-evaluation',
            message: 'Evaluating',
          });
          throw new Error('boom');
        },
      ),
    ).rejects.toThrow('boom');

    const failOutput = failStream.chunks.join('');
    expect(failOutput).toContain('Evaluating architecture rules...');
    expect(failOutput).not.toContain('\x1b[');
    expect(failOutput).not.toContain('\n');
    expect(failStream.chunks[failStream.chunks.length - 1]).toMatch(/^\r +\r$/);
  });

  it('formats aligned human-readable report sections cleanly', () => {
    const text = formatHumanReport(
      'Architecture Check',
      [
        {
          title: 'Workspace',
          rows: [
            ['Files analyzed', 12],
            ['Dependencies', 20],
          ],
        },
        {
          title: 'Architecture',
          rows: [['Violations', 0]],
        },
      ],
      ['Everything looks good.'],
    );
    expect(text).toContain('ArchWeave · Architecture Check');
    expect(text).toContain('Files analyzed:');
    expect(text).toContain('Hint: Everything looks good.');
  });
});
