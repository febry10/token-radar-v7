// Token Radar dashboard: evidence cover, sortable/filterable board, detail
// view with costed farm plan. Reads window.RADAR from ../data.js (written by
// main.ts from the same board as board.json) — no network, no framework.
'use strict';
const R = window.RADAR;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const usd = (n) => n >= 1e9 ? `$${(n / 1e9).toFixed(2)}B`
  : n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M`
  : n >= 1e3 ? `$${(n / 1e3).toFixed(1)}k` : `$${Math.round(n)}`;
const pct = (n) => n === null || n === undefined ? '—'
  : `<span class="${n >= 0 ? 'pos' : 'neg'}">${n >= 0 ? '+' : ''}${n.toFixed(1)}%</span>`;
const age = (d) => d === null ? 'unknown' : d >= 365 ? `${(d / 365).toFixed(1)} yrs` : `${d} days`;
const E = R.evidence;

// ---------------------------------------------------------- evidence cover
$('stamp').innerHTML =
  `<b>${R.ranked} ranked</b>${R.accounted} protocols accounted · snapshot ${esc(R.as_of)}<br>` +
  `watchlist ${R.watchlist_covered}/${R.watchlist} covered · ${R.live_count} already trading, set aside`;

$('evidence').innerHTML = `
  <h2>Evidence first — held-out tests, recomputed every run</h2>
  <p class="lede">Two machines rank this board, and both are scored on data they never fit.
  Value is tested walk-forward (fit the earlier half of live peers by listing date, score the later
  half) and leave-one-out, against the train-median baseline. Odds are 5-fold cross-validated.
  If a signal did not help held-out, it is not in the model — see the rejected line.</p>
  <div class="cards">
    <div class="card"><div class="big gold">×${E.value.wf.toFixed(2)} walk-forward</div>
      <div class="lab"><b>Value model</b> — size-curve log(mcap/TVL), IRLS-L1 on ${R.peers} live peers.
      MAE ${E.value.mae_wf} vs baseline ${E.baseline_mae_wf} (log space).</div></div>
    <div class="card"><div class="big gold">×${E.value.loo.toFixed(2)} leave-one-out</div>
      <div class="lab"><b>Value model</b> — same fit, each peer held out in turn.
      MAE ${E.value.mae_loo} vs baseline ${E.baseline_mae_loo}. Centre multiple ${E.centre_multiple}× TVL,
      interquartile band ×${E.band_lo_x}–×${E.band_hi_x}.</div></div>
    <div class="card"><div class="big">AUC ${E.odds.auc.toFixed(3)} · Brier ${E.odds.brier.toFixed(3)}</div>
      <div class="lab"><b>Token odds</b> — ridge logistic, 5-fold held-out on the
      ${E.odds.universe} tokenized-or-eligible protocols (${E.odds.launched} record a token).
      Features: log age, TVL, chains, 7-day growth, category rate, age window.</div></div>
    <div class="card"><div class="big">200 bootstrap refits</div>
      <div class="lab"><b>Rank ranges</b> — every row shows its P10–P90 rank when the peer set is
      resampled and the value model refit. A tight range is a rank you can trust; a wide one is a coin flip.</div></div>
  </div>
  <p class="rejected"><b>Tested and rejected:</b> adding 7-day growth to implied value drops it to
  WF ×${E.rejected_growth.wf.toFixed(2)} / LOO ×${E.rejected_growth.loo.toFixed(2)}; adding
  time-without-token drops it to WF ×${E.rejected_age.wf.toFixed(2)} / LOO ×${E.rejected_age.loo.toFixed(2)}.
  So TVL carries implied value, while growth and age do their work in the odds model and in every
  detail view below — measured, not assumed.</p>`;

// ---------------------------------------------------------- board
const COLUMNS = [
  ['rank', '# (P10–P90)'], ['name', 'Protocol'], ['implied_value_usd', 'Implied'],
  ['odds', 'Odds'],
  ['tvl_usd', 'TVL'], ['change_7d', '7d'], ['age_days', 'Age'], ['verdict', 'Verdict'],
];
let sortKey = 'rank'; let sortDir = 1; let selected = R.rows[0].slug;

$('headrow').innerHTML = COLUMNS.map(([key, label]) =>
  `<th data-key="${key}" title="Sort by ${label}">${label}</th>`).join('');
document.querySelectorAll('#headrow th').forEach((th) => {
  th.addEventListener('click', () => {
    const key = th.dataset.key;
    if (sortKey === key) sortDir = -sortDir;
    else { sortKey = key; sortDir = key === 'name' || key === 'rank' ? 1 : -1; }
    render();
  });
});

const cats = [...new Set(R.rows.map((r) => r.category))].sort();
$('fcat').innerHTML = '<option value="">All categories</option>' +
  cats.map((c) => `<option>${esc(c)}</option>`).join('');
for (const id of ['q', 'fcat', 'fverdict', 'fodds', 'fwl']) {
  $(id).addEventListener('input', render);
  $(id).addEventListener('change', render);
}

function visibleRows() {
  const q = $('q').value.trim().toLowerCase();
  const cat = $('fcat').value; const verdict = $('fverdict').value;
  const minOdds = Number($('fodds').value); const wlOnly = $('fwl').checked;
  const rows = R.rows.filter((r) =>
    (!cat || r.category === cat) &&
    (!verdict || r.farm.verdict === verdict) &&
    r.odds >= minOdds && (!wlOnly || r.watchlist) &&
    (!q || `${r.name} ${r.category} ${r.chains.join(' ')}`.toLowerCase().includes(q)));
  const val = (r) => sortKey === 'verdict' ? r.farm.verdict
    : sortKey === 'name' ? r.name.toLowerCase() : (r[sortKey] ?? -Infinity);
  return rows.sort((a, b) => {
    const va = val(a); const vb = val(b);
    return (va < vb ? -1 : va > vb ? 1 : a.rank - b.rank) * sortDir;
  });
}

function render() {
  document.querySelectorAll('#headrow th').forEach((th) => {
    th.classList.toggle('sorted', th.dataset.key === sortKey);
    th.textContent = COLUMNS.find(([k]) => k === th.dataset.key)[1] +
      (th.dataset.key === sortKey ? (sortDir === 1 ? ' ↑' : ' ↓') : '');
  });
  const rows = visibleRows();
  $('count').textContent = `${rows.length} of ${R.ranked} shown`;
  $('tbody').innerHTML = rows.map((r) => `
    <tr data-slug="${esc(r.slug)}" class="${r.slug === selected ? 'sel' : ''}">
      <td><span class="rank">#${r.rank}</span> <span class="rng">(${r.rank_lo}–${r.rank_hi})</span></td>
      <td><span class="name">${esc(r.name)}</span>${r.watchlist ? '<span class="wl">watchlist</span>' : ''}
        <span class="cat">${esc(r.category)} · ${esc(r.chains.slice(0, 3).join(', '))}${r.chains.length > 3 ? ` +${r.chains.length - 3}` : ''}</span></td>
      <td><b>${usd(r.implied_value_usd)}</b></td>
      <td><span class="bar"><i style="width:${Math.round(r.odds * 100)}%"></i></span>${Math.round(r.odds * 100)}%</td>
      <td>${usd(r.tvl_usd)}</td>
      <td>${pct(r.change_7d)}</td>
      <td>${age(r.age_days)}</td>
      <td><span class="verdict v-${r.farm.verdict.replace(/ /g, '')}">${r.farm.verdict}</span></td>
    </tr>`).join('');
  document.querySelectorAll('#tbody tr').forEach((tr) => {
    tr.addEventListener('click', () => { selected = tr.dataset.slug; render(); });
  });
  renderDetail(R.rows.find((r) => r.slug === selected) || rows[0] || R.rows[0]);
}

// ---------------------------------------------------------- detail view
function renderDetail(r) {
  if (!r) { $('detail').innerHTML = '<p class="note">No protocol matches the filters.</p>'; return; }
  const f = r.farm;
  const sensRows = [100, 1000, 10000].map((cap) => {
    const cells = [1, 5, 10].map((share) => {
      const cell = f.sensitivity.find((s) => s.capital === cap && s.share_pct === share);
      return `<td>${usd(cell.ev_usd)}</td>`;
    }).join('');
    return `<tr><td>${usd(cap)}</td>${cells}</tr>`;
  }).join('');
  $('detail').innerHTML = `
    <h2>#${r.rank} ${esc(r.name)} <span class="verdict v-${f.verdict.replace(/ /g, '')}">${f.verdict}</span></h2>
    <p class="meta">${esc(r.category)} · ${esc(r.chains.join(', '))} ·
      ${r.watchlist ? 'on the ≥$50M watchlist' : 'below the watchlist floor — the radar found it anyway'} ·
      records no token in the snapshot</p>
    <div class="kpis">
      <div class="kpi"><div class="v">${usd(r.implied_value_usd)}</div>
        <div class="k">Implied value (${r.multiple.toFixed(2)}× TVL, band ${usd(r.band_lo_usd)}–${usd(r.band_hi_usd)})</div></div>
      <div class="kpi"><div class="v">${Math.round(r.odds * 100)}% odds</div>
        <div class="k">Token odds · odds×value ${usd(r.expected_usd)}</div></div>
      <div class="kpi"><div class="v">${usd(r.tvl_usd)} TVL</div>
        <div class="k">7-day growth ${r.change_7d === null ? 'unreported' : `${r.change_7d >= 0 ? '+' : ''}${r.change_7d.toFixed(1)}%`}</div></div>
      <div class="kpi"><div class="v">${age(r.age_days)}</div>
        <div class="k">Running with no token recorded · rank P10–P90 ${r.rank_lo}–${r.rank_hi}</div></div>
    </div>
    <h3>Farm plan — ${usd(f.capital_usd)} over ${f.weeks} weeks</h3>
    <ol>${r.farm_steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
    <p class="note">Economics: odds-weighted EV <b>${usd(f.ev_usd)}</b> vs ~$${f.cost_usd} gas +
    $${f.hurdle_usd} T-bill hurdle (4.3%/yr on locked capital). Assumes 5% of implied value is ever
    distributed to farmers and your pool share is capital / (capital + 5% of TVL) — change either
    assumption in the table below before trusting the verdict.</p>
    <h3>Sensitivity — EV by capital × farmer-pool share</h3>
    <table class="sens"><thead><tr><th>Capital</th><th>1% share</th><th>5% share</th><th>10% share</th></tr></thead>
    <tbody>${sensRows}</tbody></table>
    <h3>Why this rank</h3>
    <p class="note">Implied value follows TVL through the size curve (β<sub>size</sub> ${E.beta_size},
    β<sub>curve</sub> ${E.beta_curve}, shrunk ×0.6). Its 7-day growth and ${age(r.age_days)} without a
    token were tested inside implied value and rejected held-out (cover panel), so they move the
    ${Math.round(r.odds * 100)}% odds and this verdict instead of inflating the headline number.</p>`;
}

// ---------------------------------------------------------- method + live set-aside
$('method').innerHTML = `
  <h2>Method, in one screen</h2>
  <p><b>Universe.</b> All ${R.accounted} snapshot protocols are accounted for: ${R.live_count} record a
  token and are set aside below; wrapped/staked/bridged products and CEX/Bridge/Liquid-Staking
  categories are excluded as derivatives of tokens that already trade; the remaining ${R.ranked}
  pre-token protocols are ranked, including every one of the ${R.watchlist} watchlist protocols
  (TVL ≥ $50M floor — a floor, never a ceiling).</p>
  <p><b>Value.</b> Peers are the ${R.peers} live protocols with mcap &gt; 0 and TVL ≥ $5M;
  <code>log(clamp(mcap/TVL, 0.02, 2))</code> is fit by IRLS-L1 (median regression, robust to the
  long right tail) on centred <code>log10 TVL</code> plus a shrunk quadratic size curve, features
  clipped to the train range. Walk-forward ×${E.value.wf.toFixed(2)} and leave-one-out
  ×${E.value.loo.toFixed(2)} against the median baseline — both recomputed from the snapshot on
  every run, so the cover can only quote the code that produced this board.</p>
  <p><b>Growth and age, honestly.</b> The brief names TVL, 7-day growth and time-without-token.
  All three were tested: growth (WF ×${E.rejected_growth.wf.toFixed(2)}) and age
  (WF ×${E.rejected_age.wf.toFixed(2)}) each make held-out value prediction worse, so neither is
  multiplied into implied value. Both are features of the odds model and printed on every row and
  detail view, where they change what you should <i>do</i> rather than flattering what it is worth.</p>
  <p><b>Odds.</b> Ridge logistic regression on the ${E.odds.universe} tokenized-or-eligible
  protocols (derivatives excluded from both classes, so the model never learns “bridges have
  tokens”), 5-fold held-out AUC ${E.odds.auc.toFixed(3)}, Brier ${E.odds.brier.toFixed(3)}.
  Odds never re-rank the board — rank is implied value — they price the farm plan.</p>
  <p><b>Farm economics.</b> Pro-rata, odds-weighted, hurdle-framed: EV assumes 5% of implied value
  reaches farmers and your share is capital/(capital + 5% of TVL); cost is gas for 14 transactions
  on the cheapest chain plus a 4.3%/yr T-bill hurdle on locked capital. The sensitivity table in
  each detail view shows how the verdict moves if those assumptions are wrong.</p>`;

$('live').innerHTML = `
  <h2>Already trading — set aside, not ranked (${R.live_count} protocols record a token)</h2>
  <p class="note">The radar's job is what has not launched yet. These are the largest live peers the
  value model learned from; they are shown so the separation is auditable, never mixed into the board.</p>
  <div class="livegrid">${R.live.slice(0, 12).map((p) => `
    <div class="livecard"><b>${esc(p.name)}</b>${p.symbol ? ` (${esc(p.symbol)})` : ''}
      <span>${esc(p.category)} · mcap ${p.mcap_usd ? usd(p.mcap_usd) : '—'} · TVL ${usd(p.tvl_usd)}${p.multiple ? ` · ${p.multiple}×` : ''}</span></div>`).join('')}
  </div>`;

render();

// Deep links: ?slug=<slug> preselects a protocol; #board / #detail scroll to it.
const params = new URLSearchParams(location.search);
if (params.get('slug') && R.rows.some((r) => r.slug === params.get('slug'))) {
  selected = params.get('slug');
  render();
}
// ?view=board / ?view=detail: compact deep-link views (evidence cover hidden).
if (params.get('view')) document.body.classList.add('compact');
