/**
 * 可复现的伪随机数：相同的种子字符串总是得到相同的随机序列。
 * 用于台账生成，保证误删后按原参数重建能得到一模一样的结果。
 */

function hashSeed(seed: string): number {
  // FNV-1a 32 位
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** 返回 [0, 1) 区间的随机数生成器（mulberry32） */
export function createSeededRandom(seed: string): () => number {
  let state = hashSeed(seed);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
