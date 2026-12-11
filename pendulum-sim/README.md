# Pendulum Simulation

A browser-based pendulum simulator built with Bun, in a full-window layout
with two views: the simulation itself, and a live energy-plots view. Motion is
integrated with the adaptive Dormand–Prince 5(4) pair (DP5(4), `public/adaptive.js`):
the step adapts from an embedded error estimate (rtol 1e-9, atol 1e-11), is
capped at 1/960 s and at 0.01 rad of rotation per step, and can shrink to
1/15360 s during violent chaotic whips. Frame time is consumed exactly —
nothing is ever dropped — and accepted angles are wrapped to (−π, π] so
trig accuracy and error scaling stay bounded no matter how often a link
loops over the top. Measured against a tight-tolerance reference this holds
ℋ to ~1e-10 relative over 60 s of chaotic n = 3 motion (the previous
angle-capped fixed-step RK4 drifted ~50× more at the same base rate).

It simulates an **n-link pendulum** (1–6 point masses on massless rigid
links, hinged in a chain from a fixed pivot — the classic chaotic multi-link
system). The equations come from the Lagrangian
`ℒ = Σ ½mᵢvᵢ² − Σ mᵢghᵢ` and are integrated in matrix form
`M(θ)·θ̈ + bias(θ,ω) + damping·M·ω = 0`, solved by Gaussian elimination at
every integrator stage. For n = 1 this reduces exactly to the familiar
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
- The hand torque is evaluated **inside the integrator's derivative
  function, at every RK stage state and stage time**, with the pointer
  position linearly interpolated between pointer events
  (`public/hand.js`, `simDerivatives` in `public/app.js`). This matters:
  freezing the torque (or the pointer) at step-start values turns the
  forcing into a lagged sample-and-hold input, which scripted-drag
  benchmarks showed costs ~two orders of magnitude of trajectory accuracy
  through a chaotic whip — at identical tracking quality (mean tracking
  error ≈ 0.016 rad either way).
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

- **Undamped and untouched, ℋ is a flat line** (DP5(4) conserves it to
  ~10⁻¹⁰ relative over 60 s chaotic runs) while ℒ swings around.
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

The suite covers `public/physics.js`, `public/adaptive.js` and
`public/hand.js` directly:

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
- Adaptive stepper: one DP5(4) step matches a fine RK4 reference, the
  derivative sees each stage's own time, frame time is consumed exactly
  (even when steps are rejected or links whip at high g), angles stay
  wrapped during zero-g looping, and ℋ drift is <10⁻⁸ relative over 10 s
  of chaotic n = 3 motion.
- Spring hand: torque sign/clamp, stage-state sensitivity, held-still
  settling to <0.02 rad, and a scripted circular drag whose trajectory
  with 60 Hz-interpolated pointer samples stays ≫5× closer to a
  continuous-input reference than the old sample-and-hold forcing.

## Project structure

- `server.js` — small Bun static file server
- `public/index.html` — UI layout (tabbed Pendulum / energies views)
- `public/styles.css` — styles
- `public/app.js` — canvas rendering, pointer handling (with the sample
  buffer the integrator interpolates), sliders, `simDerivatives` wiring
  physics + hand into the adaptive controller, ℒ/ℋ recording and charts
- `public/adaptive.js` — adaptive Dormand–Prince 5(4) stepper: time-aware
  stage derivatives, error-controlled steps with angle/step caps, exact
  frame-time consumption, per-step angle wrapping
- `public/hand.js` — the bounded spring-damper drag law (pure, headless-testable)
- `public/physics.js` — pure pendulum maths: RK4 (kept as the fixed-step
  reference stepper), single- and n-link equations (mass matrix + Gaussian
  solve), constrained-link support, energies/Lagrangian/Hamiltonian,
  geometry helpers
- `test/physics.test.js`, `test/adaptive.test.js`, `test/hand.test.js` —
  `bun test` suites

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
