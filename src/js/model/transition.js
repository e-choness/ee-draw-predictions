// Copyright 2026 Beili (Echo) Yin
// SPDX-License-Identifier: Apache-2.0

// The rescoring of November 3, 2026, reverse-calculated from IRCC's own counts: its last count under the old rules
// and every count under the new ones. The pool before is carried to the date of each count after (the rounds held in
// between taken out, the usual arrivals added), and the points gained are fitted so that pool, rescored, adds up to
// IRCC's counts after, band by band. What the fit can't explain in the latest count is kept as a ratio per band, so
// the projections start from a pool that matches IRCC's latest count exactly. Pure: plain arrays in, plain arrays out.
import * as M from './eem.js';

const N = 1201, DAY = 864e5;
const ms = (d) => Date.parse(d + 'T00:00:00Z');
const TOP = M.BANDS.length - 1; // 601–1200: nominees, plus anyone the new points lift past 600
const BAND = new Int8Array(N);
M.BANDS.forEach(([, , lo, hi], b) => { for (let s = lo; s <= hi; s++) BAND[s] = b; });
const sumOf = (a, lo = 0, hi = N - 1) => { let v = 0; for (let s = lo; s <= hi; s++) v += a[s]; return v; };
const bandsOf = (a) => { const o = new Float64Array(M.BANDS.length); for (let s = 0; s < N; s++) o[BAND[s]] += a[s]; return o; };

/** Old scores where the high-wage share is fitted; it is linear between them and flat beyond. */
export const KNOTS = [350, 400, 450, 500, 550];
/** The high-wage share at every old score from its values at the knots. */
export const curve = (levels) => {
  const a = new Float64Array(N);
  for (let s = 0; s < N; s++) {
    let v;
    if (s <= KNOTS[0]) v = levels[0];
    else if (s >= KNOTS[KNOTS.length - 1]) v = levels[levels.length - 1];
    else { let j = 0; while (s > KNOTS[j + 1]) j++; v = levels[j] + ((s - KNOTS[j]) / (KNOTS[j + 1] - KNOTS[j])) * (levels[j + 1] - levels[j]); }
    a[s] = Math.max(0, Math.min(1, v));
  }
  return a;
};

// coordinate descent within bounds, halving the step when no move helps
const descend = (x0, lo, hi, loss) => {
  let x = [...x0], e = loss(x), step = 0.2;
  while (step > 5e-4) {
    let moved = false;
    for (let i = 0; i < x.length; i++) for (const dir of [1, -1]) {
      const y = [...x]; y[i] = Math.max(lo[i], Math.min(hi[i], y[i] + dir * step * (hi[i] - lo[i])));
      const ey = loss(y);
      if (ey < e) { x = y; e = ey; moved = true; }
    }
    if (!moved) step /= 2;
  }
  return { x, e };
};

/**
 * The rescoring reverse-calculated from IRCC's last count before November 3 and every count after it, matched to
 * the latest, or null until there is one after. draws: every round, labelled (toDraws); snaps: IRCC's counts
 * (snapshots); types: drawTypes; comp: the pool composition rows.
 */
