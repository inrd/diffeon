/**
 * Keeps at most `capacity` entries. When the cache holds more than
 * capacity entries, the oldest go first.
 */
export class Cache<T> {
  private entries = new Map<string, T>();

  constructor(private capacity: number) {}

  set(key: string, value: T): void {
    this.entries.set(key, value);
    // Evict until we are back under capacity.
    while (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next().value as string;
      this.entries.delete(oldest);
    }
  }

  describe(): string {
    return `Cache of ${this.entries.size} (capacity ${this.capacity})`;
  }
}
