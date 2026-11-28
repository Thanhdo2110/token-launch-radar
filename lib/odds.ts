// The launch odds: what the snapshot's own record says about how often a protocol like this one
// issues a token. The house cannot know whether or when a token comes; the peers' record can say how
// often one has come so far. Every protocol in the index is either pre-token or carries one, so the
// cross-sectional share is the odds a launch has happened by an age, and the bands turn that into the
// odds of one arriving next. Every rate is held-out checked; what the folds refuse, the model drops.

import type { Snapshot, SnapshotProtocol } from './model.ts';

/** The age bands, in years, the record is read through. */
export const BANDS: { name: string; maxYears: number }[] = [
  { name: '0-3m', maxYears: 0.25 },
  { name: '3-6m', maxYears: 0.5 },
  { name: '6-12m', maxYears: 1 },
  { name: '1-2y', maxYears: 2 },
  { name: '2y+', maxYears: Infinity },
];

export const bandOf = (ageYears: number): string => {
  for (const b of BANDS) if (ageYears <= b.maxYears) return b.name;
  return '2y+';
};

/** One protocol's place in the record: its category, its age band, whether a token has come. */
interface Record_ {
  category: string;
  band: string;
  hasToken: boolean;
}

export interface Odds {
  /** Whether each candidate conditioning survived its held-out Brier check. */
  kept: { global: boolean; category: boolean; band: boolean };
  /** The kept rates: cell key `category|band` (or the coarser keys the folds kept). */
  rates: Record<string, number>;
  /** The global share of the record that carries a token. */
  global: number;
  /** The held-out Brier scores of each candidate, lower is better. */
  brier: { global: number; byCategory: number; byBand: number; byBoth: number };
  /** The shrink constant: cells lean on the level above until enough rows back them. */
  k: number;
  /** How many protocols the record holds. */
  records: number;
  /** The age bands, for the page's legend. */
  bands: string[];
}

function mean(list: number[]): number {
  return list.length === 0 ? 0 : list.reduce((a, b) => a + b, 0) / list.length;
}

/** The records: every protocol the snapshot carries, as one row of the peers' history. */
export function recordsOf(snapshot: Snapshot): Record_[] {
  const asOf = Date.parse(`${snapshot.as_of}T00:00:00Z`);
  const out: Record_[] = [];
  for (const p of snapshot.protocols) {
    const listed = p.listed_at === null ? null : Date.parse(`${p.listed_at}T00:00:00Z`);
    const ageYears = listed !== null && Number.isFinite(listed) ? Math.max(0, (asOf - listed) / 86_400_000) / 365.25 : NaN;
    const hasToken = p.mcap_usd !== null || p.gecko_id !== null || p.symbol !== null;
    out.push({
      category: p.category ?? 'Other',
      band: Number.isFinite(ageYears) ? bandOf(ageYears) : 'unknown',
      hasToken,
    });
  }
  return out;
}

/** A shrunk cell rate: the cell's own share, leaned on the fallback until enough rows back it. */
function cellRate(rows: Record_[], keyOf: (r: Record_) => string, fallback: number, k: number): Record<string, number> {
  const cells = new Map<string, { n: number; yes: number }>();
  for (const r of rows) {
    const key = keyOf(r);
    const cell = cells.get(key);
    if (cell === undefined) cells.set(key, { n: 1, yes: r.hasToken ? 1 : 0 });
    else {
      cell.n += 1;
      if (r.hasToken) cell.yes += 1;
    }
  }
  const out: Record<string, number> = {};
  for (const [key, cell] of cells) out[key] = (cell.yes + k * fallback) / (cell.n + k);
  return out;
}

/** Brier score on `rows` under a rate table: the mean squared miss, lower is better. */
function brier(rows: Record_[], rates: Record<string, number>, keyOf: (r: Record_) => string, fallback: number): number {
  let sum = 0;
  for (const r of rows) {
    const p = rates[keyOf(r)] ?? fallback;
    const y = r.hasToken ? 1 : 0;
    sum += (p - y) * (p - y);
  }
  return rows.length === 0 ? 0 : sum / rows.length;
}

