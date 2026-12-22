import type { OcrLine } from '../src/ssroles/parse.js';

const line = (text: string, x0: number, y0: number, x1: number, y1: number): OcrLine => ({ text, x0, y0, x1, y1, confidence: 95 });

/**
 * What the real reader sees on the guide's example card (assets/ss-roles-example.png), for tests that can't wait for it. The positions
 * matter: the emblem is looked for above the clan's name. test/ssroles-rank.test.ts reads the same card for real.
 */
export const exampleCard: OcrLine[] = [
  line('ACCOLADES', 300, 14, 433, 34),
  line('Ten Year Supporter', 273, 200, 459, 220),
  line('LEGENDARY 3', 291, 457, 442, 474),
  line('2692721', 321, 501, 413, 517),
  line('NEXT RANK: LEGENDARY 4 IN 147 279', 159, 546, 574, 563),
  line('The Rats Den 69#043', 227, 775, 504, 800),
  line('GHOST CLAN RANK 10', 257, 812, 476, 827),
  line('STALKER', 317, 1009, 415, 1026),
];
