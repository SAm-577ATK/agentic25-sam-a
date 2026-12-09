# Stock Trading Simulator (GBM)

A small browser-based stock trading simulator built with Bun. Prices are generated using **Geometric Brownian Motion (GBM)**, and you can tune the model parameters with sliders while practicing buy/sell decisions.

## What it does

- Simulates a stock price path with GBM:
  - `S(t+Δt) = S(t) * exp((μ - σ²/2)Δt + σ√Δt * Z)`, where `Z ~ N(0,1)`
- Adjustable parameters (sliders):
  - Starting price
  - Drift (μ, annual)
  - Volatility (σ, annual)
  - Time step (Δt, trading days per tick)
  - Tick speed (ticks per second)
- Trading simulator:
  - Start with cash, buy/sell shares at the current simulated price
  - Portfolio stats (cash, shares, holdings, net worth, P&L, avg buy price)
  - Trade history
- Live price chart (canvas) with average buy price marker

This is a teaching/demo simulator, not financial advice and not a real market.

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

## Project structure

- `server.js` - small Bun static file server
- `public/index.html` - UI layout
- `public/styles.css` - styles
- `public/app.js` - GBM simulation, chart, and trading logic

## Notes

- Drift and volatility are interpreted as annualized values.
- The simulation uses 252 trading days/year when converting `Δt` from days to years.
- Parameter changes apply to future ticks; use "Reset simulation" to start a fresh path from the chosen starting price.
