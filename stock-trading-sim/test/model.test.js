import { describe, expect, test } from "bun:test";
import {
  ASSET_DEFS,
  basketPrice,
  blackScholes,
  generateStrikes,
  garchNextVariance,
  garchParamsFromPersistence,
  impliedVolForContract,
  mulberry32,
  nextExpiries,
  normCdf,
  poisson,
  randStudentT,
  randn,
  stepDirectAsset,
  transitionRegime,
} from "../public/model.js";

function moments(samples) {
  const n = samples.length;
  const mean = samples.reduce((a, b) => a + b, 0) / n;
  const variance = samples.reduce((a, b) => a + (b - mean) ** 2, 0) / n;
  return { mean, variance };
}

describe("random generators", () => {
  test("randn has ~zero mean and unit variance (seeded)", () => {
    const rng = mulberry32(42);
    const samples = Array.from({ length: 20000 }, () => randn(rng));
    const { mean, variance } = moments(samples);
    expect(Math.abs(mean)).toBeLessThan(0.03);
    expect(variance).toBeGreaterThan(0.96);
    expect(variance).toBeLessThan(1.04);
  });

  test("standardised Student-t has unit variance and fatter tails than normal", () => {
    const rng = mulberry32(7);
    const tSamples = Array.from({ length: 20000 }, () => randStudentT(rng, 5));
    const { mean, variance } = moments(tSamples);
    expect(Math.abs(mean)).toBeLessThan(0.04);
    expect(variance).toBeGreaterThan(0.9);
    expect(variance).toBeLessThan(1.1);
    const tailShare = tSamples.filter((x) => Math.abs(x) > 3).length / tSamples.length;
    // Normal would give ~0.27% beyond 3 sigma; t5 (standardised) gives more.
    expect(tailShare).toBeGreaterThan(0.005);
  });

  test("Student-t with infinite df matches randn distribution", () => {
    const rng = mulberry32(99);
    const samples = Array.from({ length: 5000 }, () => randStudentT(rng, Infinity));
    const { variance } = moments(samples);
    expect(variance).toBeGreaterThan(0.9);
    expect(variance).toBeLessThan(1.1);
  });

  test("poisson mean matches lambda", () => {
    const rng = mulberry32(3);
    const samples = Array.from({ length: 10000 }, () => poisson(rng, 0.05));
    const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
    expect(mean).toBeGreaterThan(0.04);
    expect(mean).toBeLessThan(0.06);
    expect(poisson(rng, 0)).toBe(0);
  });
});

describe("normal CDF", () => {
  test("known values", () => {
    expect(normCdf(0)).toBeCloseTo(0.5, 6);
    expect(normCdf(1)).toBeCloseTo(0.841345, 5);
    expect(normCdf(-1.96)).toBeCloseTo(0.025, 3);
  });
});

describe("Black-Scholes", () => {
  const args = { spot: 100, strike: 100, expiryYears: 1, riskFree: 0.05, volatility: 0.2, dividendYield: 0 };

  test("textbook call/put values", () => {
    const call = blackScholes({ ...args, type: "call" });
    const put = blackScholes({ ...args, type: "put" });
    expect(call.price).toBeCloseTo(10.4506, 3);
    expect(put.price).toBeCloseTo(5.5735, 3);
    expect(call.delta).toBeCloseTo(0.6368, 3);
    expect(put.delta).toBeCloseTo(-0.3632, 3);
    expect(call.gamma).toBeCloseTo(0.01876, 4);
    expect(call.vega).toBeCloseTo(37.52, 1);
  });

  test("put-call parity holds, including with dividends", () => {
    for (const q of [0, 0.03]) {
      const call = blackScholes({ ...args, type: "call", dividendYield: q });
      const put = blackScholes({ ...args, type: "put", dividendYield: q });
      const parity = 100 * Math.exp(-q) - 100 * Math.exp(-0.05);
      expect(call.price - put.price).toBeCloseTo(parity, 8);
    }
  });

  test("expiry degenerates to intrinsic value", () => {
    const call = blackScholes({ spot: 120, strike: 100, expiryYears: 0, riskFree: 0.05, volatility: 0.2, type: "call" });
    expect(call.price).toBe(20);
    const put = blackScholes({ spot: 120, strike: 100, expiryYears: 0, riskFree: 0.05, volatility: 0.2, type: "put" });
    expect(put.price).toBe(0);
  });

  test("time decay: shorter expiry ATM option is cheaper (usually)", () => {
    const near = blackScholes({ ...args, type: "call", expiryYears: 0.02 });
    const far = blackScholes({ ...args, type: "call", expiryYears: 1 });
    expect(far.price).toBeGreaterThan(near.price);
  });
});

describe("implied-vol smile", () => {
  test("downside puts carry richer vol than upside calls", () => {
    const vol = 0.25;
    const downside = impliedVolForContract(vol, 100, 90);
    const upside = impliedVolForContract(vol, 100, 110);
    const atm = impliedVolForContract(vol, 100, 100);
    expect(downside).toBeGreaterThan(atm);
    expect(atm).toBeCloseTo(vol, 10);
    expect(upside).toBeLessThan(atm);
  });
});

