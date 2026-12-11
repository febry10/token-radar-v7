// Token Radar v7 model.
//
// Two held-out-tested machines, nothing else:
//  1. Value: log(mcap/TVL) of 128 live peers (mcap>0, TVL>=$5M, multiple
//     clamped [0.02, 2]) fit by IRLS-L1 on size (log10 TVL, centred) plus a
//     shrunk size-curve term. TVL is the value signal that survives testing:
//     7-day growth and time-without-token were each added and each made both
//     held-out tests worse, so they are NOT in implied value (the rejected
//     factors are recomputed below and shown on the dashboard); they live in
//     the odds model and every detail view instead.
//  2. Odds: ridge logistic regression for "records a token" on the
//     tokenized-or-eligible universe (614 protocols), features log age,
//     age-missing, log TVL, chain reach, 7-day momentum, category rate and an
//     age window; scored by deterministic 5-fold CV (AUC + Brier).
// Bootstrap over the peer set (200 refits, seeded) gives each row a rank range.

export interface Protocol {
  slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; mcap_usd: number | null;
  listed_at: string | null; gecko_id: string | null; symbol: string | null;
}
export interface Snapshot {
  as_of: string; source?: string; floor_usd: number;
  protocols: Protocol[]; watchlist: string[];
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
const median = (a: number[]) => {
  const s = [...a].sort((x, y) => x - y); const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const quantile = (a: number[], q: number) => {
  const s = [...a].sort((x, y) => x - y);
  return s[clamp(Math.floor(q * s.length), 0, s.length - 1)]!;
};

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot: protocols/watchlist missing');
  }
  return raw;
}

const PRODUCT_CATEGORIES = new Set([
  'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX',
]);
const recordsToken = (p: Protocol) => p.mcap_usd !== null || p.gecko_id !== null || p.symbol !== null;
const isDerivative = (p: Protocol) =>
  /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/.test(p.name) ||
  /\b(wrapped|staked|staking)\b/i.test(p.name) ||
  /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/.test(p.name);
const isEligible = (p: Protocol) =>
  !isDerivative(p) && !(p.category !== null && PRODUCT_CATEGORIES.has(p.category));

// ---------------------------------------------------------------- linear algebra
function solve(a: number[][], b: number[]): number[] {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(m[r]![col]!) > Math.abs(m[piv]![col]!)) piv = r;
    if (Math.abs(m[piv]![col]!) < 1e-12) continue;
    [m[col], m[piv]] = [m[piv]!, m[col]!];
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = m[r]![col]! / m[col]![col]!;
      for (let k = col; k <= n; k++) m[r]![k]! -= f * m[col]![k]!;
    }
  }
  return m.map((row, i) => (Math.abs(row[i]!) < 1e-12 ? 0 : row[n]! / row[i]!));
}
function wls(x: number[][], y: number[], w: number[] | null, ridge = 0): number[] {
  const k = x[0]!.length;
  const a = Array.from({ length: k }, () => Array(k).fill(0) as number[]);
  const b = Array(k).fill(0) as number[];
  x.forEach((row, i) => {
    const wi = w ? w[i]! : 1;
    for (let r = 0; r < k; r++) {
      b[r]! += wi * row[r]! * y[i]!;
      for (let c = 0; c < k; c++) a[r]![c]! += wi * row[r]! * row[c]!;
    }
  });
  for (let r = 1; r < k; r++) a[r]![r]! += ridge;
  return solve(a, b);
}

// ---------------------------------------------------------------- value model
interface Peer { p: Protocol; y: number; age: number | null }
type Term = 'size' | 'size_curve' | 'momentum' | 'age';

function ageDays(snap: Snapshot, p: Protocol): number | null {
  if (!p.listed_at) return null;
  return Math.max(0, Math.floor(
    (Date.parse(`${snap.as_of}T00:00:00Z`) - Date.parse(`${p.listed_at}T00:00:00Z`)) / 86400000));
}

