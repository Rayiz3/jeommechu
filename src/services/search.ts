import { disassemble, getChoseong } from "es-hangul";

/** Names that differ only in case or spaces are the same place. */
export function nameKey(s: string): string {
  return s.toLowerCase().replace(/\s+/g, "");
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length]!;
}

const CHOSEONG_ONLY = /^[ㄱ-ㅎ]+$/;

/**
 * Scores how well a Korean or Latin query matches a name (0 = no match).
 * Handles substrings, initial consonants ("ㄱㅂ" for 국밥) and small typos ("국빱").
 */
export function matchScore(query: string, name: string): number {
  const q = nameKey(query);
  const n = nameKey(name);
  if (!q) return 0;
  if (q === n) return 100;
  if (n.startsWith(q)) return 85;
  if (n.includes(q)) return 70;
  if (CHOSEONG_ONLY.test(q) && getChoseong(n).includes(q)) return 60;
  const qj = disassemble(q);
  const nj = disassemble(n);
  if (nj.includes(qj)) return 55;
  if (qj.length >= 3) {
    // compare against the best window of the same length for typo tolerance
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i + qj.length <= nj.length; i++) {
      best = Math.min(best, levenshtein(qj, nj.slice(i, i + qj.length)));
    }
    if (nj.length < qj.length) best = levenshtein(qj, nj);
    const similarity = 1 - best / qj.length;
    if (similarity >= 0.75) return Math.round(40 * similarity);
  }
  return 0;
}
