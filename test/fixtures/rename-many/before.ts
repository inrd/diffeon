export class Counter {
  private count = 0;

  increment(): void {
    this.count += 1;
  }

  reset(): void {
    this.count = 0;
  }

  get value(): number {
    return this.count;
  }

  toString(): string {
    return `Counter(${this.count})`;
  }
}

export function total(counters: Counter[]): number {
  return counters.reduce((sum, c) => sum + c.value, 0);
}