function rawFeature(snap: Snapshot, p: Protocol, base: string): number | null {
  if (base === 'size') return Math.log10(Math.max(p.tvl_usd, 1));
  if (base === 'momentum') return p.change_7d === null ? null : clamp(p.change_7d, -60, 120) / 100;
  if (base === 'age') { const a = ageDays(snap, p); return a !== null && a >= 1 ? Math.log(a) : null; }
  return null;
}

interface ValueFit {
  snap: Snapshot; centre: number; intercept: number;
  beta: Partial<Record<Term, number>>;
  means: Record<string, number>; sizeSqMean: number;
  lo: Partial<Record<Term, number>>; hi: Partial<Record<Term, number>>;
}

function feature(fit: ValueFit, p: Protocol, term: Term, clip = true): number {
  const centred = (base: string) => {
    const v = rawFeature(fit.snap, p, base);
    return v === null ? 0 : v - (fit.means[base] ?? 0);
  };
  let v: number;
  if (term === 'size_curve') v = centred('size') ** 2 - fit.sizeSqMean;
  else v = centred(term);
  return clip ? clamp(v, fit.lo[term] ?? v, fit.hi[term] ?? v) : v;
}

function fitValue(snap: Snapshot, train: Peer[], terms: Term[]): ValueFit {
  const means: Record<string, number> = {};
  for (const base of ['size', 'momentum', 'age']) {
    const vals = train.map((t) => rawFeature(snap, t.p, base)).filter((v): v is number => v !== null);
    means[base] = vals.length ? mean(vals) : 0;
  }
  const fit: ValueFit = {
    snap, centre: median(train.map((t) => t.y)), intercept: 0, beta: {},
    means, sizeSqMean: mean(train.map((t) => (rawFeature(snap, t.p, 'size')! - means.size!) ** 2)),
    lo: {}, hi: {},
  };
  for (const term of terms) {
    const vals = train.map((t) => feature(fit, t.p, term, false));
    fit.lo[term] = Math.min(...vals); fit.hi[term] = Math.max(...vals);
  }
  if (!terms.length) return fit;
  const resid = train.map((t) => t.y - fit.centre);
  const x = train.map((t) => [1, ...terms.map((term) => feature(fit, t.p, term))]);
  let coef = wls(x, resid, null);
  for (let round = 0; round < 25; round++) { // IRLS towards L1 (median regression)
    const w = train.map((_, i) => {
      const r = Math.abs(resid[i]! - x[i]!.reduce((s, v, j) => s + v * coef[j]!, 0));
      return 1 / Math.max(r, 0.04);
    });
    coef = wls(x, resid, w);
  }
  fit.intercept = coef[0]!;
  terms.forEach((term, j) => {
    fit.beta[term] = coef[j + 1]! * (term === 'size_curve' ? 0.6 : 1); // curve shrunk, held-out chosen
  });
  return fit;
}

function predictLogMultiple(fit: ValueFit, p: Protocol): number {
  let pred = fit.centre + fit.intercept;
  for (const [term, b] of Object.entries(fit.beta)) pred += b! * feature(fit, p, term as Term);
  return pred;
}

const VALUE_TERMS: Term[] = ['size', 'size_curve'];

function evaluateValue(snap: Snapshot, peers: Peer[], terms: Term[]) {
  const dated = peers.filter((t) => t.p.listed_at)
    .sort((a, b) => (a.p.listed_at! < b.p.listed_at! ? -1 : a.p.listed_at! > b.p.listed_at! ? 1
      : a.p.slug < b.p.slug ? -1 : 1));
  const half = Math.floor(dated.length / 2);
  const wfFit = fitValue(snap, dated.slice(0, half), terms);
  const wf = mean(dated.slice(half).map((t) => Math.abs(t.y - predictLogMultiple(wfFit, t.p))));
  let looSum = 0;
  for (let i = 0; i < peers.length; i++) {
    const f = fitValue(snap, peers.filter((_, j) => j !== i), terms);
    looSum += Math.abs(peers[i]!.y - predictLogMultiple(f, peers[i]!.p));
  }
  return { wf, loo: looSum / peers.length };
}

