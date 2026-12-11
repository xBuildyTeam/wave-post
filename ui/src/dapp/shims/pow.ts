// dApp build: lib/pow without mining code. Difficulty reading stays (the spam filter uses it).
export function leadingZeroBits(hex: string): number {
  let n = 0;
  for (const ch of hex) { const v = parseInt(ch, 16); if (v === 0) { n += 4; continue; } n += Math.clz32(v) - 28; break; }
  return n;
}
export const difficultyOf = (e: { id: string }): number => leadingZeroBits(e.id);
export const stamp = (): never => { throw new Error("Wave signs and mines in the dApp"); };
