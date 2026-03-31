// ══════════════════════════════════════════════════════════════════════════
// SOVEREIGN OS v9.0.0 — Bloom Filter (Node.js, no browser deps)
// ══════════════════════════════════════════════════════════════════════════

import { CONFIG } from '../core/config.js';

export class BloomFilter {
  constructor(size = CONFIG.bloomSize, hashCount = CONFIG.bloomHashCount) {
    this.size = size;
    this.hashCount = hashCount;
    this.bits = new Uint8Array(Math.ceil(size / 8));
  }

  _hashes(str) {
    const hashes = [];
    let h1 = 0x811c9dc5, h2 = 0x01000193;
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ c, 0x811c9dc5) >>> 0;
    }
    for (let i = 0; i < this.hashCount; i++) {
      hashes.push((h1 + i * h2) % this.size);
    }
    return hashes;
  }

  add(str) {
    for (const h of this._hashes(str)) {
      this.bits[h >>> 3] |= 1 << (h & 7);
    }
  }

  has(str) {
    return this._hashes(str).every(h => (this.bits[h >>> 3] & (1 << (h & 7))) !== 0);
  }

  reset() {
    this.bits.fill(0);
  }

  // Rotate: clear oldest half to reduce false positives over time
  rotate() {
    const half = Math.floor(this.bits.length / 2);
    this.bits.copyWithin(0, half);
    this.bits.fill(0, half);
  }
}

export const bloomFilter = new BloomFilter();