/**
 * The whole odds model. Candidates: the global share, then condition on category, on band, on both.
 * The held-out folds keep what predicts; the survivors are refit on every record.
 */
export function fitOdds(snapshot: Snapshot, k = 8, folds = 5): Odds {
  const records = recordsOf(snapshot);
  const global = mean(records.map((r) => (r.hasToken ? 1 : 0)));

  const candidates: { name: 'global' | 'byCategory' | 'byBand' | 'byBoth'; keyOf: (r: Record_) => string | null }[] = [
    { name: 'global', keyOf: () => null },
    { name: 'byCategory', keyOf: (r) => r.category },
    { name: 'byBand', keyOf: (r) => r.band },
    { name: 'byBoth', keyOf: (r) => `${r.category}|${r.band}` },
  ];
  const scores: Record<string, number> = {};
  for (const c of candidates) {
    let sum = 0;
    let n = 0;
    for (let f = 0; f < folds; f++) {
      const train = records.filter((_, i) => i % folds !== f);
      const test = records.filter((_, i) => i % folds === f);
      if (train.length === 0 || test.length === 0) continue;
      const foldGlobal = mean(train.map((r) => (r.hasToken ? 1 : 0)));
      const rates: Record<string, number> = c.keyOf(train[0]) === null
        ? {}
        : cellRate(train, (r) => c.keyOf(r)!, foldGlobal, k);
      const keyOf = (r: Record_) => c.keyOf(r) ?? '__global__';
      sum += brier(test, { __global__: foldGlobal, ...rates }, keyOf, foldGlobal);
      n += 1;
    }
    scores[c.name] = n === 0 ? 0 : sum / n;
  }

  // Terms survive when they lowered the held-out Brier score, each judged against the best so far.
  const kept = { global: true, category: false, band: false };
  let best = scores.global!;
  if (scores.byCategory! < best) { kept.category = true; best = scores.byCategory!; }
  if (scores.byBand! < best) { kept.band = true; best = scores.byBand!; }
  if (kept.category && kept.band && scores.byBoth! >= best) {
    // The joint cell did not beat its parts: fall back to the better single conditioning.
    kept.band = scores.byBand! < scores.byCategory!;
    kept.category = !kept.band;
  } else if (scores.byBoth! < best) {
    kept.category = true;
    kept.band = true;
    best = scores.byBoth!;
  }

  // The kept rates, refit on every record.
  const rates: Record<string, number> = {};
  if (kept.category && kept.band) {
    for (const [key, value] of Object.entries(cellRate(records, (r) => `${r.category}|${r.band}`, global, k))) rates[key] = value;
  } else if (kept.category) {
    for (const [key, value] of Object.entries(cellRate(records, (r) => r.category, global, k))) rates[key] = value;
  } else if (kept.band) {
    for (const [key, value] of Object.entries(cellRate(records, (r) => r.band, global, k))) rates[key] = value;
  }

  return {
    kept,
    rates,
    global,
    brier: { global: scores.global!, byCategory: scores.byCategory!, byBand: scores.byBand!, byBoth: scores.byBoth! },
    k,
    records: records.length,
    bands: BANDS.map((b) => b.name),
  };
}

/** One protocol's launch odds under the fit, on the 0..1 scale. */
export function oddsFor(p: SnapshotProtocol, asOfMs: number, odds: Odds): number {
  const listed = p.listed_at === null ? null : Date.parse(`${p.listed_at}T00:00:00Z`);
  const ageYears = listed !== null && Number.isFinite(listed) ? Math.max(0, (asOfMs - listed) / 86_400_000) / 365.25 : NaN;
  const band = Number.isFinite(ageYears) ? bandOf(ageYears) : 'unknown';
  const category = p.category ?? 'Other';
  if (odds.kept.category && odds.kept.band) return odds.rates[`${category}|${band}`] ?? odds.global;
  if (odds.kept.category) return odds.rates[category] ?? odds.global;
  if (odds.kept.band) return odds.rates[band] ?? odds.global;
  return odds.global;
}
