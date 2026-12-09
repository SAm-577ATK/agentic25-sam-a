// Pure model + pricing functions for the trading simulator.
// No DOM access here: everything is deterministic given an injected rng,
// which lets `bun test` exercise the maths directly.

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Standard normal via Box-Muller.
export function randn(rng) {
  let u = 0;
  while (u === 0) u = rng();
  const v = rng();
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

// Gamma(shape, scale=1), Marsaglia-Tsang (with the shape<1 boost).
export function gammaSample(rng, shape) {
  if (shape < 1) {
    const u = Math.max(rng(), Number.EPSILON);
    return gammaSample(rng, shape + 1) * Math.pow(u, 1 / shape);
  }
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x = randn(rng);
    let v = 1 + c * x;
    if (v <= 0) continue;
    v = v * v * v;
    const u = rng();
    if (u < 1 - 0.0331 * x * x * x * x) return d * v;
    if (Math.log(Math.max(u, Number.EPSILON)) < 0.5 * x * x + d * (1 - v + Math.log(v))) {
      return d * v;
    }
  }
}

// Standardised Student-t draw: mean 0, variance 1 (so it drops into the
// GBM diffusion term unchanged). df = Infinity gives a normal draw.
export function randStudentT(rng, df) {
  if (!Number.isFinite(df)) return randn(rng);
  const dof = Math.max(df, 2.1);
  const z = randn(rng);
  const chi2 = 2 * gammaSample(rng, dof / 2);
  const t = z / Math.sqrt(chi2 / dof);
  return t * Math.sqrt((dof - 2) / dof);
}

// Poisson(count) for the small intensities used here (Knuth's algorithm;
// falls back to a rounded normal approximation for large lambdas).
export function poisson(rng, lambda) {
  if (lambda <= 0) return 0;
  if (lambda > 30) return Math.max(0, Math.round(lambda + Math.sqrt(lambda) * randn(rng)));
  const limit = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= rng();
  } while (p > limit && k < 1000);
  return k - 1;
}

export function normPdf(x) {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

function erf(x) {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-ax * ax);
  return sign * y;
}

export function normCdf(x) {
  return 0.5 * (1 + erf(x / Math.SQRT2));
}

// ---------------------------------------------------------------------------
// Universe of tradeable spot assets.
//
// Directly simulated assets (stocks + the bond ETF) follow the stochastic
// model in stepDirectAsset(). Basket ETFs (MKTX, TECX) are *derived*: their
// price is a scaled weighted sum of constituent stock prices, so they are
// diversified and correlated by construction, and constituent dividends pass
// through to ETF holders. That is how a real index ETF behaves.
// ---------------------------------------------------------------------------
export const ASSET_DEFS = [
  { id: "NOVA", name: "NovaTech Inc.", type: "Stock", sector: "Technology", startPrice: 180, mu: 0.12, baseVol: 0.28, divYield: 0.008, marketBeta: 1.25, spreadBps: 12, baseVolume: 4200000, optionable: true },
  { id: "HELX", name: "HelixBio Ltd.", type: "Stock", sector: "Biotech", startPrice: 95, mu: 0.10, baseVol: 0.42, divYield: 0, marketBeta: 1.1, spreadBps: 35, baseVolume: 1800000, optionable: true },
  { id: "BANC", name: "BancFirst Corp.", type: "Stock", sector: "Financials", startPrice: 65, mu: 0.07, baseVol: 0.22, divYield: 0.022, marketBeta: 1.05, spreadBps: 15, baseVolume: 2600000, optionable: true },
  { id: "ENRG", name: "EnergyPlus PLC", type: "Stock", sector: "Energy", startPrice: 55, mu: 0.06, baseVol: 0.32, divYield: 0.028, marketBeta: 0.95, spreadBps: 18, baseVolume: 2200000, optionable: true },
  { id: "RETL", name: "RetailHub Inc.", type: "Stock", sector: "Retail", startPrice: 42, mu: 0.05, baseVol: 0.26, divYield: 0.012, marketBeta: 0.9, spreadBps: 15, baseVolume: 3100000, optionable: true },
  { id: "UTIL", name: "United Utilities", type: "Stock", sector: "Utilities", startPrice: 38, mu: 0.04, baseVol: 0.16, divYield: 0.034, marketBeta: 0.45, spreadBps: 12, baseVolume: 1500000, optionable: true },
  {
    id: "MKTX", name: "Market 500 ETF", type: "ETF", sector: "Broad Market", startPrice: 0, mu: 0, baseVol: 0, divYield: 0, marketBeta: 1, spreadBps: 4, baseVolume: 9800000, optionable: true,
    basketWeights: { NOVA: 0.28, HELX: 0.07, BANC: 0.18, ENRG: 0.14, RETL: 0.18, UTIL: 0.15 }, basketScale: 5,
  },
  {
    id: "TECX", name: "Tech & Growth ETF", type: "ETF", sector: "Technology", startPrice: 0, mu: 0, baseVol: 0, divYield: 0, marketBeta: 1.2, spreadBps: 6, baseVolume: 5600000, optionable: true,
    basketWeights: { NOVA: 0.52, HELX: 0.16, BANC: 0.1, RETL: 0.22 }, basketScale: 2,
  },
  { id: "BNDX", name: "Treasury Bond ETF", type: "ETF", sector: "Fixed Income", startPrice: 100, mu: 0.03, baseVol: 0.065, divYield: 0.038, marketBeta: 0.05, spreadBps: 5, baseVolume: 7100000, optionable: false, meanReversionKappa: 0.12, parPrice: 100 },
];

