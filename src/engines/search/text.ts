/**
 * Polish text folding — exact mirror of etl/common.py::fold_polish so that
 * client-side queries route to the same shards and match the same `nf` tokens.
 */

const PRE_FOLD: Record<string, string> = {
  ł: 'l',
  Ł: 'L',
  ß: 'ss',
  æ: 'ae',
  Æ: 'AE',
  œ: 'oe',
  Œ: 'OE',
  ø: 'o',
  Ø: 'O',
};

const PRE_FOLD_RE = /[łŁßæÆœŒøØ]/g;
const COMBINING_RE = /\p{Mn}/gu;
const NON_ALNUM_RE = /[^a-z0-9]+/g;

export function foldPolish(input: string): string {
  if (!input) return '';
  let s = input.replace(PRE_FOLD_RE, (ch) => PRE_FOLD[ch] ?? ch);
  s = s.normalize('NFKD').replace(COMBINING_RE, '');
  s = s.toLowerCase();
  return s.replace(NON_ALNUM_RE, ' ').trim();
}

export const POLISH_SEARCH_STOPWORDS: ReadonlySet<string> = new Set([
  'z', 'w', 'i', 'o', 'u', 'a', 'na', 'do', 'ze', 'od', 'po', 'bez',
]);

export function tokenize(folded: string): string[] {
  return folded ? folded.split(' ').filter(Boolean) : [];
}

/** Damerau-Levenshtein (optimal string alignment) distance with early exit. */
export function editDistance(a: string, b: string, max = 3): number {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > max) return max + 1;
  if (la === 0) return lb;
  if (lb === 0) return la;
  let prevPrev = new Array<number>(lb + 1).fill(0);
  let prev = new Array<number>(lb + 1);
  let cur = new Array<number>(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;
  for (let i = 1; i <= la; i++) {
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= lb; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        v = Math.min(v, prevPrev[j - 2] + 1);
      }
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    const tmp = prevPrev;
    prevPrev = prev;
    prev = cur;
    cur = tmp;
  }
  return prev[lb];
}