// ---------------------------------------------------------------- odds model
interface OddsRow { p: Protocol; y: number; age: number | null }
const foldOf = (slug: string) => {
  let h = 2166136261;
  for (let i = 0; i < slug.length; i++) { h ^= slug.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) % 5;
};

function oddsFeatures(row: OddsRow, catRate: Map<string, number>, globalRate: number): number[] {
  const logAge = row.age === null ? null : Math.log(Math.max(1, row.age));
  return [
    1,
    logAge === null ? 0 : logAge - 6.5,
    row.age === null ? 1 : 0,
    Math.log10(Math.max(row.p.tvl_usd, 1)) - 7.7,
    Math.log(Math.max(1, row.p.chains.length)),
    row.p.change_7d === null ? 0 : clamp(row.p.change_7d, -60, 120) / 100,
    (catRate.get(row.p.category ?? 'Uncategorized') ?? globalRate) - globalRate,
    logAge === null ? 0 : Math.exp(-(((logAge - 6.5) / 1.1) ** 2)),
  ];
}

function fitOdds(train: OddsRow[]) {
  const globalRate = mean(train.map((r) => r.y));
  const cells = new Map<string, { n: number; l: number }>();
  for (const r of train) {
    const c = r.p.category ?? 'Uncategorized';
    const cell = cells.get(c) ?? { n: 0, l: 0 };
    cell.n++; cell.l += r.y; cells.set(c, cell);
  }
  const catRate = new Map([...cells].map(([c, a]) => [c, (a.l + 6 * globalRate) / (a.n + 6)]));
  const x = train.map((r) => oddsFeatures(r, catRate, globalRate));
  const y = train.map((r) => r.y);
  let beta = Array(x[0]!.length).fill(0) as number[];
  for (let it = 0; it < 30; it++) { // IRLS logistic, ridge 2 on slopes
    const eta = x.map((row) => row.reduce((s, v, j) => s + v * beta[j]!, 0));
    const prob = eta.map((e) => 1 / (1 + Math.exp(-e)));
    const w = prob.map((v) => Math.max(v * (1 - v), 1e-6));
    const z = eta.map((e, i) => e + (y[i]! - prob[i]!) / w[i]!);
    beta = wls(x, z, w, 2);
  }
  return {
    beta, globalRate, catRate,
    predict: (row: OddsRow) => clamp(
      1 / (1 + Math.exp(-oddsFeatures(row, catRate, globalRate)
        .reduce((s, v, j) => s + v * beta[j]!, 0))), 0.01, 0.95),
  };
}

function auc(pairs: { y: number; s: number }[]): number {
  const pos = pairs.filter((x) => x.y === 1); const neg = pairs.filter((x) => x.y === 0);
  let win = 0;
  for (const a of pos) for (const b of neg) win += a.s > b.s ? 1 : a.s === b.s ? 0.5 : 0;
  return win / (pos.length * neg.length);
}

// ---------------------------------------------------------------- farm plans
const GAS_USD: Record<string, number> = {
  Ethereum: 14, Arbitrum: 0.6, Base: 0.4, Optimism: 0.5, Polygon: 0.2, BSC: 0.3,
  Avalanche: 0.8, Solana: 0.05, Sui: 0.1, Aptos: 0.1, Berachain: 0.3, Hyperliquid: 0.5,
};
const gasFor = (p: Protocol) => Math.min(...p.chains.map((c) => GAS_USD[c] ?? 1.5), 1.5);
const cheapestChain = (p: Protocol) =>
  [...p.chains].sort((a, b) => (GAS_USD[a] ?? 1.5) - (GAS_USD[b] ?? 1.5))[0] ?? 'its cheapest chain';