export const ASSET_DEFS_BY_ID = Object.fromEntries(ASSET_DEFS.map((d) => [d.id, d]));

export function isBasket(def) {
  return Boolean(def && def.basketWeights);
}

// Price of one basket-ETF share from constituent prices: scale * sum(w_i S_i).
export function basketPrice(def, priceBySymbol) {
  let total = 0;
  for (const [symbol, w] of Object.entries(def.basketWeights)) {
    total += w * (priceBySymbol[symbol] ?? 0);
  }
  return total * def.basketScale;
}

export function basketWeighted(def, valueBySymbol) {
  let total = 0;
  for (const [symbol, w] of Object.entries(def.basketWeights)) {
    total += w * (valueBySymbol[symbol] ?? 0);
  }
  return total;
}

// ---------------------------------------------------------------------------
// Market regimes (Markov chain, daily transitions) + per-asset jump/Diffusion
// ---------------------------------------------------------------------------
export const REGIMES = [
  { id: "bull", label: "Bull", driftAdd: 0.06, volMult: 0.85, jumpMult: 0.5, corrAdd: -0.05 },
  { id: "normal", label: "Normal", driftAdd: 0, volMult: 1, jumpMult: 1, corrAdd: 0 },
  { id: "bear", label: "Bear", driftAdd: -0.18, volMult: 1.7, jumpMult: 3, corrAdd: 0.25 },
];

// Daily transition matrix (rows sum to 1). Bear episodes last ~80 trading
// days on average; bull/normal rather longer.
export const REGIME_TRANSITION_DAILY = [
  [0.995, 0.005, 0],
  [0.004, 0.992, 0.004],
  [0, 0.012, 0.988],
];

export function transitionRegime(current, rng, stepDays = 1) {
  const s = Math.min(Math.max(stepDays, 0), 1);
  const r = rng();
  // Scale the daily off-diagonal moves by the fraction of a trading day in
  // this sub-step; the remainder is the stay probability.
  const row = REGIME_TRANSITION_DAILY[current];
  const probs = [0, 0, 0];
  for (let i = 0; i < 3; i++) if (i !== current) probs[i] = row[i] * s;
  probs[current] = 1 - probs.reduce((a, b) => a + b, 0);
  let acc = 0;
  for (let i = 0; i < 3; i++) {
    acc += probs[i];
    if (r <= acc) return i;
  }
  return current;
}

// Jump sizes: slightly negative mean, scaled to the asset's volatility, so
// sudden drops are a little more common/severe than sudden jumps (skew).
export function jumpParamsForVol(baseVol) {
  const sigmaJ = Math.min(0.2, Math.max(0.05, 0.45 * baseVol));
  return { muJ: -0.35 * sigmaJ, sigmaJ };
}

export function jumpCompensator(muJ, sigmaJ) {
  return Math.exp(muJ + 0.5 * sigmaJ * sigmaJ) - 1;
}

