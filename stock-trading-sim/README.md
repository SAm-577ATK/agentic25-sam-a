# Stock Trading Simulator

A browser-based multi-asset trading simulator built with Bun. Trade **stocks,
basket ETFs and options** on a simulated market whose prices follow a
jump-diffusion model with stochastic (GARCH) volatility, fat-tailed shocks,
cross-asset correlation and bull/bear regimes — a much more realistic cousin
of the original single-asset Geometric Brownian Motion demo.

## What it does

- **Universe of 9 assets** (click any row in the Universe table to chart/trade it):
  - 6 stocks — NOVA (tech), HELX (biotech), BANC (financials), ENRG (energy),
    RETL (retail), UTIL (utilities) — each with its own drift, volatility,
    market beta, dividend yield and bid/ask spread.
  - **MKTX Market 500 ETF** and **TECX Tech & Growth ETF** — *basket* ETFs whose
    price is a scaled weighted sum of constituent stock prices (e.g. MKTX =
    5 × (0.28·NOVA + 0.07·HELX + …)). They diversify and correlate with the
    market by construction, and constituent dividends pass through to holders.
  - **BNDX Treasury Bond ETF** — a low-volatility, mean-reverting-to-par asset
    with a higher dividend yield.
- **Options** on any stock and on MKTX/TECX: long European calls/puts priced
  with Black–Scholes (risk-free rate + dividend yield + a smile-adjusted
  volatility taken from the underlying's current GARCH volatility). 1 contract
  = 100 shares. Shows premium, delta, gamma, theta/day, vega and breakeven.
  Contracts cash-settle automatically at intrinsic value on expiry
  (long-only: buy to open, sell to close; max loss = premium paid).
- **Portfolio**: cash, multiple stock/ETF holdings (avg cost, P&L each),
  option holdings (mark-to-market P&L), net worth, realised P&L.
- **Trading costs**: bid/ask spreads (per asset) and a per-trade commission
  slider. Buys execute at the ask, sells at the bid.
- **Dividends**: paid quarterly (every 63 sim days). The price goes ex-dividend
  and cash is credited to holders — including pass-through from stocks inside
  basket ETFs you hold.
- **Live chart** with volume bars (volume rises with |return|), your average-cost
  line for the selected asset, current σₜ and bid/ask.
- **Trade & event history** covering buys, sells, dividends and option settlements.

## The price model

Each directly-simulated asset follows, per daily sub-step,

```
dlnS = (μ_eff − σₜ²/2 − λk)·dt + σₜ·√dt·Z + jumps
```

where the pieces that make it more realistic than plain GBM are:

- **Fat tails** — `Z` is a standardised Student-t draw (slider: Normal, t₁₂,
  t₈, t₅, t₃) instead of always Normal, so crashes are more frequent than GBM predicts.
- **Jumps** — Poisson arrivals (intensity λ/yr, slider) with Normal jump sizes
  centred slightly below zero (−0.35·σ_J), minus the E[e^J−1] compensator so
  the drift is preserved.
- **GARCH(1,1) volatility clustering** — `σ²ₜ₊₁ = ω + α·r² + β·σ²ₜ` around the
  asset's base volatility. Big moves raise σₜ for a while ("volatility
  clustering"); slider sets persistence (0 = constant σ = plain GBM).
- **Correlation** — a shared market shock is mixed with an idiosyncratic shock
  using each asset's beta and the global correlation ρ slider, so assets move
  together to a tunable degree. Correlations *rise* in bear regimes.
- **Market regimes** — a 3-state Markov chain (Bull / Normal / Bear) shifts
  drift, volatility, jump intensity and correlation. Bear regimes: drift
  −18%·β, vol ×1.7, jumps ×3, correlation +0.25. Shown in the header badge.
- **Mean reversion** for BNDX only (pull toward par), as befits a bond fund.

Ticks are subdivided into ~daily sub-steps internally, so Δt up to 10 days/tick
is handled with daily updates to volatility, jumps and regimes.

**Presets** (top of the Model panel):

| Preset | What it sets |
|---|---|
| Textbook GBM | No jumps, Normal shocks, constant σ, no regimes, ρ=0; selected asset μ=8%, σ=25% (the original demo) |
| Realistic (default) | t₅ shocks, λ=0.3 jumping, GARCH 90% persistence, regimes on, ρ=45% |
| Stressed | t₃ shocks, λ=1.2, GARCH 96%, ρ=65%, selected asset vol ×1.35 |

## Run locally

From this folder:

```bash
bun install
bun run dev
```

Then open the URL printed in the terminal (default: `http://localhost:3000`).

For a non-watch run:

```bash
bun run start
```

## Tests

The model/pricing maths lives in `public/model.js` with no DOM dependencies,
so it is unit-tested directly:

```bash
bun test
```

Tests cover the random generators (Normal/Student-t/Poisson moments),
Black–Scholes against textbook values and put–call parity, the vol smile,
GARCH shock response/decay, long-run path sanity (prices stay positive with
jumps + fat tails), regime transitions, basket-ETF pricing and strike/expiry
generation.

## Project structure

- `server.js` — small Bun static file server
- `public/index.html` — UI layout
- `public/styles.css` — styles
- `public/app.js` — simulation orchestration, chart, trading & options UI
- `public/model.js` — pure model + Black–Scholes maths (rng, fat tails, jumps,
  GARCH, regimes, asset universe, option strikes/expiries)
- `test/model.test.js` — `bun test` suite for `model.js`

## Notes & limitations

- Drift/volatility are annualised; 252 trading days/year. "Reset simulation"
  starts a fresh path with a new random seed (shown in the Model panel) from
  each asset's starting price; your portfolio is kept.
- **Textbook GBM is a special case** of the model (preset above): constant σ,
  Normal shocks, no jumps/regimes.
- Basket ETFs are *derived* prices, so their μ/σ sliders are disabled (shown
  as the weighted constituent values); edit a constituent stock instead.
- Options are a teaching simplification: European-style, long-only, no early
  exercise, assignment, margin or short selling; the vol smile is a fixed
  skew/curvature formula on the underlying's current GARCH vol; expiries fall
  every 30 sim days. If a tick jumps past expiry, settlement uses the
  end-of-tick price.
- Dividends are approximated as a flat quarterly payout of yield/4 with an
  ex-div price drop (Black–Scholes uses the same yield as a continuous q).
- Volume is synthetic (rises with |return|).
- This is a teaching/demo simulator, not financial advice and not a real market.
