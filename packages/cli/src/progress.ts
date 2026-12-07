import type {
  AnalysisProgressCallback,
  AnalysisProgressEvent,
  AnalysisStage,
} from '@archweave/core';

export interface ProgressStream {
  readonly isTTY?: boolean;
  readonly columns?: number;
  write(chunk: string): boolean;
}

export interface TerminalProgressOptions {
  readonly stream?: ProgressStream;
  readonly json?: boolean;
  readonly noProgress?: boolean;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  readonly spinnerIntervalMs?: number;
  readonly registerSignals?: boolean;
}

const STAGE_LABELS: Readonly<Record<AnalysisStage, string>> = {
  'input-tracking': 'Inspecting workspace inputs',
  'cache-verification': 'Verifying persistent cache',
  'workspace-discovery': 'Discovering workspace',
  'source-parsing': 'Parsing source files',
  'dependency-resolution': 'Resolving dependencies',
  'graph-construction': 'Building dependency graph',
  'architecture-classification': 'Classifying architecture',
  'rule-evaluation': 'Evaluating architecture rules',
  'freshness-verification': 'Verifying freshness',
  'snapshot-publication': 'Updating persistent cache',
};

const ASCII_FRAMES = ['|', '/', '-', '\\'] as const;
const UNICODE_FRAMES = [
  '⠋',
  '⠙',
  '⠹',
  '⠸',
  '⠼',
  '⠴',
  '⠦',
  '⠧',
  '⠇',
  '⠏',
] as const;

function isCiEnvironment(
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  const ci = env.CI?.trim().toLowerCase();
  return Boolean(ci && ci !== '0' && ci !== 'false');
}

function isNoColor(env: Readonly<Record<string, string | undefined>>): boolean {
  return (
    (env.NO_COLOR !== undefined && env.NO_COLOR !== '') ||
    env.FORCE_COLOR === '0'
  );
}

function supportsUnicodeSpinner(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): boolean {
  if (platform !== 'win32') return env.TERM !== 'linux';
  return Boolean(env.WT_SESSION || env.TERM_PROGRAM);
}

export function shouldEnableTerminalProgress(options: {
  readonly isTTY?: boolean;
  readonly json?: boolean;
  readonly noProgress?: boolean;
  readonly env?: Readonly<Record<string, string | undefined>>;
}): boolean {
  if (options.json || options.noProgress || !options.isTTY) return false;
  const env = options.env ?? process.env;
  if (isCiEnvironment(env)) return false;
  if (env.TERM?.trim().toLowerCase() === 'dumb') return false;
  return true;
}

export class TerminalProgressRenderer {
  readonly enabled: boolean;
  readonly #stream: ProgressStream;
  readonly #supportsAnsi: boolean;
  readonly #useColor: boolean;
  readonly #frames: readonly string[];
  readonly #spinnerIntervalMs: number;
  readonly #registerSignals: boolean;
  #frameIndex = 0;
  #currentStage?: AnalysisStage;
  #detail?: string;
  #lastWidth = 0;
  #rendered = false;
  #disposed = false;
  #timer?: ReturnType<typeof setInterval>;
  #onSigint?: () => void;
  #onSigterm?: () => void;

  constructor(options: TerminalProgressOptions = {}) {
    const stream = options.stream ?? process.stderr;
    const env = options.env ?? process.env;
    const platform = options.platform ?? process.platform;
    this.#stream = stream;
    this.enabled = shouldEnableTerminalProgress({
      isTTY: stream.isTTY,
      json: options.json,
      noProgress: options.noProgress,
      env,
    });
    const noColor = isNoColor(env);
    this.#supportsAnsi =
      Boolean(stream.isTTY) && env.TERM?.trim().toLowerCase() !== 'dumb';
    this.#useColor = this.#supportsAnsi && !noColor;
    this.#frames = supportsUnicodeSpinner(env, platform)
      ? UNICODE_FRAMES
      : ASCII_FRAMES;
    this.#spinnerIntervalMs = options.spinnerIntervalMs ?? 90;
    this.#registerSignals = options.registerSignals !== false;
  }

