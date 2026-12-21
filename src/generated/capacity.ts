/** Both faces share one format, identified by the capacity of a single side. */
export function cassetteFormat(ms: number): 'C30' | 'C60' | 'C90' | undefined {
  switch (ms) {
    case 900_000: return 'C30';
    case 1_800_000: return 'C60';
    case 2_700_000: return 'C90';
    default: return undefined;
  }
}
