/**
 * A small LRU cache for per-file data so a large repository keeps only the
 * current working set in memory.
 */
export class RecentFiles<Key, Value> {
  private readonly entries = new Map<Key, Value>();

  constructor(
    private readonly limit: number,
    private readonly onEvict?: (value: Value) => void,
  ) {}

  get(key: Key): Value | undefined {
    const existing = this.entries.get(key);
    if (existing !== undefined) {
      this.entries.delete(key);
      this.entries.set(key, existing);
    }
    return existing;
  }

  set(key: Key, value: Value): void {
    if (this.entries.has(key)) {
      this.entries.delete(key);
      this.entries.set(key, value);
      return;
    }
    if (this.limit <= 0) {
      return;
    }
    while (this.entries.size >= this.limit) {
      const oldest = this.entries.entries().next().value;
      if (oldest === undefined) {
        break;
      }
      this.entries.delete(oldest[0]);
      this.onEvict?.(oldest[1]);
    }
    this.entries.set(key, value);
  }
}
