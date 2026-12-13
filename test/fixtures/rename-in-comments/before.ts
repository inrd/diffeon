/**
 * Keeps at most `limit` entries. When the cache holds more than
 * limit entries, the oldest go first.
 */
export class Cache<T> {
  private entries = new Map<string, T>();

  constructor(private limit: number) {}

  set(key: string, value: T): void {
    this.entries.set(key, value);
    // Evict until we are back under limit.
    while (this.entries.size > this.limit) {
      const oldest = this.entries.keys().next().value as string;
      this.entries.delete(oldest);
    }
  }

  describe(): string {
    return `Cache of ${this.entries.size} (limit ${this.limit})`;
  }
}
