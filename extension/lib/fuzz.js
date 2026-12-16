// rapidfuzz-style string similarity: ratio, partial_ratio, token_sort_ratio, token_set_ratio (0–100).

function lcs(a, b) {
  if (!a.length || !b.length) return 0;
  let prev = new Uint16Array(b.length + 1);
  let cur = new Uint16Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j++) {
      cur[j] = ca === b.charCodeAt(j - 1) ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}

export function ratio(a, b) {
  if (!a.length && !b.length) return 100;
  return (200 * lcs(a, b)) / (a.length + b.length);
}

export function partialRatio(a, b) {
  let [s, l] = a.length <= b.length ? [a, b] : [b, a];
  if (!s.length) return l.length ? 0 : 100;
  let best = 0;
  const consider = (w) => {
    const r = ratio(s, w);
    if (r > best) best = r;
  };
  for (let i = 1; i < s.length && best < 100; i++) consider(l.slice(0, i));
  for (let i = 0; i + s.length <= l.length && best < 100; i++) consider(l.slice(i, i + s.length));
  for (let i = l.length - s.length + 1; i < l.length && best < 100; i++) consider(l.slice(Math.max(0, i)));
  return best;
}

const tokens = (s) => s.split(/\s+/).filter(Boolean);

export function tokenSortRatio(a, b) {
  return ratio(tokens(a).sort().join(" "), tokens(b).sort().join(" "));
}

export function tokenSetRatio(a, b) {
  const A = new Set(tokens(a));
  const B = new Set(tokens(b));
  if (!A.size || !B.size) return 0;
  const sect = [...A].filter((t) => B.has(t)).sort().join(" ");
  const ab = [...A].filter((t) => !B.has(t)).sort().join(" ");
  const ba = [...B].filter((t) => !A.has(t)).sort().join(" ");
  if (sect && (!ab || !ba)) return 100;
  const sab = sect ? `${sect} ${ab}`.trim() : ab;
  const sba = sect ? `${sect} ${ba}`.trim() : ba;
  let best = ratio(sab, sba);
  if (sect) best = Math.max(best, ratio(sect, sab), ratio(sect, sba));
  return best;
}
