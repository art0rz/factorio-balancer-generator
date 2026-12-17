/**
 * Prepares values one at a time, and shows each when it is ready. Values that were replaced by a
 * newer one while they waited are skipped.
 */
export class Feed<T, Prepared> {
  private readonly prepare: (value: T) => Promise<Prepared>;
  private readonly show: (value: T, prepared: Prepared) => void;
  private waiting: T | null = null;
  private work: Promise<void> | null = null;

  constructor(prepare: Feed<T, Prepared>['prepare'], show: Feed<T, Prepared>['show']) {
    this.prepare = prepare;
    this.show = show;
  }

  push(value: T): void {
    this.waiting = value;
    this.work ??= this.run();
    // The caller gets the error from `finished`.
    this.work.catch(() => {});
  }

  /** Resolves when the newest value is shown. */
  async finished(): Promise<void> {
    await this.work;
  }

  private async run(): Promise<void> {
    while (this.waiting !== null) {
      const value = this.waiting;
      this.waiting = null;
      this.show(value, await this.prepare(value));
    }
    this.work = null;
  }
}
