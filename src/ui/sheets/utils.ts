export function parseFlexNum(s: string): number {
  const cleaned = s.replace(/[\s\u00A0]+/g, '').replace(',', '.');
  const m = cleaned.match(/\d+(?:\.\d+)?/);
  return m ? parseFloat(m[0]) : Number.NaN;
}