  readonly onProgress: AnalysisProgressCallback = (event) => {
    if (!this.enabled || this.#disposed) return;
    this.handleEvent(event);
  };

  start(initialMessage = 'Analyzing workspace'): void {
    if (!this.enabled || this.#disposed) return;
    this.#detail = undefined;
    this.attachSignals();
    this.startTimer();
    this.renderText(initialMessage);
  }

  handleEvent(event: AnalysisProgressEvent): void {
    if (!this.enabled || this.#disposed) return;
    this.attachSignals();
    this.startTimer();
    this.#currentStage = event.stage;
    if (event.type === 'stage-start') {
      this.#detail = undefined;
    } else if (event.type === 'progress') {
      if (event.completed !== undefined && event.total !== undefined) {
        this.#detail = `(${event.completed}/${event.total})`;
      } else if (event.message) {
        this.#detail = event.message;
      }
    } else if (event.type === 'stage-complete') {
      this.#detail = undefined;
    }
    this.#frameIndex = (this.#frameIndex + 1) % this.#frames.length;
    this.renderCurrent();
  }

  stop(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.stopTimer();
    this.detachSignals();
    this.clearLine();
  }

  private renderCurrent(): void {
    const base = this.#currentStage
      ? STAGE_LABELS[this.#currentStage]
      : 'Analyzing workspace';
    const text = this.#detail ? `${base} ${this.#detail}...` : `${base}...`;
    this.renderText(text);
  }

  private renderText(text: string): void {
    const maxColumns = Math.max(20, (this.#stream.columns ?? 80) - 1);
    const frame = this.#frames[this.#frameIndex] ?? '-';
    const plain = `${frame} ${text}`.slice(0, maxColumns);
    const styled = this.#useColor
      ? `\x1b[36m${frame}\x1b[0m ${text.slice(0, Math.max(1, maxColumns - 2))}`
      : plain;
    if (this.#supportsAnsi && this.#useColor) {
      this.#stream.write(`\r\x1b[2K${styled}`);
    } else {
      const padding = ' '.repeat(Math.max(0, this.#lastWidth - plain.length));
      this.#stream.write(`\r${plain}${padding}`);
    }
    this.#lastWidth = plain.length;
    this.#rendered = true;
  }

  private clearLine(): void {
    if (!this.#rendered) return;
    if (this.#supportsAnsi && this.#useColor) {
      this.#stream.write('\r\x1b[2K');
    } else {
      this.#stream.write(`\r${' '.repeat(this.#lastWidth)}\r`);
    }
    this.#lastWidth = 0;
    this.#rendered = false;
  }

  private startTimer(): void {
    if (this.#timer || this.#spinnerIntervalMs <= 0) return;
    this.#timer = setInterval(() => {
      if (!this.enabled || this.#disposed) return;
      this.#frameIndex = (this.#frameIndex + 1) % this.#frames.length;
      this.renderCurrent();
    }, this.#spinnerIntervalMs);
    this.#timer.unref?.();
  }

  private stopTimer(): void {
    if (!this.#timer) return;
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  private attachSignals(): void {
    if (!this.#registerSignals || this.#onSigint) return;
    this.#onSigint = () => {
      this.stop();
      process.exit(130);
    };
    this.#onSigterm = () => {
      this.stop();
      process.exit(143);
    };
    process.once('SIGINT', this.#onSigint);
    process.once('SIGTERM', this.#onSigterm);
  }

  private detachSignals(): void {
    if (this.#onSigint) {
      process.off('SIGINT', this.#onSigint);
      this.#onSigint = undefined;
    }
    if (this.#onSigterm) {
      process.off('SIGTERM', this.#onSigterm);
      this.#onSigterm = undefined;
    }
  }
}

export async function withTerminalProgress<T>(
  options: TerminalProgressOptions,
  action: (onProgress: AnalysisProgressCallback) => Promise<T>,
  initialMessage?: string,
): Promise<T> {
  const renderer = new TerminalProgressRenderer(options);
  renderer.start(initialMessage);
  try {
    return await action(renderer.onProgress);
  } finally {
    renderer.stop();
  }
}
