/** 8x8 Bayer matrix, values 0..63. */
const BAYER_8 = [
  0, 48, 12, 60, 3, 51, 15, 63, 32, 16, 44, 28, 35, 19, 47, 31, 8, 56, 4, 52, 11, 59, 7, 55, 40, 24,
  36, 20, 43, 27, 39, 23, 2, 50, 14, 62, 1, 49, 13, 61, 34, 18, 46, 30, 33, 17, 45, 29, 10, 58, 6,
  54, 9, 57, 5, 53, 42, 26, 38, 22, 41, 25, 37, 21,
] as const

/** The ordered-dither threshold for a cell, in (0, 1). */
export function ditherThreshold(cellX: number, cellY: number): number {
  return (BAYER_8[(cellY & 7) * 8 + (cellX & 7)]! + 0.5) / 64
}
