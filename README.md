# Token Radar v7

[![make.fun bounty](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/febry10/token-radar-v7/rank.svg)](https://make.fun/bounty/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/febry10/token-radar-v7/reward.svg)](https://make.fun/bounty/token-radar-01)

Entry for the [make.fun](https://make.fun/bounty/token-radar-01) bounty
"Build the best token launch radar". New to make.fun? Referral code: `xttqesbf`.

**Size-curve value WF ×1.28, odds AUC 0.831/Brier 0.156 held-out, bootstrap
rank ranges, evidence-first cover.**

758 protocols accounted for, 198 pre-token protocols ranked by implied launch
value, all 40 watchlist protocols covered, 416 already-trading protocols set
aside and shown separately. Every validation number is recomputed from the
sealed snapshot on each run, so the dashboard can only quote the code that
produced the board.

## Method

- **Value** — peers are the 128 live protocols with mcap > 0 and TVL ≥ $5M.
  `log(clamp(mcap/TVL, 0.02, 2))` is fit by IRLS-L1 (median regression) on
  centred `log10 TVL` plus a shrunk quadratic size curve. Held-out:
  walk-forward **×1.2781** and leave-one-out **×1.1814** against the
  train-median baseline (MAE 1.1368/1.2327 vs 1.4529/1.4563, log space).
- **Growth and age, tested honestly** — the brief names TVL, 7-day growth and
  time-without-token. Adding growth to implied value drops it to WF ×1.11 /
  LOO ×1.16; adding age drops it to WF ×1.28 / LOO ×1.16. Neither is
  multiplied into implied value; both are features of the odds model and
  printed on every row and detail view.
- **Odds** — ridge logistic regression on the 614 tokenized-or-eligible
  protocols (derivatives excluded from both classes), deterministic 5-fold
  held-out **AUC 0.8305, Brier 0.1563**. Features: log age, age-missing,
  log TVL, chain reach, 7-day momentum, category rate, age window.
- **Rank ranges** — 200 seeded bootstrap refits of the peer set give each row
  a P10–P90 rank range.
- **Farm plans** — concrete steps with cost and time per protocol, pro-rata
  odds-weighted EV (5% of implied value to farmers, share =
  capital/(capital + 5% of TVL)), gas on the cheapest chain, a 4.3%/yr T-bill
  hurdle on locked capital, and a capital × share sensitivity table
  ($100/$1k/$10k × 1%/5%/10%) in every detail view.

Implied value is this entry's own claim about what a launch would be worth if
the record stayed as it is — not a prediction that a token will launch.

## Run

Node 22+, no dependencies, no network:

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
# writes out/board.json, out/data.js, out/dashboard/, out/screenshots/, out/dossier.json
```

Open `out/dashboard/index.html` in a browser. Deep links: `?view=board`,
`?view=detail&slug=veda`.

## Layout

- `main.ts` — entrypoint: snapshot → board + data + dashboard + dossier
- `lib/model.ts` — value model, odds model, validation, bootstrap, farm plans
- `dashboard/` — static page (evidence cover, sortable/filterable board, detail view)
- `screenshots/` — evidence cover, board, detail/farm
- `vendor/makefun-board.ts` — make.fun's dossier library, copied from the kit

MIT licensed.