describe("GARCH volatility", () => {
  test("persistence 0 gives constant variance (plain GBM)", () => {
    expect(garchParamsFromPersistence(0)).toEqual({ alpha: 0, beta: 0 });
    const next = garchNextVariance({ variance: 0.04, baseVariance: 0.04, alpha: 0, beta: 0, realizedVariance: 0.5 });
    expect(next).toBeCloseTo(0.04, 10);
  });

  test("a large shock raises variance, which then decays toward base", () => {
    const { alpha, beta } = garchParamsFromPersistence(0.9);
    expect(alpha + beta).toBeCloseTo(0.9, 6);
    let v = garchNextVariance({ variance: 0.0625, baseVariance: 0.0625, alpha, beta, realizedVariance: 1.0 });
    expect(v).toBeGreaterThan(0.0625);
    const shocked = v;
    for (let i = 0; i < 200; i++) {
      v = garchNextVariance({ variance: v, baseVariance: 0.0625, alpha, beta, realizedVariance: 0.0625 });
    }
    expect(v).toBeGreaterThan(shocked * 0.3); // sanity: still positive/finite
    expect(Math.abs(v - 0.0625)).toBeLessThan(0.01);
  });
});

describe("direct asset stepping", () => {
  function baseParams(overrides = {}) {
    return {
      muAnnual: 0.08,
      baseVol: 0.25,
      dtYears: 1 / 252,
      marketBeta: 1,
      rho: 0.45,
      marketZ: 0,
      idioZ: 0,
      jumpLambdaAnnual: 0,
      garchAlpha: 0,
      garchBeta: 0,
      volMult: 1,
      ...overrides,
    };
  }

  test("zero shocks give the GBM drift-only move and keep variance constant", () => {
    const rng = mulberry32(1);
    const out = stepDirectAsset({ price: 100, variance: 0.0625 }, baseParams(), rng);
    const expected = 100 * Math.exp((0.08 - 0.5 * 0.0625) / 252);
    expect(out.price).toBeCloseTo(expected, 8);
    expect(out.variance).toBeCloseTo(0.0625, 10);
  });

  test("prices stay positive over a long seeded path with jumps and fat tails", () => {
    const rng = mulberry32(1234);
    const state = { price: 100, variance: 0.0625 };
    let jumps = 0;
    for (let i = 0; i < 5000; i++) {
      const marketZ = randStudentT(rng, 5);
      const idioZ = randStudentT(rng, 5);
      const out = stepDirectAsset(
        state,
        baseParams({ marketZ, idioZ, jumpLambdaAnnual: 1.5, garchAlpha: 0.06, garchBeta: 0.88 }),
        rng,
      );
      state.price = out.price;
      state.variance = out.variance;
      jumps += out.jumpCount;
      expect(state.price).toBeGreaterThan(0);
      expect(Number.isFinite(state.price)).toBe(true);
    }
    expect(jumps).toBeGreaterThan(0);
  });

  test("bond-style mean reversion pulls an above-par price down", () => {
    const rng = mulberry32(5);
    const p = baseParams({ muAnnual: 0, baseVol: 0.06, meanReversionKappa: 0.5, parPrice: 100 });
    const out = stepDirectAsset({ price: 120, variance: 0.0036 }, p, rng);
    expect(out.price).toBeLessThan(120);
  });
});

describe("regimes, baskets, strikes, expiries", () => {
  test("transitionRegime returns valid states and stays put for a zero step", () => {
    const rng = mulberry32(11);
    for (let i = 0; i < 200; i++) {
      const next = transitionRegime(1, rng, 1);
      expect([0, 1, 2]).toContain(next);
    }
    const rng2 = mulberry32(12);
    expect(transitionRegime(2, rng2, 0)).toBe(2);
  });

  test("basket ETF price is the scaled weighted sum of constituents", () => {
    const def = ASSET_DEFS.find((d) => d.id === "MKTX");
    const prices = { NOVA: 100, HELX: 100, BANC: 100, ENRG: 100, RETL: 100, UTIL: 100 };
    expect(basketPrice(def, prices)).toBeCloseTo(def.basketScale * 100, 8);
  });

  test("every basket's weights sum to 1 and spot assets have sane defs", () => {
    for (const d of ASSET_DEFS) {
      if (d.basketWeights) {
        const sum = Object.values(d.basketWeights).reduce((a, b) => a + b, 0);
        expect(sum).toBeCloseTo(1, 10);
      } else {
        expect(d.startPrice).toBeGreaterThan(0);
        expect(d.baseVol).toBeGreaterThan(0);
      }
    }
    expect(ASSET_DEFS.some((d) => d.type === "ETF")).toBe(true);
    expect(ASSET_DEFS.some((d) => d.type === "Stock")).toBe(true);
  });

  test("strikes are sorted, centred near spot, and unique", () => {
    const strikes = generateStrikes(183);
    expect(strikes.length).toBe(5);
    expect(new Set(strikes).size).toBe(5);
    for (let i = 1; i < strikes.length; i++) expect(strikes[i]).toBeGreaterThan(strikes[i - 1]);
    expect(Math.abs(strikes[2] - 183)).toBeLessThanOrEqual(10);
  });

  test("nextExpiries are strictly in the future and 30 days apart", () => {
    expect(nextExpiries(0)).toEqual([30, 60, 90]);
    expect(nextExpiries(29.5)).toEqual([30, 60, 90]);
    expect(nextExpiries(30)).toEqual([60, 90, 120]);
    expect(nextExpiries(45.2, 2)).toEqual([60, 90]);
  });
});