export function transition(draws, snaps, types, comp) {
  const pool = comp.find((r) => r.key === 'pool'), byKey = new Map(types.map((t) => [t.key, t])), cec = byKey.get('cec');
  const before = [...snaps].reverse().find((s) => !s.newRules);
  if (!pool || !cec || !cec.base || !before || !snaps.some((s) => s.newRules)) return null;
  const asc = [...draws].sort((a, b) => a.drawDate.localeCompare(b.drawDate) || a.drawNumber - b.drawNumber);
  // rounds after a count and before the next: a round on a count's date comes after that count
  const between = (a, b) => asc.filter((r) => r.drawDate >= a && r.drawDate < b);

  // a type's invitations per day over up to six gaps before its round i, as drawTypes measures it: only rounds
  // before it, so a round IRCC holds later never changes what this calculation finds
  const rateAt = (h, i) => {
    const w = h.slice(Math.max(0, i - 7), i);
    if (w.length < 2) return w.length ? w[0].size / 14 : 0;
    return w.slice(1).reduce((v, x) => v + x.size, 0) / Math.max(7, (ms(w[w.length - 1].date) - ms(w[0].date)) / DAY);
  };
  // the profiles a round invited, by old score: its type's eligible profiles at or above its cut-off, scaled to its
  // size. Provincial Nominee rounds invite nominees (601+); types without a pool share, from the whole pool.
  const invited = (d, r) => {
    const t = byKey.get(r.key), el = new Float64Array(N);
    if (r.key === 'pnp') for (let s = 601; s < N; s++) el[s] = d[s];
    else if (t && t.eligibleShare != null) {
      const i = t.history.findIndex((x) => x.drawNumber === r.drawNumber), prev = i > 0 ? t.history[i - 1] : null;
      if (prev) el.set(M.eligible(d, t.eligibleShare, prev.crs, (rateAt(t.history, i) * (ms(r.drawDate) - ms(prev.date))) / DAY));
      else el.set(d);
    } else el.set(d);
    for (let s = 0; s < Math.min(N, r.drawCRS); s++) el[s] = 0;
    const tot = sumOf(el), k = tot > 0 ? Math.min(1, r.drawSize / tot) : 0;
    for (let s = 0; s < N; s++) el[s] *= k;
    return el;
  };

  // 1. The usual drift of each band, per day: its change between IRCC's old-rules counts over the seven months
  // before the change, with the profiles each round invited added back. It is what arrives, net of what leaves.
  const counts = snaps.filter((s) => !s.newRules), since = ms(before.asOf) - 210 * DAY;
  const drift = new Float64Array(M.BANDS.length);
  let span = 0;
  for (let i = 1; i < counts.length; i++) {
    const a = counts[i - 1], b = counts[i];
    if (ms(a.asOf) < since) continue;
    const d = M.density(a), inv = new Float64Array(N);
    between(a.asOf, b.asOf).forEach((r) => invited(d, r).forEach((v, s) => { inv[s] += v; }));
    const ib = bandsOf(inv);
    M.BANDS.forEach(([f], k) => { drift[k] += b[f] - a[f] + ib[k]; });
    span += (ms(b.asOf) - ms(a.asOf)) / DAY;
  }
  if (!span) return null;
  for (let k = 0; k < drift.length; k++) drift[k] /= span;

  // 2. The count before, carried to the date of each count under the new rules, still on old scores: the rounds
  // under the old rules held in between take out who they invited, and each band drifts as usual, spread like the
  // band itself. Rounds under the new rules invite on new scores, so they are taken out after the rescoring (step 3);
  // until then the pool carried still holds who they invited.
  const d0 = M.density(before), b0 = bandsOf(d0), c0 = cec.base.crs;
  const carry = (snap) => {
    const days = (ms(snap.asOf) - ms(before.asOf)) / DAY, d = Float64Array.from(d0), rounds = between(before.asOf, snap.asOf);
    const held = rounds.filter((r) => r.drawDate >= M.RULES && r.key !== 'pnp'), heldSize = held.reduce((v, r) => v + r.drawSize, 0);
    let removed = 0;
    rounds.filter((r) => !held.includes(r)).forEach((r) => { const inv = invited(d, r); for (let s = 0; s < N; s++) { removed += Math.min(d[s], inv[s]); d[s] = Math.max(0, d[s] - inv[s]); } });
    for (let s = 0; s < N; s++) { const k = BAND[s]; if (b0[k] > 0) d[s] = Math.max(0, d[s] + (drift[k] * days * d0[s]) / b0[k]); }
    // Nominees: a Provincial Nominee round invites nearly every nominee in the pool, so one held within three days
    // of the count says how many of its 601+ were nominees. The rest of 601+ are profiles the new points lifted past 600.
    const pnp = asc.find((r) => r.key === 'pnp' && r.drawDate >= snap.asOf && ms(r.drawDate) - ms(snap.asOf) <= 3 * DAY);
    const nomCarried = sumOf(d, 601), nominees = pnp ? Math.min(snap.dd1, pnp.drawSize) : nomCarried;
    for (let s = 601; s < N; s++) d[s] = nomCarried > 0 ? (d[s] * nominees) / nomCarried : nominees / 600;
    // the arrivals the usual drift doesn't account for (more than usual came in around the change), spread like the
    // pool, so that once the rounds under the new rules take out who they invited it holds every profile IRCC counted
    const below = sumOf(d, 0, 600), extra = snap.total - nominees - below + heldSize;
    for (let s = 0; s <= 600; s++) d[s] = Math.max(0, d[s] + (extra * d[s]) / below);
    return {
      snap, days, d, held, heldSize, removed: removed + heldSize, extra, nominees, pnp,
      nonNominees: pnp ? Math.max(0, snap.dd1 - nominees) : null, obs: M.BANDS.map(([f]) => snap[f] || 0),
      inflow: cec.base.rate * Math.max(0, (ms(snap.asOf) - ms(cec.base.date)) / DAY), splitFill: null, work: null, rest: null,
    };
  };
  const news = snaps.filter((s) => s.newRules).map(carry), L = news[news.length - 1];

  // who has Canadian work, at a count's date: below the last CEC cut-off under the old rules, the pool's share;
  // above it, only CEC profiles that arrived since that round, at the rate CEC rounds had been inviting them. How
  // they spread above the cut-off (the share `fill` just above it, the rest like the pool) is fitted below.
  const split = (C, fill) => {
    if (C.splitFill === fill) return;
    const work = M.eligible(C.d, pool.cwShare, c0, C.inflow, null, fill), rest = new Float64Array(N);
    for (let s = 0; s <= 600; s++) rest[s] = Math.max(0, C.d[s] - work[s]);
    for (let s = 601; s < N; s++) work[s] = 0;
    Object.assign(C, { work, rest, splitFill: fill });
  };

  // 3. Rescoring: with Canadian work, +70/+40/+20 at the high-wage share for that old score (the census split
  // between 2×, 1.5× and 1.3× occupations); without it, a high-wage job offer. Nominees stay at 601+. Then the rounds
  // under the new rules held before the count invite on new scores: a CEC round from the profiles with Canadian work,
  // any other its share of every profile, at or above its cut-off, as many as it invited. pre: the bands before they
  // do (601+: only the profiles lifted past 600); x: what each type's rounds took out, by band.
  const rescore = (C, h, jo, fill) => {
    split(C, fill);
    const { d, work, rest } = C, W = new Float64Array(N), R = new Float64Array(N);
    for (let s = 0; s <= 600; s++) {
      const w = work[s], r = rest[s];
      if (!w && !r) continue;
      W[s] += w * (1 - h[s]); R[s] += r * (1 - jo);
      [70, 40, 20].forEach((p, i) => { W[Math.min(1200, s + p)] += w * h[s] * pool.mix[i]; });
      [100, 70, 50].forEach((p, i) => { R[Math.min(1200, s + p)] += r * jo * pool.mix[i]; });
    }
    const pre = new Float64Array(M.BANDS.length);
    for (let s = 0; s < N; s++) pre[BAND[s]] += W[s] + R[s];
    const x = new Map();
    C.held.forEach((r) => {
      const t = byKey.get(r.key), cecRound = r.key === 'cec', share = cecRound ? 1 : t && t.eligibleShare != null ? t.eligibleShare : 1;
      const from = Math.max(0, Math.min(N, r.drawCRS));
      let tot = 0;
      for (let s = from; s < N; s++) tot += (W[s] + (cecRound ? 0 : R[s])) * share;
      const k = tot > 0 ? Math.min(1, r.drawSize / tot) : 0, xb = x.get(r.key) || new Float64Array(M.BANDS.length);
      for (let s = from; s < N; s++) {
        const a = W[s] * share * k, b = cecRound ? 0 : R[s] * share * k;
        W[s] -= a; R[s] -= b; xb[BAND[s]] += a + b;
      }
      x.set(r.key, xb);
    });
    const out = new Float64Array(N);
    let lifted = 0;
    for (let s = 0; s < N; s++) { out[s] = W[s] + R[s]; if (s > 600) { lifted += out[s]; out[s] += d[s]; } }
    return { bands: bandsOf(out), lifted, pre, x };
  };

  // 4. The fit: the high-wage share at each knot (never falling as scores rise: the steps up are fitted), the
  // job-offer share and how CEC arrivals spread above the cut-off, so the rescored pool adds up to every IRCC count
  // under the new rules in every band, and to the profiles past 600 that are not nominees.
  const J = KNOTS.length, levels = (x) => { let v = 0; return KNOTS.map((_, i) => (v = Math.min(1, v + x[i]))); };
  const loss = (x) => {
    const h = curve(levels(x));
    let e = 0;
    news.forEach((C) => {
      const f = rescore(C, h, x[J], x[J + 1]);
      for (let k = 0; k < TOP; k++) if (C.obs[k] > 0) e += ((f.bands[k] - C.obs[k]) / (Math.sqrt(C.obs[k]) + 0.02 * C.obs[k])) ** 2;
      if (C.nonNominees != null) e += ((f.lifted - C.nonNominees) / (Math.sqrt(C.nonNominees) + 30)) ** 2;
    });
    return e;
  };
  const x0 = [0.05, 0.1, 0.1, 0.1, 0.05, 0.02, 0], fit = descend(x0, x0.map(() => 0), [1, 1, 1, 1, 1, 0.2, 1], loss);
  const lv = levels(fit.x), hw = curve(lv), jo = fit.x[J], fill = fit.x[J + 1];
  const fits = news.map((C) => rescore(C, hw, jo, fill)), res = fits[fits.length - 1];
  let wh = 0, wt = 0;
  for (let s = 0; s <= 600; s++) { wh += L.work[s] * hw[s]; wt += L.work[s]; }

  // 5. What the fit leaves over, as a ratio per band against IRCC's latest count (past 600, the profiles that are
  // not nominees). The projections scale each type's profiles by it, so the pool they start from is IRCC's latest
  // count. A type that held rounds under the new rules before that count takes them out again as it carries its
  // profiles through them, so its ratio puts back who they invited (ratioFor).
  const toScores = (f) => { const r = new Float64Array(N); M.BANDS.forEach(([, , lo, hi], k) => { const v = f(k); for (let s = lo; s <= hi; s++) r[s] = v; }); return r; };
  const bandRatio = (k, xb) => {
    const want = k === TOP ? L.nonNominees : L.obs[k];
    return want == null || !(res.pre[k] > 0) ? 1 : (want + (xb ? xb[k] : 0)) / res.pre[k];
  };
  const ratio = toScores((k) => bandRatio(k, null)), byType = new Map();
  const ratioFor = (key) => {
    const xb = res.x.get(key);
    if (!xb) return ratio;
    if (!byType.has(key)) byType.set(key, toScores((k) => bandRatio(k, xb)));
    return byType.get(key);
  };
  const bandRows = (C, f) => M.BANDS.map(([, band, lo, hi], k) => ({ band, lo, hi, ircc: C.obs[k], fitted: Math.round(f.bands[k]) }));
  const bands = bandRows(L, res).map((b, k) => ({ ...b, ratio: bandRatio(k, null) }));

  return {
    from: before.asOf, to: L.snap.asOf, first: news[0].snap.asOf, days: L.days, d: L.d, total: L.snap.total,
    knots: KNOTS, levels: lv, hw, hwAvg: wt ? wh / wt : pool.hwShare, jo, fill,
    nominees: L.nominees, nonNominees: L.nonNominees, lifted: res.lifted, pnpDraw: L.pnp ? L.pnp.drawNumber : null,
    removed: L.removed, held: L.held.map((r) => r.drawNumber), heldSize: L.heldSize,
    driftPerDay: drift.reduce((v, x) => v + x, 0), extra: L.extra, bands, ratio, ratioFor, loss: fit.e,
    // every count under the new rules against its reconstruction, oldest first
    counts: news.map((C, i) => ({ asOf: C.snap.asOf, total: C.snap.total, nonNominees: C.nonNominees, lifted: fits[i].lifted, bands: bandRows(C, fits[i]) })),
  };
}
