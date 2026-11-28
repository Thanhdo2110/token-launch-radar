// The radar's fitted value model.
//
// The snapshot's live-token protocols are the training set: each records a market cap, so the market
// has already priced it. The model prices a launch as a multiple of TVL — the board's own quantity —
// and learns that multiple from the protocols that already trade at or above the watchlist floor, the
// comparable universe. Every candidate term (seven-day growth, category, launch odds, age) is fitted,
// then kept only when it lowers the error on held-out folds the fit never saw; what the folds refuse,
// the model does not use. No protocol name is ever special-cased.
//
// The board's band is conformal in the plainest sense: every lesson is scored by a fit that never saw
// it (leave-one-out under the kept term set), and the 90th percentile of those out-of-fold residuals
// is the band every implied value carries.

import { MODEL, type Snapshot, type SnapshotProtocol } from './model.ts';
import { fitOdds, oddsFor, type Odds } from './odds.ts';

/** The winsorized target: a launch is priced between e^-3 and e^1.5 of TVL; beyond that the record is a legacy artifact, not a launch. */
const Y_LOW = -3;
const Y_HIGH = 1.5;

/** One training row: the market has priced this protocol, so it teaches the model. */
interface Lesson {
  slug: string;
  category: string;
  growth: number;
  ageYears: number;
  /** The peers' launch odds for this protocol, from the odds model, as a candidate value term. */
  odds: number;
  target: number;
}

/** The term switches one fit runs with. */
interface Flags {
  growth: boolean;
  age: boolean;
  odds: boolean;
}

/** The fit the board is ranked by: its terms, the numbers, and what the held-out folds said. */
export interface Fit {
  /** Whether each candidate term survived its held-out test. */
  kept: { tvl: boolean; growth: boolean; category: boolean; age: boolean; odds: boolean };
  /** The fit's intercept (the universe's base log multiple) and the slopes the kept terms earned. */
  coefs: { intercept: number; growth: number; ageYears: number; odds: number };
  /** The per-category offsets, shrunk toward zero when a category has few live rows. */
  offsets: Record<string, number>;
  /** The median multiple the comparable universe prices a launch at. */
  globalMultiple: number;
  /** The held-out RMSE of each candidate, in log points (e^rmse is the typical factor of error). */
  rmse: { global: number; withGrowth: number; withGrowthAndCategory: number; withOdds: number; withAge: number };
  /** The folds the validation ran over, and how many live protocols taught the model. */
  folds: number;
  lessons: number;
  categories: number;
  /** The median age the fit uses when a protocol's listing day is unknown. */
  medianAgeYears: number;
  /** The 90th percentile of |out-of-fold residual|, in log points: the band every implied value carries. */
  band90: number;
  /** The odds model the lessons were scored with, so the page can recompute the same numbers. */
  oddsModel: Odds;
}

const DAY_MS = 86_400_000;

/** Clamp a seven-day change into the band the fit is fit on, the same band the page states. */
export const clampedGrowth = (change7d: number | null): number =>
  Math.min(MODEL.growth_cap, Math.max(MODEL.growth_floor, change7d ?? 0));

function median(list: number[]): number {
  if (list.length === 0) return 0;
  const s = list.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** The lessons: the market-priced protocols of the comparable universe, at or above the watchlist floor. */
export function lessonsOf(snapshot: Snapshot, oddsModel: Odds): Lesson[] {
  const asOf = Date.parse(`${snapshot.as_of}T00:00:00Z`);
  const out: Lesson[] = [];
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd < snapshot.floor_usd) continue;
    if (p.category === null) continue;
    const listed = p.listed_at === null ? null : Date.parse(`${p.listed_at}T00:00:00Z`);
    const ageYears = listed !== null && Number.isFinite(listed) ? Math.max(0, (asOf - listed) / DAY_MS) / 365.25 : NaN;
    const ratio = p.mcap_usd / p.tvl_usd;
    if (ratio <= 0) continue;
    out.push({
      slug: p.slug,
      category: p.category,
      growth: clampedGrowth(p.change_7d) / 100,
      ageYears,
      odds: oddsFor(p, asOf, oddsModel),
      target: Math.min(Y_HIGH, Math.max(Y_LOW, Math.log(ratio))),
    });
  }
  return out;
}