// Map the UI "volatility clustering" slider (0..98) to GARCH(1,1) params.
// persistence 0 => alpha=beta=0 => constant volatility (plain GBM).
export function garchParamsFromPersistence(persistence) {
  if (!persistence || persistence <= 0) return { alpha: 0, beta: 0 };
  const p = Math.min(persistence, 0.98);
  const alpha = Math.min(0.08, Math.max(0.02, p * 0.15));
  return { alpha, beta: Math.max(0, p - alpha) };
}

export function garchNextVariance({ variance, baseVariance, alpha, beta, realizedVariance, maxVariance = 4 }) {
  const persistence = Math.min(alpha + beta, 0.999);
  const omega = baseVariance * (1 - persistence);
  let next = omega + alpha * realizedVariance + beta * variance;
  const floor = baseVariance * 0.04; // vol cannot collapse below 20% of base
  next = Math.min(Math.max(next, floor, 1e-8), maxVariance);
  return next;
}

/**
 * One (sub-)step of a directly simulated asset.
 *
 * log-return = (muEff - lambda*k) dt  +  sigma_t * sqrt(dt) * Z   (diffusion,
 * fat-tailed, correlated with the market via the factor mix, plus a
 * compensator term)  +  sum of jumps.
 *
 * assetState: { price, variance }   (variance = current GARCH variance)
 * params:     { muAnnual, baseVol, dtYears, marketBeta, rho, marketZ, idioZ,
 *               jumpLambdaAnnual, garchAlpha, garchBeta, volMult,
 *               meanReversionKappa, parPrice }
 * Shocks (marketZ / idioZ) are pre-drawn standardised variates so callers can
 * share the market shock across assets. Jump count/sizes are drawn from rng.
 */
export function stepDirectAsset(assetState, params, rng) {
  const dt = params.dtYears;
  const baseVol = Math.max(params.baseVol, 1e-6);
  const volMult = params.volMult ?? 1;
  const currentVol = Math.sqrt(Math.max(assetState.variance, 1e-10)) * volMult;

  let muEff = params.muAnnual;
  if (params.meanReversionKappa && params.parPrice) {
    muEff += params.meanReversionKappa * Math.log(params.parPrice / Math.max(assetState.price, 1e-9));
  }

  // Correlated shock: Z_i = a*Z_mkt + b*Z_idio, normalised to unit variance.
  // a grows with the asset's market beta and the global correlation rho.
  const rho = Math.min(Math.max(params.rho ?? 0, 0), 0.95);
  const a = (params.marketBeta ?? 1) * Math.sqrt(rho);
  const b = Math.sqrt(Math.max(0, 1 - a * a));
  const norm = Math.sqrt(a * a + b * b) || 1;
  const z = (a * params.marketZ + b * params.idioZ) / norm;

  const { muJ, sigmaJ } = jumpParamsForVol(baseVol);
  const lambda = Math.max(params.jumpLambdaAnnual ?? 0, 0);
  const k = jumpCompensator(muJ, sigmaJ);

  let logReturn = (muEff - 0.5 * currentVol * currentVol - lambda * k) * dt + currentVol * Math.sqrt(dt) * z;

  let jumpCount = 0;
  if (lambda > 0 && dt > 0) {
    jumpCount = poisson(rng, lambda * dt);
    for (let i = 0; i < jumpCount; i++) {
      logReturn += muJ + sigmaJ * randn(rng);
    }
  }

  let nextPrice = assetState.price * Math.exp(logReturn);
  if (!Number.isFinite(nextPrice) || nextPrice <= 0) nextPrice = Math.max(0.01, assetState.price * 0.01);

  // GARCH update from the realised (annualised) variance of this step.
  // Dividing by volMult^2 keeps `variance` tracking the base-regime level;
  // the regime multiplier is applied to currentVol when shocks are drawn.
  const realizedVariance = dt > 0 ? (logReturn * logReturn) / dt / (volMult * volMult) : assetState.variance;
  const maxVariance = Math.max(0.25, Math.pow(Math.max(3 * baseVol, 0.3), 2));
  const nextVariance = garchNextVariance({
    variance: assetState.variance,
    baseVariance: baseVol * baseVol,
    alpha: params.garchAlpha ?? 0,
    beta: params.garchBeta ?? 0,
    realizedVariance: Math.min(realizedVariance, 9),
    maxVariance: Math.min(maxVariance, 4),
  });

  return { price: nextPrice, variance: nextVariance, logReturn, jumpCount, shock: z, currentVol };
}

