/** Optional, caller-owned wall-clock measurements. Nested stages overlap. */
export class TimingCollector {
  readonly #values: Record<string, number> = {};

  measure<T>(stage: string, action: () => T): T {
    const start = performance.now();
    try {
      return action();
    } finally {
      this.add(stage, performance.now() - start);
    }
  }

  add(stage: string, milliseconds: number): void {
    this.#values[stage] = (this.#values[stage] ?? 0) + milliseconds;
  }

  snapshot(): Readonly<Record<string, number>> {
    return { ...this.#values };
  }

  reset(): void {
    for (const key of Object.keys(this.#values)) delete this.#values[key];
  }
}