/** The mean of the kept linear terms, over rows, solved by normal equations on [1, growth, age, odds]. */
function solve(rows: Lesson[], flags: Flags, medianAge: number): number[] {
  const cols = 4;
  const at = new Float64Array(cols * cols);
  const rhs = new Float64Array(cols);
  for (const r of rows) {
    const x = [
      1,
      flags.growth ? r.growth : 0,
      flags.age ? (Number.isFinite(r.ageYears) ? r.ageYears : medianAge) : 0,
      flags.odds ? r.odds : 0,
    ];
    for (let i = 0; i < cols; i++) {
      rhs[i]! += x[i]! * r.target;
      for (let j = 0; j < cols; j++) at[i! * cols + j]! += x[i]! * x[j]!;
    }
  }
  for (let i = 1; i < cols; i++) at[i! * cols + i]! += 1e-6 * (rows.length + 1);
  at[0] += 1e-9 * (rows.length + 1);
  for (let col = 0; col < cols; col++) {
    let pivot = col;
    for (let row = col + 1; row < cols; row++) if (Math.abs(at[row! * cols + col]!) > Math.abs(at[pivot * cols + col]!)) pivot = row;
    if (pivot !== col) {
      for (let j = 0; j < cols; j++) {
        const a = at[pivot * cols + j]!;
        at[pivot * cols + j] = at[col! * cols + j]!;
        at[col! * cols + j] = a;
      }
      const t = rhs[pivot];
      rhs[pivot] = rhs[col];
      rhs[col] = t;
    }
    const d = at[col! * cols + col]!;
    if (Math.abs(d) < 1e-12) continue;
    for (let row = col + 1; row < cols; row++) {
      const f = at[row! * cols + col]! / d;
      if (f === 0) continue;
      for (let j = col; j < cols; j++) at[row! * cols + j]! -= f * at[col! * cols + j]!;
      rhs[row] -= f * rhs[col]!;
    }
  }
  const coefs = new Array(cols).fill(0) as number[];
  for (let i = cols - 1; i >= 0; i--) {
    let s = rhs[i]!;
    for (let j = i + 1; j < cols; j++) s -= at[i! * cols + j]! * coefs[j]!;
    const d = at[i! * cols + i]!;
    coefs[i] = Math.abs(d) < 1e-12 ? 0 : s / d;
  }
  return coefs;
}

/** A row's fitted value under `coefs` and a category offset, with the term switches applied. */
function predict(row: Lesson, coefs: number[], offset: number, flags: Flags, medianAge: number): number {
  const g = flags.growth ? row.growth : 0;
  const a = flags.age ? (Number.isFinite(row.ageYears) ? row.ageYears : medianAge) : 0;
  const o = flags.odds ? row.odds : 0;
  return coefs[0]! + coefs[1]! * g + coefs[2]! * a + coefs[3]! * o + offset;
}

/** The per-category offsets one fit leaves behind, shrunk by how many rows back each category. */
function offsetsFor(rows: Lesson[], coefs: number[], flags: Flags, medianAge: number, k = 5): Record<string, number> {
  const byCat = new Map<string, number[]>();
  for (const r of rows) {
    const resid = r.target - predict(r, coefs, 0, flags, medianAge);
    const list = byCat.get(r.category);
    if (list === undefined) byCat.set(r.category, [resid]);
    else list.push(resid);
  }
  const out: Record<string, number> = {};
  for (const [category, list] of byCat) out[category] = (list.length / (list.length + k)) * median(list);
  return out;
}

/** Root mean squared log error on `rows` under a fit and its offsets. */
function rmseOf(rows: Lesson[], coefs: number[], offsets: Record<string, number>, flags: Flags, medianAge: number): number {
  let sum = 0;
  for (const r of rows) {
    const resid = r.target - predict(r, coefs, offsets[r.category] ?? 0, flags, medianAge);
    sum += resid * resid;
  }
  return Math.sqrt(sum / Math.max(1, rows.length));
}

/** A whole fit on `rows` under `flags`: coefs plus its shrunk offsets. */
function fitOn(rows: Lesson[], flags: Flags, medianAge: number, k = 5): { coefs: number[]; offsets: Record<string, number> } {
  const coefs = solve(rows, flags, medianAge);
  let offsets: Record<string, number> = {};
  if (flags.category) {
    const base = flags.growth || flags.age || flags.odds ? 0 : median(rows.map((l) => l.target));
    const interim = flags.growth || flags.age || flags.odds ? coefs : [base, 0, 0, 0];
    offsets = offsetsFor(rows, interim, flags, medianAge, k);
  }
  return { coefs, offsets };
}

