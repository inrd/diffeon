export class Counter {
  private tally = 0;

  increment(): void {
    this.tally += 1;
  }

  reset(): void {
    this.tally = 0;
  }

  get value(): number {
    return this.tally;
  }

  toString(): string {
    return `Counter(${this.tally})`;
  }
}

export function total(tallyers: Counter[]): number {
  return tallyers.reduce((sum, c) => sum + c.value, 0);
}