const CATEGORY_ACTION: Record<string, string> = {
  Dexs: 'swap $250+ weekly and add LP to a top-3 pool, keeping the position open',
  Lending: 'supply a blue-chip asset, borrow ~30% against it, and hold both sides',
  'Risk Curators': 'deposit into a curated vault and leave it compounding; do not churn vaults',
  'Onchain Capital Allocator': 'deposit into the flagship vault/strategy and hold through one full epoch',
  'Yield Aggregator': 'deposit into the highest-TVL strategy vault and auto-compound rewards',
  Yield: 'stake/deposit into the core yield product and claim rewards on schedule',
  RWA: 'complete KYC if asked, buy/hold the tokenised asset, and keep it in the same wallet',
  CDP: 'mint the stablecoin against collateral and keep the position healthy (CR above 200%)',
  'CDP Manager': 'open a managed CDP position and keep collateral ratio above 200%',
  'Collateral Markets': 'supply collateral to a main market and borrow a small amount against it',
  'Prediction Market': 'trade real markets weekly with small size and provide liquidity once',
  Derivatives: 'open small hedged perp positions weekly; volume, not PnL, is the signal',
  'Liquid Staking': 'hold the liquid-staking token in-wallet; do not wrap or bridge it away',
  'Restaked BTC': 'hold the restaked BTC position and complete every points/quest task',
  'Basis Trading': 'deposit into the basis vault and hold through at least one funding cycle',
  'Options Vault': 'deposit into a weekly options vault for 4+ consecutive epochs',
  'NFT Marketplace': 'list and buy small NFTs weekly from the same wallet',
  Insurance: 'stake cover capital or buy a small policy and hold to expiry',
  Gaming: 'play weekly, complete quests, and hold any in-game assets in-wallet',
};
const actionFor = (p: Protocol) =>
  CATEGORY_ACTION[p.category ?? ''] ??
  'use the core product weekly with real size (deposit, trade or stake) and hold the position';

export interface FarmPlan {
  steps: string[]; verdict: string; ev_usd: number; cost_usd: number;
  hurdle_usd: number; capital_usd: number; weeks: number;
  sensitivity: { capital: number; share_pct: number; ev_usd: number }[];
}

// Pro-rata farm economics: assume 5% of implied value is ever distributed to
// farmers; your share of that pool is capital / (capital + 5% of TVL) as a
// stand-in for competing farmer capital. Hurdle: T-bill 4.3%/yr on capital
// locked for the plan's weeks, plus gas. EV is odds-weighted, never promised.
function farmPlan(p: Protocol, implied: number, odds: number): FarmPlan {
  const gas = gasFor(p); const chain = cheapestChain(p);
  const capital = implied >= 5e7 ? 10000 : implied >= 1e7 ? 2500 : 1000;
  const weeks = odds >= 0.6 ? 8 : odds >= 0.35 ? 12 : 16;
  const txs = 14;
  const cost = Math.round(txs * gas * 100) / 100;
  const hurdle = Math.round(capital * 0.043 * (weeks / 52) * 100) / 100;
  const evAt = (cap: number, sharePct: number) =>
    odds * implied * 0.05 * (cap / (cap + 0.05 * p.tvl_usd)) * (sharePct / 5);
  const ev = Math.round(evAt(capital, 5));
  const net = ev - cost - hurdle;
  const verdict = net > capital * 0.25 ? 'FARM' : net > 0 ? 'FARM SMALL' : 'WATCH ONLY';
  const sensitivity = [100, 1000, 10000].flatMap((cap) =>
    [1, 5, 10].map((share) => ({
      capital: cap, share_pct: share, ev_usd: Math.round(evAt(cap, share)),
    })));
  const money = (n: number) => `$${n.toLocaleString('en-US')}`;
  const steps = [
    `Week 0 (30 min, ~${money(Math.round(gas * 2))} gas): fund one fresh wallet on ${chain} (cheapest of its ${p.chains.length} chain${p.chains.length === 1 ? '' : 's'}); never link it to a sybil cluster.`,
    `Week 0 (1 h): ${actionFor(p)} with ${money(capital)} — sized to this row's implied value, not your whole stack.`,
    `Weeks 1-${weeks} (15 min/week, ~${money(Math.round(gas))}/tx): repeat the core action weekly; ${txs} transactions total, ~${money(cost)} gas all-in. Consistency beats size in every retroactive drop so far.`,
    `Hold, do not withdraw: keep the position open the full ${weeks} weeks. Capital hurdle at T-bill 4.3%/yr is ~${money(hurdle)} — the plan must beat that, not just gas.`,
    `Monthly (10 min): re-check this row's odds and 7-day TVL change; exit early only if TVL falls >40% or a token launches without a farmer allocation.`,
    `If a token launches: claim in the first window, sell 50-70% into listing liquidity, and keep the rest only if the protocol's TVL holds for 2 weeks post-launch.`,
  ];
  return { steps, verdict, ev_usd: ev, cost_usd: cost, hurdle_usd: hurdle, capital_usd: capital, weeks, sensitivity };
}