// ---------------------------------------------------------------------------
// Black-Scholes (European, with continuous dividend yield q)
// ---------------------------------------------------------------------------
export function blackScholes({ spot, strike, expiryYears, riskFree, volatility, type = "call", dividendYield = 0 }) {
  const intrinsic = type === "call" ? Math.max(0, spot - strike) : Math.max(0, strike - spot);
  if (expiryYears <= 0 || volatility <= 0 || spot <= 0 || strike <= 0) {
    return {
      price: intrinsic,
      delta: expiryYears <= 0 ? (type === "call" ? (spot > strike ? 1 : 0) : spot < strike ? -1 : 0) : 0,
      gamma: 0,
      theta: 0, // per year
      vega: 0, // per 1.00 of volatility
      intrinsic,
      d1: 0,
      d2: 0,
    };
  }
  const T = expiryYears;
  const sig = volatility;
  const d1 = (Math.log(spot / strike) + (riskFree - dividendYield + 0.5 * sig * sig) * T) / (sig * Math.sqrt(T));
  const d2 = d1 - sig * Math.sqrt(T);
  const discR = Math.exp(-riskFree * T);
  const discQ = Math.exp(-dividendYield * T);
  const pdfD1 = normPdf(d1);

  let price, delta, theta;
  const gamma = (discQ * pdfD1) / (spot * sig * Math.sqrt(T));
  const vega = spot * discQ * pdfD1 * Math.sqrt(T);
  if (type === "call") {
    price = spot * discQ * normCdf(d1) - strike * discR * normCdf(d2);
    delta = discQ * normCdf(d1);
    theta =
      -(spot * discQ * pdfD1 * sig) / (2 * Math.sqrt(T)) - riskFree * strike * discR * normCdf(d2) + dividendYield * spot * discQ * normCdf(d1);
  } else {
    price = strike * discR * normCdf(-d2) - spot * discQ * normCdf(-d1);
    delta = -discQ * normCdf(-d1);
    theta =
      -(spot * discQ * pdfD1 * sig) / (2 * Math.sqrt(T)) + riskFree * strike * discR * normCdf(-d2) - dividendYield * spot * discQ * normCdf(-d1);
  }
  return { price: Math.max(price, 0), delta, gamma, theta, vega, intrinsic, d1, d2 };
}

// Simplified volatility smile/skew: downside (low-strike) options carry a
// richer implied vol than upside ones, as in real equity option markets.
// iv = sigma * (1 - skew*m + smile*m^2),  m = ln(K/S), clamped.
export function impliedVolForContract(currentVol, spot, strike, skew = 0.12, smile = 0.5) {
  if (spot <= 0 || strike <= 0) return currentVol;
  const m = Math.log(strike / spot);
  const iv = currentVol * (1 - skew * m + smile * m * m);
  return Math.min(Math.max(iv, 0.05), 2.5);
}

export function strikeStep(spot) {
  const steps = [0.5, 1, 2.5, 5, 10, 25, 50];
  const target = Math.max(spot * 0.05, 0.5);
  for (const s of steps) if (s >= target) return s;
  return 50;
}

export function generateStrikes(spot, countEachSide = 2) {
  const step = strikeStep(spot);
  const center = Math.round(spot / step) * step;
  const strikes = [];
  for (let i = -countEachSide; i <= countEachSide; i++) {
    strikes.push(Math.round((center + i * step) * 100) / 100);
  }
  return strikes;
}

// Expiries every `intervalDays` of sim time (30, 60, 90, ...). Returns the
// next `count` expiry day-numbers strictly after simDay.
export function nextExpiries(simDay, count = 3, intervalDays = 30) {
  const out = [];
  let e = (Math.floor(simDay / intervalDays) + 1) * intervalDays;
  while (e <= simDay) e += intervalDays;
  for (let i = 0; i < count; i++) out.push(e + i * intervalDays);
  return out;
}

export function optionContractId(underlying, type, strike, expiryDay) {
  return `${underlying}|${type}|${strike}|${expiryDay}`;
}