/** Score one flags set on held-out folds: the mean of the folds' RMSEs. */
function cvScore(order: Lesson[], flags: Flags, medianAge: number, folds: number): number {
  let sum = 0;
  let n = 0;
  for (let f = 0; f < folds; f++) {
    const train = order.filter((_, i) => i % folds !== f);
    const test = order.filter((_, i) => i % folds === f);
    if (train.length < 4 || test.length === 0) continue;
    const foldAge = median(train.map((l) => l.ageYears).filter((a) => Number.isFinite(a)));
    if (!flags.growth && !flags.age && !flags.odds) {
      // The bare candidate: a per-row constant (the median target, category-shifted when asked).
      const base = median(train.map((l) => l.target));
      const byCat = new Map<string, number[]>();
      for (const l of train) {
        const list = byCat.get(l.category);
        if (list === undefined) byCat.set(l.category, [l.target]);
        else list.push(l.target);
      }
      const offsets: Record<string, number> = {};
      if (flags.category) {
        for (const [category, list] of byCat) offsets[category] = (list.length / (list.length + 5)) * (median(list) - base);
      }
      const bare: Lesson[] = test.map((l) => l);
      let s2 = 0;
      for (const l of bare) {
        const pred = base + (offsets[l.category] ?? 0);
        s2 += (l.target - pred) * (l.target - pred);
      }
      sum += s2 / Math.max(1, bare.length);
      n += 1;
      continue;
    }
    const { coefs, offsets } = fitOn(train, flags, foldAge);
    let s3 = 0;
    for (const r of test) {
      const resid = r.target - predict(r, coefs, offsets[r.category] ?? 0, flags, foldAge);
      s3 += resid * resid;
    }
    sum += s3 / Math.max(1, test.length);
    n += 1;
  }
  return n === 0 ? NaN : Math.sqrt(sum / n);
}

/**
 * The whole fit. Candidates go in one term at a time along a greedy path; the held-out folds say who
 * survives; the survivors are refit on every lesson, their offsets shrunk on the same evidence.
 */
