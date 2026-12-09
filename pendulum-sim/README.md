# Pendulum Simulation

A browser-based simple pendulum built with Bun, in a full-window layout with
two views: the simulation itself, and a live energy-plots view. The motion is
integrated with classic fourth-order Runge–Kutta (RK4) at a fixed 480 Hz
sub-step; the rod length is set with a slider; and the bob can be dragged
around with the mouse (or a finger) — flick it and let go to throw it.

## Views

Switch with the tabs at the top. The simulation keeps running (and recording)
in the background whichever view you're on.

### Pendulum

- The stage fills the whole window, with the pendulum hanging from a stand so
  the bob's full circular path — including loops over the top — stays in frame.
- **Length slider** (0.40–2.00 m) in the bottom control bar — changes the rod
  live, mid-swing if you like. A longer rod swings more slowly:
  `T ≈ 2π√(L/g)`.
- **Draggable bob** — grab the mass and pull it around (it's projected onto
  the rod's circle, so the rod length always matches the slider). Your hand's
  angular speed over the last ~120 ms becomes the pendulum's ω on release, so
  flicking throws the bob; holding still first lets go gently.
- Gravity (1–25 m/s²) and damping sliders, optional trail, pause/reset, and
  compact θ / ω / time chips overlaid on the stage.

### Lagrangian & Hamiltonian

Real-time scrolling plots (last 20 s) of the two energy functions for a
1 kg bob, with T, V, ℒ and ℋ values shown live:

```
T = ½mL²ω²            (kinetic energy)
V = mgL(1 − cos θ)    (potential energy, zero at the bottom)
ℒ = T − V             (Lagrangian)
ℋ = T + V             (Hamiltonian = total energy)
```

- **Undamped and untouched, ℋ is a flat line** (RK4 conserves it) while ℒ
  oscillates between −ℋ at the turning points and +ℋ at the bottom.
- **Drag the bob, change L or g, or add damping** and watch ℋ move: dragging
  injects/removes energy, damping drains it, lengthening the rod raises V.
- The chart timeline advances while the pendulum runs or is being dragged and
  freezes while paused. "Reset swing" clears the plot history.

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
over 20 s undamped, full-loop swings, damping draining energy, the measured
period matching `2π√(L/g)` for small swings and exceeding it for large ones,
the Lagrangian/Hamiltonian identities (ℋ−ℒ = 2V, ℋ+ℒ = 2T; ℒ = ±ℋ at turning
points and the bottom; ℋ conserved while ℒ swings between ±ℋ), and the
angle/offset helpers the dragging relies on.

## Project structure

- `server.js` — small Bun static file server
- `public/index.html` — UI layout (tabbed Pendulum / energies views)
- `public/styles.css` — styles
- `public/app.js` — canvas rendering, fixed-step loop, sliders, drag & throw,
  ℒ/ℋ recording and chart drawing
- `public/physics.js` — pure RK4 pendulum maths (`rk4Step`, derivatives,
  period, energies, Lagrangian/Hamiltonian, geometry helpers)
- `test/physics.test.js` — `bun test` suite for `physics.js`

## Notes

- The bob's mass is fixed at 1 kg for the ℒ/ℋ plots (the motion itself is
  mass-independent). V is referenced to zero at the lowest point, so
  ℋ ≥ 0 and equals the specific energy × m.
- The period shown by the physics helpers is the *small-angle* approximation;
  real large-angle swings are slower. You can see the amplitude effect in the
  ℒ plot: the swing period stretches as you drag the bob higher.
- While you hold the bob, integration pauses but your Pause/Resume state is
  preserved; on release the estimated throw velocity always applies.
- Changing the length doesn't rescale the view — the pixel-to-metre scale is
  fixed from the maximum length and the stage geometry, so you can see the
  rod grow and shrink inside its stand.
