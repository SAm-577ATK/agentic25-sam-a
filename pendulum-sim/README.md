# Pendulum Simulation

A browser-based simple pendulum built with Bun. The motion is integrated with
classic fourth-order Runge–Kutta (RK4) at a fixed 480 Hz sub-step, the rod
length is set with a slider, and the bob can be dragged around with the mouse
(or a finger) — flick it and let go to throw it.

## What it does

- **RK4 integration** of the pendulum equations
  `θ″ = −(g/L)·sin θ − c·ω` with state `(θ, ω)` (angle from the downward
  vertical, and angular velocity). The pure maths lives in `public/physics.js`
  with no DOM dependencies.
- **Length slider** (0.40–2.50 m) — changes the rod live, mid-swing if you
  like. A longer rod swings more slowly: the small-angle period
  `T ≈ 2π√(L/g)` is shown in the readouts and really does scale with √L.
- **Draggable bob** — grab the mass and pull it around (it's projected onto
  the rod's circle, so the rod length always matches the slider). Your hand's
  angular speed over the last ~120 ms becomes the pendulum's ω on release, so
  flicking throws the bob — fast enough and it loops over the top. Holding
  still before letting go releases it gently from rest. Dragging works with
  mouse and touch (Pointer Events).
- **Gravity slider** (1–25 m/s²) — Moon-ish to Jupiter-ish, plus a
  **damping slider** (0 = undamped) and an optional fading trail.
- **Live readouts** — angle θ (with an on-canvas arc), angular velocity ω,
  small-angle period, specific energy E/m, and simulation time. Pause preserves
  your drag state; "Reset swing" restarts from ~52°.

## Run locally

From this folder:

```bash
bun install
bun run dev
```

Then open the URL printed in the terminal (default: `http://localhost:3001`).

For a non-watch run:

```bash
bun run start
```

## Tests

```bash
bun test
```

The suite covers `public/physics.js` directly: derivative signs (including
damping), RK4 not mutating its input, energy conservation to <10⁻⁶ relative
over 20 s undamped (the classic check that RK4 doesn't gain/lose energy the way
explicit Euler does), full-loop swings, damping draining energy, the measured
period matching `2π√(L/g)` for small swings and exceeding it for large ones,
and the angle/offset helpers the dragging relies on.

## Project structure

- `server.js` — small Bun static file server
- `public/index.html` — UI layout
- `public/styles.css` — styles
- `public/app.js` — canvas rendering, fixed-step loop, sliders, drag & throw
- `public/physics.js` — pure RK4 pendulum maths (`rk4Step`, derivatives,
  period, energy, geometry helpers)
- `test/physics.test.js` — `bun test` suite for `physics.js`

## Notes

- The shown period is the *small-angle* approximation. Real large-angle swings
  are slower (the period grows with amplitude) — try dragging the bob up near
  horizontal and compare against the readout.
- While you hold the bob, integration pauses but your Pause/Resume state is
  preserved; on release the estimated throw velocity always applies.
- Changing the length rescales nothing visually except the rod itself: the
  pixel-to-metre scale is fixed from the maximum length, so you can see the
  rod grow and shrink.