export function fitRadar(snapshot: Snapshot, folds = 5): Fit {
  const oddsModel = fitOdds(snapshot);
  const lessons = lessonsOf(snapshot, oddsModel);
  const medianAge = median(lessons.map((l) => l.ageYears).filter((a) => Number.isFinite(a)));
  const globalMultiple = Math.exp(median(lessons.map((l) => l.target)));
  const empty = {
    kept: { tvl: true, growth: false, category: false, age: false, odds: false },
    coefs: { intercept: Math.log(MODEL.base_multiple), growth: 0, ageYears: 0, odds: 0 },
    offsets: {},
    globalMultiple,
    rmse: { global: NaN, withGrowth: NaN, withGrowthAndCategory: NaN, withOdds: NaN, withAge: NaN },
    folds,
    lessons: lessons.length,
    categories: new Set(lessons.map((l) => l.category)).size,
    medianAgeYears: medianAge,
    band90: 0,
    oddsModel,
  };
  if (lessons.length < 8) return empty;
  const order = lessons.slice().sort((a, b) => (a.slug < b.slug ? -1 : 1));

  // The greedy path: each candidate adds one term to the best flags so far, and the held-out folds
  // judge every step.
  const steps: { name: keyof Fit['rmse']; add: keyof Omit<Flags, never> }[] = [
    { name: 'global', add: 'growth' },
    { name: 'withGrowth', add: 'category' },
    { name: 'withGrowthAndCategory', add: 'odds' },
    { name: 'withOdds', add: 'age' },
  ];
  void steps;
  const candidates: { name: keyof Fit['rmse']; flags: Flags }[] = [
    { name: 'global', flags: { growth: false, category: false, age: false, odds: false } },
    { name: 'withGrowth', flags: { growth: true, category: false, age: false, odds: false } },
    { name: 'withGrowthAndCategory', flags: { growth: true, category: true, age: false, odds: false } },
    { name: 'withOdds', flags: { growth: true, category: true, age: false, odds: true } },
    { name: 'withAge', flags: { growth: true, category: true, age: true, odds: true } },
  ];
  const rmse: Record<string, number> = {};
  for (const c of candidates) rmse[c.name] = cvScore(order, c.flags, medianAge, folds);

  // Terms survive when they lowered the held-out error; each is judged against the best so far. A
  // term inside a winning combination stays too: the fit is the combination the folds kept.
  const kept = { tvl: true, growth: false, category: false, age: false, odds: false };
  let best = rmse.global!;
  const tryKeep = (name: string, term: 'growth' | 'category' | 'age' | 'odds') => {
    const score = rmse[name];
    if (Number.isFinite(score) && score < best) {
      best = score;
      kept[term] = true;
    }
  };
  tryKeep('withGrowth', 'growth');
  if (kept.growth) tryKeep('withGrowthAndCategory', 'category');
  tryKeep('withOdds', 'odds');
  tryKeep('withAge', 'age');

  // The final fit: every lesson teaches, the survivors stay, the offsets shrink on the same evidence.
  const flags: Flags = { growth: kept.growth, category: kept.category, age: kept.age, odds: kept.odds };
  const { coefs, offsets } = fitOn(lessons, flags, medianAge);

  // The conformal band: every lesson is scored by a fit that never saw it, under the kept term set.
  // The 90th percentile of those out-of-fold residuals is what the board shows around every value.
  const oof: number[] = [];
  for (let i = 0; i < lessons.length; i++) {
    const train = lessons.filter((_, j) => j !== i);
    const one = fitOn(train, flags, medianAge);
    const pred = predict(lessons[i]!, one.coefs, one.offsets[lessons[i]!.category] ?? 0, flags, medianAge);
    oof.push(Math.abs(lessons[i]!.target - pred));
  }
  oof.sort((a, b) => a - b);
  const band90 = oof.length === 0 ? 0 : oof[Math.min(oof.length - 1, Math.floor(0.9 * oof.length))]!;

  return {
    kept,
    coefs: {
      intercept: coefs[0]!,
      growth: flags.growth ? coefs[1]! : 0,
      ageYears: flags.age ? coefs[2]! : 0,
      odds: flags.odds ? coefs[3]! : 0,
    },
    offsets,
    globalMultiple,
    rmse: {
      global: rmse.global!,
      withGrowth: rmse.withGrowth!,
      withGrowthAndCategory: rmse.withGrowthAndCategory!,
      withOdds: rmse.withOdds!,
      withAge: rmse.withAge!,
    },
    folds,
    lessons: lessons.length,
    categories: new Set(lessons.map((l) => l.category)).size,
    medianAgeYears: medianAge,
    band90,
    oddsModel,
  };
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/**
 * One protocol's implied value under the fit, as the decomposition the dashboard shows:
 * tvl x categoryMultiple x growthMultiplier x maturityMultiplier x oddsMultiplier. The multipliers
 * multiply out to exactly exp(fit), so the page's own arithmetic recomputes the board's number. When
 * a term is not kept its multiplier is 1, and the drawer says so.
 */
export function impliedOfFit(p: SnapshotProtocol, asOfMs: number, fit: Fit): { implied: number; categoryMultiple: number; growthMultiplier: number; maturityMultiplier: number; oddsMultiplier: number; odds: number; growthPct: number; ageDays: number | null } {
  const listed = p.listed_at === null ? null : Date.parse(`${p.listed_at}T00:00:00Z`);
  const ageDays = listed !== null && Number.isFinite(listed) ? Math.max(0, Math.floor((asOfMs - listed) / DAY_MS)) : null;
  const growthPct = clampedGrowth(p.change_7d);
  const ageYears = ageDays === null ? fit.medianAgeYears : ageDays / 365.25;
  const odds = oddsFor(p, asOfMs, fit.oddsModel);
  const categoryMultiple = round4(Math.exp(fit.coefs.intercept + (fit.offsets[p.category ?? ''] ?? 0)));
  const growthMultiplier = round4(Math.exp(fit.coefs.growth * (growthPct / 100)));
  const maturityMultiplier = fit.kept.age ? round4(Math.exp(fit.coefs.ageYears * ageYears)) : 1;
  const oddsMultiplier = fit.kept.odds ? round4(Math.exp(fit.coefs.odds * odds)) : 1;
  // The board's implied value is the product of the multipliers it publishes, so the page's own
  // arithmetic recomputes the exact number and no drawer ever cries stale.
  const implied = Math.max(1, Math.round(p.tvl_usd * categoryMultiple * growthMultiplier * maturityMultiplier * oddsMultiplier));
  return { implied, categoryMultiple, growthMultiplier, maturityMultiplier, oddsMultiplier, odds, growthPct, ageDays };
}
