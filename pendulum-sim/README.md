# Pendulum Simulation

A browser-based pendulum simulator built with Bun, in a full-window layout
with two views: the simulation itself, and a live energy-plots view. Motion is
integrated with classic fourth-order Runge–Kutta (RK4) using adaptive
sub-stepping (960 Hz base rate, shrinking the step to at most 0.01 rad of
rotation per step — down to 3840 Hz — whenever links move fast, so energy
stays accurate through violent chaotic whips).

It simulates an **n-link pendulum** (1–6 point masses on massless rigid
links, hinged in a chain from a fixed pivot — the classic chaotic multi-link
system). The equations come from the Lagrangian
`ℒ = Σ ½mᵢvᵢ² − Σ mᵢghᵢ` and are integrated in matrix form
`M(θ)·θ̈ + bias(θ,ω) + damping·M·ω = 0`, solved by Gaussian elimination at
every RK4 stage. For n = 1 this reduces exactly to the familiar
`θ″ = −(g/L)·sin θ − c·ω`.

## Views

Switch with the tabs at the top. The simulation keeps running (and recording)
in the background whichever view you're on.

### Pendulum

- The stage fills the whole window, with the chain hanging from a stand so
  the masses' full range of motion — including loops over the top — stays in
  frame.
- **Length slider** (0.40–2.00 m total, split equally over the links) and a
  **Links n slider** (1–6) in the bottom control bar. Changing n preserves
  the existing links' angles/velocities and appends new links continuing the
  motion. Gravity (1–25 m/s²) and damping sliders, optional per-mass trails,
  pause/reset, and compact θ₁ / ω₁ / time chips overlaid on the stage.
- **Drag any mass** (they're numbered and colour-coded) with mouse or touch.
  The hand is modelled as a *bounded spring-damper grip* on the grabbed link
  (near-critically damped, ~38 rad/s, with a clamped maximum acceleration
  and analytic velocity feedforward from both the pointer velocity and the
  previous joint's velocity), applied as a torque through the coupled
  equations — so while you hold one mass, **every other link keeps
  simulating under gravity**, and the grabbed bob tracks the pointer closely
  (settling within a fraction of a degree when held still). A hard kinematic pin
  was tried first and removed: pinning a link to a moving pointer forms a
  feedback loop through the upstream joints that pumps energy in and whips
  the chain chaotically. Flick and release to throw the grabbed mass — the
  rest of the chain carries on from wherever the interaction left it.
  Holding a middle mass still while the upstream links swing is a great way
  to feel the coupling.
- Beyond n ≈ 2 the motion is chaotic: tiny changes amplify exponentially,
  which is why dragging and releasing is so unpredictable (and fun) at n = 3+.

### Lagrangian & Hamiltonian

Real-time scrolling plots (last 20 s) of the two energy functions, with each
bob 1 kg, summed over all masses:

```
T = Σ ½mᵢvᵢ²          (kinetic energy)
V = Σ mᵢ·g·hᵢ         (potential, hᵢ = height above the all-down state)
ℒ = T − V             (Lagrangian)
ℋ = T + V             (Hamiltonian = total energy)
```

- **Undamped and untouched, ℋ is a flat line** (RK4 conserves it to <10⁻⁵
  relative over chaotic 8 s runs) while ℒ swings around.
- **Drag a mass, change n/L/g, or add damping** and watch ℋ move: dragging
  does work through the spring-hand torque, damping drains energy.
- The chart timeline advances while the pendulum runs or is being dragged and
  freezes while paused. Reset (or changing n) clears the plot history.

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

The suite covers `public/physics.js` directly:

- Single-link behaviour unchanged: derivative signs, RK4 purity, energy
  conservation, measured period vs `2π√(L/g)`.
- n-link accelerations match the textbook double-pendulum equations to
  machine precision; n = 1 array form matches the legacy step exactly.
- Chaotic n = 3: ℋ conserved to <10⁻⁵ relative over 8 s at 480 Hz (a strong
  check on the Coriolis terms), ℒ not conserved; damping drains ℋ.
- External (hand) torques enter through the mass matrix (`M·Δα = τ`), a
  constant torque spins a free link at exactly τ/(mL²), and the driven-link
  constraint API still solves the remaining links coupled.
- ℒ/ℋ identities (ℋ−ℒ = 2V, ℋ+ℒ = 2T), forward kinematics, and the
  angle/offset helpers the dragging relies on.

## Project structure

- `server.js` — small Bun static file server
- `public/index.html` — UI layout (tabbed Pendulum / energies views)
- `public/styles.css` — styles
- `public/app.js` — canvas rendering, adaptive-step loop, sliders, spring-hand
  dragging of any mass, ℒ/ℋ recording and chart drawing
- `public/physics.js` — pure pendulum maths: RK4, single- and n-link
  equations (mass matrix + Gaussian solve), constrained-link support,
  energies/Lagrangian/Hamiltonian, geometry helpers
- `test/physics.test.js` — `bun test` suite for `physics.js`

## Notes

- **Model**: point masses on massless, rigid, frictionless links (the
  standard chaotic n-pendulum), in uniform gravity, with optional
  mass-matrix-proportional viscous damping (`θ̈` gets a `−c·ω`-style term;
  c = 0 is frictionless). Air resistance, link flex, and joint friction
  beyond the damping slider are not modelled.
- All bobs are 1 kg (motion of the chain *does* depend on relative masses in
  general, but here they're equal); V is zero when every link hangs straight
  down, so ℋ ≥ 0.
- While you hold a mass, the rest of the chain simulates in real time and
  your Pause/Resume state is preserved — releasing while paused leaves the
  whole chain frozen with the throw velocity stored on the grabbed link.
- Changing the length doesn't rescale the view — the pixel-to-metre scale is
  fixed from the maximum total length and the stage geometry, so you can see
  the chain grow and shrink inside its stand.
- The small-angle period `T ≈ 2π√(L/g)` (in the physics helpers/tests) is a
  single-link concept; for n > 1 the chain has n normal-mode frequencies
  (e.g. ω² = (g/l)(2 ± √2) for an equal double pendulum) before chaos takes
  over at larger amplitudes.
