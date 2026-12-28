/**
 * Bounded byte-aware in-memory LRU cache.
 * Keeps Safari iOS PWA RAM well below Apple's Jetsam ceiling (hard cap <= 15 MB total).
 */

export interface LruEntry<V> {
  value: V;
  bytes: number;
}

export class BoundedLruCache<V> {
  private readonly map = new Map<string, LruEntry<V>>();
  private totalBytes = 0;
  public hits = 0;
  public misses = 0;
  public evictions = 0;

  constructor(
    private readonly maxItems: number,
    private readonly maxBytes: number,
  ) {}

  get(key: string): V | undefined {
    const entry = this.map.get(key);
    if (!entry) {
      this.misses++;
      return undefined;
    }
    this.hits++;
    // refresh recency
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  set(key: string, value: V, bytes: number): void {
    const size = Math.max(0, bytes);
    const existing = this.map.get(key);
    if (existing) {
      this.totalBytes -= existing.bytes;
      this.map.delete(key);
    }
    this.map.set(key, { value, bytes: size });
    this.totalBytes += size;
    this.evictIfNeeded();
  }

  delete(key: string): void {
    const existing = this.map.get(key);
    if (existing) {
      this.totalBytes -= existing.bytes;
      this.map.delete(key);
    }
  }

  clear(): void {
    this.map.clear();
    this.totalBytes = 0;
  }

  get size(): number {
    return this.map.size;
  }

  get bytes(): number {
    return this.totalBytes;
  }

  keys(): string[] {
    return [...this.map.keys()];
  }

  private evictIfNeeded(): void {
    while (this.map.size > this.maxItems || (this.totalBytes > this.maxBytes && this.map.size > 1)) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.map.get(oldestKey);
      if (oldest) this.totalBytes -= oldest.bytes;
      this.map.delete(oldestKey);
      this.evictions++;
    }
  }
}