// ---------------------------------------------------------------- board assembly
export interface BoardRow {
  slug: string; name: string; rank: number; implied_value_usd: number;
  farm_steps: string[]; [key: string]: unknown;
}

export function buildRadar(snap: Snapshot) {
  const watch = new Set(snap.watchlist);
  const peers: Peer[] = snap.protocols
    .filter((p) => (p.mcap_usd ?? 0) > 0 && p.tvl_usd >= 5e6)
    .map((p) => ({ p, y: Math.log(clamp(p.mcap_usd! / p.tvl_usd, 0.02, 2)), age: ageDays(snap, p) }));

  // validation, recomputed on every run so the dashboard can only quote itself
  const base = evaluateValue(snap, peers, []);
  const value = evaluateValue(snap, peers, VALUE_TERMS);
  const withGrowth = evaluateValue(snap, peers, [...VALUE_TERMS, 'momentum']);
  const withAge = evaluateValue(snap, peers, [...VALUE_TERMS, 'age']);
  const factor = (r: { wf: number; loo: number }) => ({
    wf: Math.round((base.wf / r.wf) * 10000) / 10000,
    loo: Math.round((base.loo / r.loo) * 10000) / 10000,
    mae_wf: Math.round(r.wf * 10000) / 10000,
    mae_loo: Math.round(r.loo * 10000) / 10000,
  });

  const universe: OddsRow[] = snap.protocols
    .filter((p) => recordsToken(p) || isEligible(p))
    .map((p) => ({ p, y: recordsToken(p) ? 1 : 0, age: ageDays(snap, p) }));
  const heldOut: { y: number; s: number }[] = [];
  for (let fold = 0; fold < 5; fold++) {
    const model = fitOdds(universe.filter((r) => foldOf(r.p.slug) !== fold));
    for (const r of universe.filter((x) => foldOf(x.p.slug) === fold)) {
      heldOut.push({ y: r.y, s: model.predict(r) });
    }
  }
  const oddsModel = fitOdds(universe);
  const oddsEvidence = {
    universe: universe.length,
    launched: universe.filter((r) => r.y === 1).length,
    auc: Math.round(auc(heldOut) * 10000) / 10000,
    brier: Math.round(mean(heldOut.map((x) => (x.s - x.y) ** 2)) * 10000) / 10000,
  };

  const fit = fitValue(snap, peers, VALUE_TERMS);
  const residuals = peers.map((t) => t.y - predictLogMultiple(fit, t.p));
  const bandLo = Math.exp(quantile(residuals, 0.25));
  const bandHi = Math.exp(quantile(residuals, 0.75));

  const candidates = snap.protocols.filter((p) => !recordsToken(p) && isEligible(p));
  const scored = candidates.map((p) => {
    const multiple = Math.exp(predictLogMultiple(fit, p));
    const implied = Math.max(1, Math.round(multiple * p.tvl_usd));
    const odds = oddsModel.predict({ p, y: 0, age: ageDays(snap, p) });
    return { p, multiple, implied, odds };
  }).sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : 1));

  // bootstrap rank ranges: resample peers, refit, re-rank (seeded, deterministic)
  let seed = 20261211;
  const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const rankSamples = new Map<string, number[]>(scored.map((s) => [s.p.slug, []]));
  for (let b = 0; b < 200; b++) {
    const sample = Array.from({ length: peers.length }, () => peers[Math.floor(rand() * peers.length)]!);
    const bf = fitValue(snap, sample, VALUE_TERMS);
    const order = scored
      .map((s) => ({ slug: s.p.slug, v: Math.exp(predictLogMultiple(bf, s.p)) * s.p.tvl_usd }))
      .sort((a, c) => c.v - a.v);
    order.forEach((o, i) => rankSamples.get(o.slug)!.push(i + 1));
  }

  const rows: BoardRow[] = scored.map((s, i) => {
    const farm = farmPlan(s.p, s.implied, s.odds);
    const ranks = rankSamples.get(s.p.slug)!;
    return {
      slug: s.p.slug, name: s.p.name, rank: i + 1,
      implied_value_usd: s.implied, farm_steps: farm.steps,
      category: s.p.category ?? 'Uncategorized', chains: s.p.chains,
      tvl_usd: s.p.tvl_usd, change_7d: s.p.change_7d,
      age_days: ageDays(snap, s.p), listed_at: s.p.listed_at,
      watchlist: watch.has(s.p.slug),
      multiple: Math.round(s.multiple * 10000) / 10000,
      band_lo_usd: Math.round(s.implied * bandLo), band_hi_usd: Math.round(s.implied * bandHi),
      odds: Math.round(s.odds * 1000) / 1000,
      expected_usd: Math.round(s.implied * s.odds),
      rank_lo: quantile(ranks, 0.1), rank_hi: quantile(ranks, 0.9),
      farm,
    };
  });

  const live = snap.protocols.filter(recordsToken)
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0)).slice(0, 40)
    .map((p) => ({
      slug: p.slug, name: p.name, category: p.category ?? 'Uncategorized',
      tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, symbol: p.symbol,
      multiple: p.mcap_usd ? Math.round((p.mcap_usd / p.tvl_usd) * 1000) / 1000 : null,
    }));

  const radar = {
    as_of: snap.as_of, floor_usd: snap.floor_usd,
    accounted: snap.protocols.length, ranked: rows.length,
    watchlist: snap.watchlist.length,
    watchlist_covered: rows.filter((r) => r.watchlist).length,
    peers: peers.length, live_count: snap.protocols.filter(recordsToken).length,
    evidence: {
      value: factor(value), baseline_mae_wf: Math.round(base.wf * 10000) / 10000,
      baseline_mae_loo: Math.round(base.loo * 10000) / 10000,
      rejected_growth: factor(withGrowth), rejected_age: factor(withAge),
      odds: oddsEvidence,
      beta_size: Math.round((fit.beta.size ?? 0) * 10000) / 10000,
      beta_curve: Math.round((fit.beta.size_curve ?? 0) * 10000) / 10000,
      centre_multiple: Math.round(Math.exp(fit.centre + fit.intercept) * 10000) / 10000,
      band_lo_x: Math.round(bandLo * 100) / 100, band_hi_x: Math.round(bandHi * 100) / 100,
    },
    rows, live,
  };
  return { board: rows, radar };
}

export function boardIssue(board: BoardRow[], snap: Snapshot): string | null {
  if (board.length < 100) return `only ${board.length} rows`;
  const slugs = new Set(board.map((r) => r.slug));
  if (slugs.size !== board.length) return 'duplicate slug';
  for (const slug of snap.watchlist) if (!slugs.has(slug)) return `watchlist slug missing: ${slug}`;
  const sorted = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 0; i < sorted.length; i++) {
    if (sorted[i]!.rank !== i + 1) return 'ranks are not 1..N';
    if (i && sorted[i]!.implied_value_usd > sorted[i - 1]!.implied_value_usd) return 'implied value rises with rank';
    const steps = sorted[i]!.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `farm steps count: ${sorted[i]!.slug}`;
    for (const s of steps) if (s.trim().length < 20 || s.trim().length > 600) return `farm step length: ${sorted[i]!.slug}`;
  }
  return null;
}

export function dataScript(radar: unknown): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}
