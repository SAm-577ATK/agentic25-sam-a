import {
  ASSET_DEFS,
  ASSET_DEFS_BY_ID,
  REGIMES,
  basketPrice,
  basketWeighted,
  blackScholes,
  generateStrikes,
  garchParamsFromPersistence,
  impliedVolForContract,
  isBasket,
  mulberry32,
  nextExpiries,
  optionContractId,
  randStudentT,
  randn,
  stepDirectAsset,
  transitionRegime,
} from "./model.js";

(() => {
  "use strict";

  // -----------------------------
  // Utilities
  // -----------------------------
  const $ = (id) => document.getElementById(id);
  const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

  function formatMoney(value) {
    const abs = Math.abs(value);
    const formatted = abs.toLocaleString("en-US", {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    return value < 0 ? "-" + formatted : formatted;
  }

  function formatSignedMoney(value) {
    const sign = value > 0 ? "+" : value < 0 ? "-" : "";
    return sign + formatMoney(Math.abs(value));
  }

  function formatSignedPct(value, digits = 2) {
    const sign = value > 0 ? "+" : "";
    return `${sign}${value.toFixed(digits)}%`;
  }

  function sparkline(prices) {
    const chars = "▁▂▃▄▅▆▇█";
    const pts = prices.slice(-24);
    if (pts.length < 2) return "—";
    const min = Math.min(...pts);
    const max = Math.max(...pts);
    if (max === min) return "▬".repeat(Math.min(pts.length, 12));
    return pts
      .map((p) => chars[Math.round(((p - min) / (max - min)) * (chars.length - 1))])
      .join("");
  }

  // -----------------------------
  // DOM
  // -----------------------------
  const els = {
    statusDot: $("statusDot"),
    statusText: $("statusText"),
    regimeBadge: $("regimeBadge"),
    symbolLabel: $("symbolLabel"),
    assetTypeBadge: $("assetTypeBadge"),
    assetName: $("assetName"),
    currentPrice: $("currentPrice"),
    priceChange: $("priceChange"),
    tickCount: $("tickCount"),
    simTime: $("simTime"),
    currentVolValue: $("currentVolValue"),
    bidAskValue: $("bidAskValue"),
    chart: $("priceChart"),
    chartEmpty: $("chartEmpty"),
    chartNote: $("chartNote"),

    startPrice: $("startPrice"),
    startPriceValue: $("startPriceValue"),
    drift: $("drift"),
    driftValue: $("driftValue"),
    volatility: $("volatility"),
    volatilityValue: $("volatilityValue"),
    derivedParamsNote: $("derivedParamsNote"),
    correlation: $("correlation"),
    correlationValue: $("correlationValue"),
    tailDf: $("tailDf"),
    tailDfValue: $("tailDfValue"),
    jumpIntensity: $("jumpIntensity"),
    jumpIntensityValue: $("jumpIntensityValue"),
    volClustering: $("volClustering"),
    volClusteringValue: $("volClusteringValue"),
    riskFree: $("riskFree"),
    riskFreeValue: $("riskFreeValue"),
    commission: $("commission"),
    commissionValue: $("commissionValue"),
    regimeEnabled: $("regimeEnabled"),
    dtDays: $("dtDays"),
    dtDaysValue: $("dtDaysValue"),
    speed: $("speed"),
    speedValue: $("speedValue"),
    seedLabel: $("seedLabel"),

    resetDefaultsBtn: $("resetDefaultsBtn"),
    toggleSimBtn: $("toggleSimBtn"),
    stepBtn: $("stepBtn"),
    resetSimBtn: $("resetSimBtn"),

    universeBody: $("universeBody"),
    universeCount: $("universeCount"),

    cashValue: $("cashValue"),
    holdingsValue: $("holdingsValue"),
    optionsValue: $("optionsValue"),
    netWorthValue: $("netWorthValue"),
    plValue: $("plValue"),
    realizedPlValue: $("realizedPlValue"),
    resetPortfolioBtn: $("resetPortfolioBtn"),

    tradeSymbolLabel: $("tradeSymbolLabel"),
    tradeAmount: $("tradeAmount"),
    maxBuyBtn: $("maxBuyBtn"),
    sellAllBtn: $("sellAllBtn"),
    buyBtn: $("buyBtn"),
    sellBtn: $("sellBtn"),
    tradeEstimate: $("tradeEstimate"),
    tradeMessage: $("tradeMessage"),
    spotHoldingsBody: $("spotHoldingsBody"),

    optUnderlying: $("optUnderlying"),
    optExpiry: $("optExpiry"),
    optQty: $("optQty"),
    optDetail: $("optDetail"),
    optChainBody: $("optChainBody"),
    optEstimate: $("optEstimate"),
    optBuyBtn: $("optBuyBtn"),
    optSellBtn: $("optSellBtn"),
    optMessage: $("optMessage"),
    optHoldingsBody: $("optHoldingsBody"),

    historyBody: $("historyBody"),
    historyCount: $("historyCount"),
  };

  // -----------------------------
  // Config / state
  // -----------------------------
  const TRADING_DAYS_PER_YEAR = 252;
  const MAX_HISTORY_POINTS = 500;
  const VISIBLE_POINTS = 200;
  const OPTION_MULTIPLIER = 100; // shares per contract
  const OPTION_COMMISSION_PER_CONTRACT = 0.65;
  const DIVIDEND_INTERVAL_DAYS = 63; // quarterly

  function defaultParams() {
    return {
      dtDays: 1,
      speed: 4,
      correlation: 0.45,
      tailDf: 5,
      jumpLambda: 0.3,
      volClustering: 0.9,
      riskFree: 0.03,
      commission: 1,
      regimeEnabled: true,
    };
  }

  const state = {
    params: defaultParams(),
    running: true,
    tick: 0,
    simDay: 0,
    regimeIndex: 1, // start in "Normal"
    seed: 1,
    selectedSymbol: "NOVA",
    // Per-direct-asset editable parameters (persist across sim resets).
    assetParams: {},
    // Runtime price/vol/history per symbol (rebuilt on sim reset).
    runtime: {},

    initialCash: 10000,
    cash: 10000,
    realizedPl: 0,
    spot: new Map(), // symbol -> { qty, avgCost }
    options: new Map(), // contractId -> holding
    trades: [], // newest first
    selectedContract: null, // { underlying, type, strike, expiryDay }
  };

  for (const def of ASSET_DEFS) {
    state.assetParams[def.id] = {
      mu: def.mu,
      baseVol: def.baseVol,
      startPrice: def.startPrice,
    };
  }

  let rng = mulberry32(1);
  let timerId = null;
  let cachedExpiryKey = "";

  const DIRECT_DEFS = ASSET_DEFS.filter((d) => !isBasket(d));
  const OPTIONABLE_DEFS = ASSET_DEFS.filter((d) => d.optionable);

  // -----------------------------
  // Price accessors
  // -----------------------------
  function directPriceMap() {
    const map = {};
    for (const def of DIRECT_DEFS) {
      const rt = state.runtime[def.id];
      map[def.id] = rt ? rt.price : state.assetParams[def.id].startPrice;
    }
    return map;
  }

  function priceOf(symbol) {
    const def = ASSET_DEFS_BY_ID[symbol];
    if (!def) return 0;
    if (isBasket(def)) return basketPrice(def, directPriceMap());
    const rt = state.runtime[symbol];
    return rt ? rt.price : state.assetParams[symbol].startPrice;
  }

  function startPriceOf(symbol) {
    const rt = state.runtime[symbol];
    return rt ? rt.startPrice : priceOf(symbol);
  }

  function effectiveVolDirect(rt) {
    const regime = state.params.regimeEnabled ? REGIMES[state.regimeIndex] : REGIMES[1];
    return Math.sqrt(Math.max(rt.variance, 1e-10)) * regime.volMult;
  }

  function volOf(symbol) {
    const def = ASSET_DEFS_BY_ID[symbol];
    if (isBasket(def)) {
      const bySymbol = {};
      for (const c of Object.keys(def.basketWeights)) bySymbol[c] = volOf(c);
      return basketWeighted(def, bySymbol);
    }
    const rt = state.runtime[symbol];
    return rt ? effectiveVolDirect(rt) : state.assetParams[symbol].baseVol;
  }

  function divYieldOf(symbol) {
    const def = ASSET_DEFS_BY_ID[symbol];
    if (isBasket(def)) {
      const bySymbol = {};
      for (const c of Object.keys(def.basketWeights)) bySymbol[c] = ASSET_DEFS_BY_ID[c].divYield;
      return basketWeighted(def, bySymbol);
    }
    return def.divYield;
  }

  function bidAsk(symbol) {
    const price = priceOf(symbol);
    const half = (ASSET_DEFS_BY_ID[symbol].spreadBps / 10000) * price * 0.5;
    return { bid: Math.max(0.01, price - half), ask: price + half, mid: price };
  }

  function historyOf(symbol) {
    const rt = state.runtime[symbol];
    return rt ? rt.history : [];
  }

  // -----------------------------
  // Simulation
  // -----------------------------
  function buildRuntime() {
    state.runtime = {};
    for (const def of DIRECT_DEFS) {
      const p = state.assetParams[def.id];
      state.runtime[def.id] = {
        def,
        price: p.startPrice,
        variance: p.baseVol * p.baseVol,
        startPrice: p.startPrice,
        nextDivDay: DIVIDEND_INTERVAL_DAYS,
        history: [{ tick: 0, day: 0, price: p.startPrice, volume: 0 }],
      };
    }
    const prices = directPriceMap();
    for (const def of ASSET_DEFS.filter(isBasket)) {
      const start = basketPrice(def, prices);
      state.runtime[def.id] = {
        def,
        price: start,
        startPrice: start,
        history: [{ tick: 0, day: 0, price: start, volume: 0 }],
      };
    }
  }

  function resetSimulation() {
    state.seed = (Math.floor(Math.random() * 0x7fffffff) ^ (Date.now() & 0xffff)) >>> 0;
    rng = mulberry32(state.seed);
    els.seedLabel.textContent = String(state.seed);
    state.tick = 0;
    state.simDay = 0;
    state.regimeIndex = 1;
    buildRuntime();
    cachedExpiryKey = "";
    resetSelectedContract();
    clearTradeMessage();
    clearOptMessage();
    render();
  }

  // Dividends: quarterly, price goes ex-div, cash paid to spot holders and
  // (for constituents) passed through to basket-ETF holders.
  function processDividends() {
    for (const def of DIRECT_DEFS) {
      const rt = state.runtime[def.id];
      while (rt.nextDivDay <= state.simDay + 1e-9) {
        const qYield = def.divYield / 4;
        if (qYield > 0) {
          const divPerShare = rt.price * qYield;
          rt.price *= 1 - qYield;

          const spotHolding = state.spot.get(def.id);
          if (spotHolding && spotHolding.qty > 0) {
            const amount = spotHolding.qty * divPerShare;
            state.cash += amount;
            recordEvent("DIV", def.id, `${spotHolding.qty} sh`, divPerShare, amount);
          }
          for (const etf of ASSET_DEFS.filter(isBasket)) {
            const w = etf.basketWeights[def.id];
            if (!w) continue;
            const holding = state.spot.get(etf.id);
            if (!holding || holding.qty <= 0) continue;
            const perEtfShare = etf.basketScale * w * divPerShare;
            const amount = holding.qty * perEtfShare;
            state.cash += amount;
            recordEvent("DIV", etf.id, `${holding.qty} sh`, perEtfShare, amount);
          }
        }
        rt.nextDivDay += DIVIDEND_INTERVAL_DAYS;
      }
    }
  }

  function stepOnce() {
    const p = state.params;
    const regime = p.regimeEnabled ? REGIMES[state.regimeIndex] : REGIMES[1];
    const { alpha, beta } = garchParamsFromPersistence(p.volClustering);
    const subSteps = Math.max(1, Math.ceil(p.dtDays));
    const subDtDays = p.dtDays / subSteps;
    const dtYears = subDtDays / TRADING_DAYS_PER_YEAR;

    for (let s = 0; s < subSteps; s++) {
      let activeRegime = regime;
      if (p.regimeEnabled) {
        const next = transitionRegime(state.regimeIndex, rng, subDtDays);
        if (next !== state.regimeIndex) state.regimeIndex = next;
        activeRegime = REGIMES[state.regimeIndex];
      }
      const marketZ = randStudentT(rng, p.tailDf);
      const rhoEff = clamp(p.correlation + activeRegime.corrAdd, 0, 0.95);
      const jumpLambdaEff = p.jumpLambda * activeRegime.jumpMult;

      for (const def of DIRECT_DEFS) {
        const rt = state.runtime[def.id];
        const ap = state.assetParams[def.id];
        const idioZ = randStudentT(rng, p.tailDf);
        const out = stepDirectAsset(
          { price: rt.price, variance: rt.variance },
          {
            muAnnual: ap.mu + activeRegime.driftAdd * def.marketBeta,
            baseVol: ap.baseVol,
            dtYears,
            marketBeta: def.marketBeta,
            rho: rhoEff,
            marketZ,
            idioZ,
            jumpLambdaAnnual: jumpLambdaEff,
            garchAlpha: alpha,
            garchBeta: beta,
            volMult: activeRegime.volMult,
            meanReversionKappa: def.meanReversionKappa || 0,
            parPrice: def.parPrice || 0,
          },
          rng,
        );
        rt.price = out.price;
        rt.variance = out.variance;
      }
      state.simDay += subDtDays;
    }

    state.tick += 1;
    processDividends();

    // Histories + synthetic volume (rises with |return|, as in real markets).
    const directVolumes = {};
    for (const def of DIRECT_DEFS) {
      const rt = state.runtime[def.id];
      const prev = rt.history[rt.history.length - 1];
      const ret = prev && prev.price > 0 ? (rt.price - prev.price) / prev.price : 0;
      const volume = Math.round(
        def.baseVolume * Math.min(5, 0.5 + 10 * Math.abs(ret)) * Math.exp(0.35 * randn(rng) - 0.06),
      );
      directVolumes[def.id] = volume;
      rt.history.push({ tick: state.tick, day: state.simDay, price: rt.price, volume });
      if (rt.history.length > MAX_HISTORY_POINTS) rt.history.shift();
    }
    for (const def of ASSET_DEFS.filter(isBasket)) {
      const rt = state.runtime[def.id];
      const price = basketPrice(def, directPriceMap());
      let volume = 0;
      for (const [sym, w] of Object.entries(def.basketWeights)) volume += w * (directVolumes[sym] || 0);
      volume *= def.basketScale;
      rt.history.push({ tick: state.tick, day: state.simDay, price, volume: Math.round(volume) });
      if (rt.history.length > MAX_HISTORY_POINTS) rt.history.shift();
    }

    settleExpiredOptions();
  }

  function stepSimulation(steps = 1) {
    for (let i = 0; i < steps; i++) stepOnce();
    render();
  }

  function startLoop() {
    stopLoop();
    const intervalMs = Math.max(20, Math.round(1000 / state.params.speed));
    timerId = setInterval(() => {
      if (state.running) stepSimulation(1);
    }, intervalMs);
  }

  function stopLoop() {
    if (timerId !== null) {
      clearInterval(timerId);
      timerId = null;
    }
  }

  function setRunning(running) {
    state.running = running;
    els.toggleSimBtn.textContent = running ? "Pause" : "Resume";
    els.statusText.textContent = running ? "Running" : "Paused";
    els.statusDot.classList.toggle("running", running);
    els.statusDot.classList.toggle("paused", !running);
  }

  // -----------------------------
  // Events / history
  // -----------------------------
  function recordEvent(event, label, qtyText, price, total) {
    state.trades.unshift({
      day: state.simDay,
      tick: state.tick,
      event,
      label,
      qtyText,
      price,
      total,
    });
    if (state.trades.length > 100) state.trades.length = 100;
  }

  function setTradeMessage(text, type) {
    els.tradeMessage.textContent = text;
    els.tradeMessage.className = "trade-message " + (type || "");
  }
  function clearTradeMessage() {
    setTradeMessage("", "");
  }
  function setOptMessage(text, type) {
    els.optMessage.textContent = text;
    els.optMessage.className = "trade-message " + (type || "");
  }
  function clearOptMessage() {
    setOptMessage("", "");
  }

  // -----------------------------
  // Spot trading
  // -----------------------------
  function getSelectedHolding() {
    return state.spot.get(state.selectedSymbol) || { qty: 0, avgCost: 0 };
  }

  function getTradeAmount() {
    const raw = Number(els.tradeAmount.value);
    if (!Number.isFinite(raw)) return 0;
    return Math.max(0, Math.floor(raw));
  }

  function buyShares() {
    const amount = getTradeAmount();
    const { ask } = bidAsk(state.selectedSymbol);
    const commission = state.params.commission;
    if (amount <= 0) {
      setTradeMessage("Enter a share amount greater than zero.", "error");
      return;
    }
    const cost = amount * ask + commission;
    if (cost > state.cash + 1e-9) {
      const maxAffordable = Math.max(0, Math.floor((state.cash - commission) / ask));
      setTradeMessage(
        `Not enough cash. You can afford ${maxAffordable} share${maxAffordable === 1 ? "" : "s"} at ${formatMoney(ask)} (ask).`,
        "error",
      );
      return;
    }
    const holding = getSelectedHolding();
    const newQty = holding.qty + amount;
    const avgCost = (holding.qty * holding.avgCost + cost) / newQty;
    state.spot.set(state.selectedSymbol, { qty: newQty, avgCost });
    state.cash -= cost;
    recordEvent("BUY", state.selectedSymbol, `${amount} sh`, ask, cost);
    setTradeMessage(`Bought ${amount} × ${state.selectedSymbol} at ${formatMoney(ask)} ask (+${formatMoney(commission)} commission).`, "success");
    render();
  }

  function sellShares() {
    const amount = getTradeAmount();
    const { bid } = bidAsk(state.selectedSymbol);
    const commission = state.params.commission;
    const holding = getSelectedHolding();
    if (amount <= 0) {
      setTradeMessage("Enter a share amount greater than zero.", "error");
      return;
    }
    if (amount > holding.qty) {
      setTradeMessage(`You only own ${holding.qty} share${holding.qty === 1 ? "" : "s"} of ${state.selectedSymbol} to sell.`, "error");
      return;
    }
    const proceeds = amount * bid - commission;
    state.realizedPl += proceeds - holding.avgCost * amount;
    if (amount === holding.qty) state.spot.delete(state.selectedSymbol);
    else state.spot.set(state.selectedSymbol, { qty: holding.qty - amount, avgCost: holding.avgCost });
    state.cash += proceeds;
    recordEvent("SELL", state.selectedSymbol, `${amount} sh`, bid, proceeds);
    setTradeMessage(`Sold ${amount} × ${state.selectedSymbol} at ${formatMoney(bid)} bid (-${formatMoney(commission)} commission).`, "success");
    render();
  }

  function resetPortfolio() {
    state.cash = state.initialCash;
    state.realizedPl = 0;
    state.spot.clear();
    state.options.clear();
    state.trades = [];
    clearTradeMessage();
    clearOptMessage();
    render();
  }

  // -----------------------------
  // Options
  // -----------------------------
  function contractLabel(c) {
    const kind = c.type === "call" ? "Call" : "Put";
    return `${c.underlying} ${c.strike} ${kind} (exp d${c.expiryDay})`;
  }

  function optionQuote(underlying, type, strike, expiryDay) {
    const spot = priceOf(underlying);
    const expiryYears = Math.max(0, (expiryDay - state.simDay) / TRADING_DAYS_PER_YEAR);
    const sigma = volOf(underlying);
    const iv = impliedVolForContract(sigma, spot, strike);
    const bs = blackScholes({
      spot,
      strike,
      expiryYears,
      riskFree: state.params.riskFree,
      volatility: iv,
      type,
      dividendYield: divYieldOf(underlying),
    });
    // Minimum 1-cent premium while the contract is alive.
    const price = expiryYears > 0 ? Math.max(bs.price, 0.01) : bs.price;
    return { ...bs, price, spot, iv, expiryYears };
  }

  function getOptQty() {
    const raw = Number(els.optQty.value);
    if (!Number.isFinite(raw)) return 0;
    return Math.max(0, Math.floor(raw));
  }

  function resetSelectedContract() {
    const underlying = els.optUnderlying.value && ASSET_DEFS_BY_ID[els.optUnderlying.value]?.optionable
      ? els.optUnderlying.value
      : "NOVA";
    const expiries = nextExpiries(state.simDay, 3);
    const strikes = generateStrikes(priceOf(underlying));
    state.selectedContract = {
      underlying,
      type: "call",
      strike: strikes[Math.floor(strikes.length / 2)],
      expiryDay: expiries[0],
    };
    cachedExpiryKey = "";
  }

  function ensureSelectedContract() {
    if (!state.selectedContract) resetSelectedContract();
    const sel = state.selectedContract;
    if (!ASSET_DEFS_BY_ID[sel.underlying]?.optionable) sel.underlying = "NOVA";
    const expiries = nextExpiries(state.simDay, 3);
    if (!expiries.includes(sel.expiryDay)) sel.expiryDay = expiries[0];
    const strikes = generateStrikes(priceOf(sel.underlying));
    if (!strikes.includes(sel.strike)) {
      sel.strike = strikes.reduce((best, s) =>
        Math.abs(s - priceOf(sel.underlying)) < Math.abs(best - priceOf(sel.underlying)) ? s : best,
      strikes[0]);
    }
    return sel;
  }

  function buyOption({ underlying, type, strike, expiryDay, qty }) {
    if (qty <= 0) {
      setOptMessage("Enter a contract amount greater than zero.", "error");
      return;
    }
    const quote = optionQuote(underlying, type, strike, expiryDay);
    const gross = qty * OPTION_MULTIPLIER * quote.price;
    const commission = qty * OPTION_COMMISSION_PER_CONTRACT;
    const totalCost = gross + commission;
    if (totalCost > state.cash + 1e-9) {
      setOptMessage(
        `Not enough cash for ${qty} contract${qty === 1 ? "" : "s"} at ${formatMoney(quote.price)}/share (needs ${formatMoney(totalCost)}).`,
        "error",
      );
      return;
    }
    const id = optionContractId(underlying, type, strike, expiryDay);
    const existing = state.options.get(id);
    const newQty = (existing ? existing.qty : 0) + qty;
    const avgPremium = existing
      ? (existing.qty * OPTION_MULTIPLIER * existing.avgPremium + totalCost) / (newQty * OPTION_MULTIPLIER)
      : totalCost / (qty * OPTION_MULTIPLIER);
    state.options.set(id, { id, underlying, type, strike, expiryDay, qty: newQty, avgPremium });
    state.cash -= totalCost;
    recordEvent("BUY", contractLabel({ underlying, type, strike, expiryDay }), `${qty} ctr`, quote.price, totalCost);
    setOptMessage(
      `Bought ${qty} × ${contractLabel({ underlying, type, strike, expiryDay })} at ${formatMoney(quote.price)}/share. Max loss = ${formatMoney(totalCost)}.`,
      "success",
    );
    state.selectedContract = { underlying, type, strike, expiryDay };
    render();
  }

  // Sell (to close) `qty` contracts of a holding. With settlement=true this is
  // the automatic expiry cash-settlement at intrinsic value, no commission.
  function sellOptionHolding(holding, qtyToSell, { settlement = false } = {}) {
    const quote = optionQuote(holding.underlying, holding.type, holding.strike, holding.expiryDay);
    const gross = qtyToSell * OPTION_MULTIPLIER * quote.price;
    const commission = settlement ? 0 : qtyToSell * OPTION_COMMISSION_PER_CONTRACT;
    const proceeds = Math.max(0, gross - commission);
    state.realizedPl += proceeds - holding.avgPremium * OPTION_MULTIPLIER * qtyToSell;
    state.cash += proceeds;
    if (qtyToSell >= holding.qty) state.options.delete(holding.id);
    else holding.qty -= qtyToSell;
    recordEvent(
      settlement ? "EXPIRY" : "SELL",
      contractLabel(holding),
      `${qtyToSell} ctr`,
      quote.price,
      proceeds,
    );
    return { proceeds, quote };
  }

  function sellSelectedOption() {
    const sel = ensureSelectedContract();
    const qty = getOptQty();
    if (qty <= 0) {
      setOptMessage("Enter a contract amount greater than zero.", "error");
      return;
    }
    const id = optionContractId(sel.underlying, sel.type, sel.strike, sel.expiryDay);
    const holding = state.options.get(id);
    if (!holding) {
      setOptMessage(`You don't hold ${contractLabel(sel)} — this simulator is long-only (buy to open, sell to close).`, "error");
      return;
    }
    if (qty > holding.qty) {
      setOptMessage(`You only hold ${holding.qty} contract${holding.qty === 1 ? "" : "s"} of ${contractLabel(sel)}.`, "error");
      return;
    }
    const { proceeds } = sellOptionHolding(holding, qty);
    setOptMessage(`Closed ${qty} × ${contractLabel(sel)} for ${formatMoney(proceeds)}.`, "success");
    render();
  }

  function settleExpiredOptions() {
    const expired = [...state.options.values()].filter((h) => h.expiryDay <= state.simDay + 1e-9);
    if (expired.length === 0) return;
    let totalProceeds = 0;
    for (const holding of expired) {
      const { proceeds } = sellOptionHolding(holding, holding.qty, { settlement: true });
      totalProceeds += proceeds;
    }
    setOptMessage(
      `${expired.length} option contract position${expired.length === 1 ? "" : "s"} expired and cash-settled at intrinsic value for ${formatMoney(totalProceeds)}.`,
      "success",
    );
    cachedExpiryKey = "";
  }

  function optionsMarketValue() {
    let total = 0;
    for (const h of state.options.values()) {
      total += h.qty * OPTION_MULTIPLIER * optionQuote(h.underlying, h.type, h.strike, h.expiryDay).price;
    }
    return total;
  }

  function spotMarketValue() {
    let total = 0;
    for (const [symbol, h] of state.spot.entries()) total += h.qty * priceOf(symbol);
    return total;
  }

  // -----------------------------
  // Chart rendering (canvas)
  // -----------------------------
  function getVisiblePoints(symbol) {
    const hist = historyOf(symbol);
    if (hist.length <= VISIBLE_POINTS) return hist;
    return hist.slice(hist.length - VISIBLE_POINTS);
  }

  function renderChart() {
    const canvas = els.chart;
    const ctx = canvas.getContext("2d");
    const dpr = window.devicePixelRatio || 1;
    const cssWidth = canvas.clientWidth;
    const cssHeight = canvas.clientHeight;
    if (cssWidth <= 0 || cssHeight <= 0) return;

    const targetW = Math.floor(cssWidth * dpr);
    const targetH = Math.floor(cssHeight * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    const data = getVisiblePoints(state.selectedSymbol);
    els.chartEmpty.classList.toggle("show", data.length === 0);
    if (data.length === 0) {
      ctx.restore();
      return;
    }

    const pad = { top: 20, right: 64, bottom: 34, left: 16 };
    const plotW = cssWidth - pad.left - pad.right;
    const plotH = cssHeight - pad.top - pad.bottom;

    let minP = Infinity;
    let maxP = -Infinity;
    let maxVol = 0;
    for (const p of data) {
      if (p.price < minP) minP = p.price;
      if (p.price > maxP) maxP = p.price;
      if (p.volume > maxVol) maxVol = p.volume;
    }
    const holding = getSelectedHolding();
    if (holding.qty > 0 && holding.avgCost > 0) {
      minP = Math.min(minP, holding.avgCost);
      maxP = Math.max(maxP, holding.avgCost);
    }
    const start = startPriceOf(state.selectedSymbol);
    minP = Math.min(minP, start);
    maxP = Math.max(maxP, start);
    if (minP === maxP) {
      minP *= 0.98;
      maxP *= 1.02;
    }
    const range = maxP - minP;
    const yMin = Math.max(0, minP - range * 0.12);
    const yMax = maxP + range * 0.12;
    const yRange = yMax - yMin || 1;

    const xForIndex = (i) => (data.length === 1 ? pad.left + plotW / 2 : pad.left + (i / (data.length - 1)) * plotW);
    const yForPrice = (price) => pad.top + (1 - (price - yMin) / yRange) * plotH;

    // Gridlines + Y labels
    ctx.font = "12px 'Segoe UI', Arial, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    for (let i = 0; i <= 5; i++) {
      const t = i / 5;
      const price = yMax - t * yRange;
      const y = pad.top + t * plotH;
      ctx.strokeStyle = "#e6edf5";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pad.left, y + 0.5);
      ctx.lineTo(pad.left + plotW, y + 0.5);
      ctx.stroke();
      ctx.fillStyle = "#7a8a9e";
      const label =
        "$" +
        price.toLocaleString("en-US", {
          minimumFractionDigits: price >= 100 ? 0 : 2,
          maximumFractionDigits: price >= 100 ? 0 : 2,
        });
      ctx.fillText(label, pad.left + plotW + 8, y);
    }

    // Volume bars (bottom strip of the plot)
    if (maxVol > 0 && data.length >= 2) {
      const volH = plotH * 0.16;
      const slot = plotW / data.length;
      for (let i = 0; i < data.length; i++) {
        if (!data[i].volume) continue;
        const up = data[i].price >= data[i - 1].price;
        const h = (data[i].volume / maxVol) * volH;
        ctx.fillStyle = up ? "rgba(26,154,99,0.35)" : "rgba(217,83,79,0.35)";
        ctx.fillRect(xForIndex(i) - Math.max(1, slot * 0.35), pad.top + plotH - h, Math.max(1.5, slot * 0.7), h);
      }
    }

    // X labels (first, middle, last tick)
    ctx.fillStyle = "#7a8a9e";
    ctx.textBaseline = "top";
    const xLabelY = pad.top + plotH + 8;
    const seen = new Set();
    for (const idx of [0, Math.floor((data.length - 1) / 2), data.length - 1]) {
      if (idx < 0 || idx >= data.length || seen.has(idx)) continue;
      seen.add(idx);
      const text = `t${data[idx].tick}`;
      const w = ctx.measureText(text).width;
      const x = xForIndex(idx);
      let tx = x - w / 2;
      if (idx === 0) tx = pad.left;
      if (idx === data.length - 1) tx = pad.left + plotW - w;
      ctx.fillText(text, tx, xLabelY);
    }

    // Average cost line
    if (holding.qty > 0 && holding.avgCost > 0) {
      const yAvg = yForPrice(holding.avgCost);
      ctx.save();
      ctx.strokeStyle = "#e0a03a";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.moveTo(pad.left, yAvg + 0.5);
      ctx.lineTo(pad.left + plotW, yAvg + 0.5);
      ctx.stroke();
      ctx.restore();
    }

    // Area fill
    if (data.length >= 2) {
      const gradient = ctx.createLinearGradient(0, pad.top, 0, pad.top + plotH);
      gradient.addColorStop(0, "rgba(47, 125, 241, 0.22)");
      gradient.addColorStop(1, "rgba(47, 125, 241, 0.01)");
      ctx.beginPath();
      ctx.moveTo(xForIndex(0), yForPrice(data[0].price));
      for (let i = 1; i < data.length; i++) ctx.lineTo(xForIndex(i), yForPrice(data[i].price));
      ctx.lineTo(xForIndex(data.length - 1), pad.top + plotH);
      ctx.lineTo(xForIndex(0), pad.top + plotH);
      ctx.closePath();
      ctx.fillStyle = gradient;
      ctx.fill();
    }

    // Price line
    ctx.beginPath();
    for (let i = 0; i < data.length; i++) {
      const x = xForIndex(i);
      const y = yForPrice(data[i].price);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = "#2f7df1";
    ctx.lineWidth = 2.25;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.stroke();

    // Last point + tag
    const lastIdx = data.length - 1;
    const lx = xForIndex(lastIdx);
    const ly = yForPrice(data[lastIdx].price);
    ctx.beginPath();
    ctx.arc(lx, ly, 4, 0, Math.PI * 2);
    ctx.fillStyle = "#2f7df1";
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2;
    ctx.stroke();

    const tagText = formatMoney(data[lastIdx].price);
    ctx.font = "bold 11px 'Segoe UI', Arial, sans-serif";
    const tagW = ctx.measureText(tagText).width + 12;
    const tagH = 22;
    let tagX = lx - tagW - 10;
    let tagY = ly - tagH / 2;
    if (tagX < pad.left + 2) tagX = lx + 10;
    tagY = clamp(tagY, pad.top + 2, pad.top + plotH - tagH - 2);
    ctx.fillStyle = "#1f6feb";
    roundRect(ctx, tagX, tagY, tagW, tagH, 5);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(tagText, tagX + tagW / 2, tagY + tagH / 2 + 0.5);

    ctx.restore();
    els.chartNote.textContent = `Showing ticks ${data[0].tick}–${data[data.length - 1].tick} (last ${data.length} points)`;
  }

  function roundRect(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }

  // -----------------------------
  // UI rendering
  // -----------------------------
  function renderControls() {
    const def = ASSET_DEFS_BY_ID[state.selectedSymbol];
    const basket = isBasket(def);
    els.derivedParamsNote.hidden = !basket;
    els.startPrice.disabled = basket;
    els.drift.disabled = basket;
    els.volatility.disabled = basket;

    if (basket) {
      const bySymbol = {};
      for (const c of Object.keys(def.basketWeights)) bySymbol[c] = state.assetParams[c].startPrice;
      els.startPrice.value = String(Math.round(basketPrice(def, bySymbol)));
      els.startPriceValue.textContent = formatMoney(Number(els.startPrice.value)).replace(".00", "");
      let wMu = 0;
      let wVol = 0;
      for (const [c, w] of Object.entries(def.basketWeights)) {
        wMu += w * state.assetParams[c].mu;
        wVol += w * state.assetParams[c].baseVol;
      }
      els.drift.value = String(Math.round(wMu * 100));
      els.driftValue.textContent = `${Math.round(wMu * 100)}% (derived)`;
      els.volatility.value = String(Math.round(wVol * 100));
      els.volatilityValue.textContent = `${Math.round(wVol * 100)}% (derived)`;
    } else {
      const ap = state.assetParams[state.selectedSymbol];
      els.startPrice.value = String(ap.startPrice);
      els.startPriceValue.textContent = formatMoney(ap.startPrice).replace(".00", "");
      els.drift.value = String(Math.round(ap.mu * 100));
      els.driftValue.textContent = `${Math.round(ap.mu * 100)}%`;
      els.volatility.value = String(Math.round(ap.baseVol * 100));
      els.volatilityValue.textContent = `${Math.round(ap.baseVol * 100)}%`;
    }

    const p = state.params;
    els.correlation.value = String(Math.round(p.correlation * 100));
    els.correlationValue.textContent = `${Math.round(p.correlation * 100)}%`;
    els.tailDf.value = Number.isFinite(p.tailDf) ? String(p.tailDf) : "inf";
    els.tailDfValue.textContent = Number.isFinite(p.tailDf) ? `t${p.tailDf}` : "Normal";
    els.jumpIntensity.value = String(Math.round(p.jumpLambda * 100));
    els.jumpIntensityValue.textContent = `${p.jumpLambda.toFixed(2)}/yr`;
    els.volClustering.value = String(Math.round(p.volClustering * 100));
    els.volClusteringValue.textContent = `${Math.round(p.volClustering * 100)}%`;
    els.riskFree.value = String(p.riskFree * 100);
    els.riskFreeValue.textContent = `${(p.riskFree * 100).toFixed(1)}%`;
    els.commission.value = String(p.commission);
    els.commissionValue.textContent = formatMoney(p.commission);
    els.regimeEnabled.checked = p.regimeEnabled;
    els.dtDays.value = String(p.dtDays);
    els.dtDaysValue.textContent = `${Number(p.dtDays).toFixed(1)} day${Number(p.dtDays) === 1 ? "" : "s"}/tick`;
    els.speed.value = String(p.speed);
    els.speedValue.textContent = `${p.speed} / sec`;

    els.symbolLabel.textContent = def.id;
    els.assetName.textContent = `${def.name} · ${def.sector}`;
    els.assetTypeBadge.textContent = def.type;
    els.assetTypeBadge.className = "badge " + (def.type === "ETF" ? "etf" : "stock");
    els.tradeSymbolLabel.textContent = def.id;
  }

  function renderRegime() {
    if (!state.params.regimeEnabled) {
      els.regimeBadge.textContent = "Regimes off";
      els.regimeBadge.className = "regime-badge normal";
      return;
    }
    const regime = REGIMES[state.regimeIndex];
    els.regimeBadge.textContent = `${regime.label} regime`;
    els.regimeBadge.className = "regime-badge " + regime.id;
  }

  function renderUniverse() {
    const rows = ASSET_DEFS.map((def) => {
      const price = priceOf(def.id);
      const hist = historyOf(def.id);
      const prevPrice = hist.length >= 2 ? hist[hist.length - 2].price : hist.length ? hist[0].price : price;
      const chgPct = prevPrice ? ((price - prevPrice) / prevPrice) * 100 : 0;
      const chgClass = chgPct > 0 ? "positive" : chgPct < 0 ? "negative" : "";
      const holding = state.spot.get(def.id);
      const own = holding ? `${holding.qty} sh` : "—";
      const selected = def.id === state.selectedSymbol ? " selected" : "";
      return `
        <tr class="asset-row${selected}" data-symbol="${def.id}" tabindex="0" role="button" aria-label="Chart ${def.id}">
          <td><strong>${def.id}</strong> <span class="asset-sub">${def.name}</span></td>
          <td><span class="badge ${def.type === "ETF" ? "etf" : "stock"}">${def.type}</span></td>
          <td class="num">${formatMoney(price)}</td>
          <td class="num ${chgClass}">${formatSignedPct(chgPct, 1)}</td>
          <td class="num">${(volOf(def.id) * 100).toFixed(1)}%</td>
          <td class="num">${(divYieldOf(def.id) * 100).toFixed(1)}%</td>
          <td class="spark">${sparkline(hist.map((h) => h.price))}</td>
          <td class="num">${own}</td>
        </tr>`;
    }).join("");
    els.universeBody.innerHTML = rows;
    const nStocks = ASSET_DEFS.filter((d) => d.type === "Stock").length;
    const nEtfs = ASSET_DEFS.filter((d) => d.type === "ETF").length;
    els.universeCount.textContent = `${ASSET_DEFS.length} assets · ${nStocks} stocks · ${nEtfs} ETFs`;
  }

  function renderStats() {
    const symbol = state.selectedSymbol;
    const price = priceOf(symbol);
    const hist = historyOf(symbol);
    const prevPrice = hist.length >= 2 ? hist[hist.length - 2].price : startPriceOf(symbol);
    const delta = price - prevPrice;
    const deltaPct = prevPrice ? (delta / prevPrice) * 100 : 0;

    els.currentPrice.textContent = formatMoney(price);
    els.priceChange.textContent = `${formatSignedMoney(delta)} (${formatSignedPct(deltaPct)})`;
    els.priceChange.className = "change " + (delta > 0 ? "up" : delta < 0 ? "down" : "");
    els.tickCount.textContent = String(state.tick);
    els.simTime.textContent = `${state.simDay.toFixed(1)}d`;
    els.currentVolValue.textContent = `${(volOf(symbol) * 100).toFixed(1)}%`;
    const { bid, ask } = bidAsk(symbol);
    els.bidAskValue.textContent = `${formatMoney(bid)} / ${formatMoney(ask)}`;

    const spotMV = spotMarketValue();
    const optionsMV = optionsMarketValue();
    const netWorth = state.cash + spotMV + optionsMV;
    const pl = netWorth - state.initialCash;
    const plPct = state.initialCash ? (pl / state.initialCash) * 100 : 0;

    els.cashValue.textContent = formatMoney(state.cash);
    els.holdingsValue.textContent = formatMoney(spotMV);
    els.optionsValue.textContent = formatMoney(optionsMV);
    els.netWorthValue.textContent = formatMoney(netWorth);
    els.plValue.textContent = `${formatSignedMoney(pl)} (${formatSignedPct(plPct)})`;
    els.plValue.className = "stat-value " + (pl > 0 ? "positive" : pl < 0 ? "negative" : "");
    els.realizedPlValue.textContent = formatSignedMoney(state.realizedPl);
    els.realizedPlValue.className =
      "stat-value " + (state.realizedPl > 0 ? "positive" : state.realizedPl < 0 ? "negative" : "");

    const amount = getTradeAmount();
    if (amount > 0) {
      const buyCost = amount * ask + state.params.commission;
      const sellProceeds = amount * bid - state.params.commission;
      els.tradeEstimate.textContent =
        `${amount} × ${symbol}: buy ≈ ${formatMoney(buyCost)} (ask ${formatMoney(ask)} + ${formatMoney(state.params.commission)} comm.) · ` +
        `sell ≈ ${formatMoney(sellProceeds)} (bid ${formatMoney(bid)})`;
    } else {
      els.tradeEstimate.textContent = "Enter an amount to see estimated cost/proceeds (bid/ask + commission).";
    }
  }

  function renderSpotHoldings() {
    if (state.spot.size === 0) {
      els.spotHoldingsBody.innerHTML = `<tr class="empty-row"><td colspan="6">No stocks or ETFs yet. Buy something above.</td></tr>`;
      return;
    }
    const rows = [...state.spot.entries()]
      .map(([symbol, h]) => {
        const price = priceOf(symbol);
        const value = h.qty * price;
        const pl = (price - h.avgCost) * h.qty;
        const plClass = pl > 0 ? "positive" : pl < 0 ? "negative" : "";
        return `
          <tr>
            <td><strong>${symbol}</strong></td>
            <td class="num">${h.qty}</td>
            <td class="num">${formatMoney(h.avgCost)}</td>
            <td class="num">${formatMoney(price)}</td>
            <td class="num">${formatMoney(value)}</td>
            <td class="num ${plClass}">${formatSignedMoney(pl)}</td>
          </tr>`;
      })
      .join("");
    els.spotHoldingsBody.innerHTML = rows;
  }

  function renderOptions() {
    const sel = ensureSelectedContract();
    // Keep the underlying/expiry selects in sync (rebuild expiry list lazily).
    if (els.optUnderlying.value !== sel.underlying) els.optUnderlying.value = sel.underlying;
    const expiries = nextExpiries(state.simDay, 3);
    const expiryKey = `${sel.underlying}|${expiries.join(",")}`;
    if (expiryKey !== cachedExpiryKey) {
      cachedExpiryKey = expiryKey;
      els.optExpiry.innerHTML = expiries
        .map((e) => `<option value="${e}">Day ${e} (${(e - state.simDay).toFixed(0)}d left)</option>`)
        .join("");
    }
    if (String(sel.expiryDay) !== els.optExpiry.value) els.optExpiry.value = String(sel.expiryDay);

    const spot = priceOf(sel.underlying);
    const strikes = generateStrikes(spot);
    const qty = Math.max(1, getOptQty());

    const rows = strikes
      .map((strike) => {
        const callQ = optionQuote(sel.underlying, "call", strike, sel.expiryDay);
        const putQ = optionQuote(sel.underlying, "put", strike, sel.expiryDay);
        const isSel = strike === sel.strike;
        const rowClass = isSel ? "selected-contract" : "";
        return `
          <tr class="${rowClass}" data-strike="${strike}">
            <td class="num"><strong>${strike.toFixed(2).replace(/\.00$/, "")}</strong>${Math.abs(strike - spot) < 1e-9 ? "" : ""}</td>
            <td class="num">${formatMoney(callQ.price)}</td>
            <td class="num">${callQ.delta.toFixed(2)}</td>
            <td><button class="chip" type="button" data-trade="buy" data-type="call" data-strike="${strike}">Buy call</button></td>
            <td class="num">${formatMoney(putQ.price)}</td>
            <td class="num">${putQ.delta.toFixed(2)}</td>
            <td><button class="chip" type="button" data-trade="buy" data-type="put" data-strike="${strike}">Buy put</button></td>
          </tr>`;
      })
      .join("");
    els.optChainBody.innerHTML = rows;

    // Selected-contract detail incl. Greeks (theta/day & vega per contract).
    const q = optionQuote(sel.underlying, sel.type, sel.strike, sel.expiryDay);
    const thetaPerDayPerContract = (q.theta / TRADING_DAYS_PER_YEAR) * OPTION_MULTIPLIER;
    const vegaPerContract = q.vega * OPTION_MULTIPLIER * 0.01; // per 1% vol move
    const breakeven = sel.type === "call" ? sel.strike + q.price : sel.strike - q.price;
    const costPerContract = q.price * OPTION_MULTIPLIER + OPTION_COMMISSION_PER_CONTRACT;
    els.optDetail.innerHTML =
      `<strong>${contractLabel(sel)}</strong> · spot ${formatMoney(q.spot)} · premium ${formatMoney(q.price)}/share ` +
      `(${formatMoney(costPerContract)}/contract) · IV ${(q.iv * 100).toFixed(1)}% · ` +
      `Δ ${q.delta.toFixed(3)}/share (${formatSignedMoney(q.delta * OPTION_MULTIPLIER)}/contract) · ` +
      `Γ ${q.gamma.toFixed(4)} · Θ ${formatSignedMoney(thetaPerDayPerContract)}/contract/day · ` +
      `Vega ${formatSignedMoney(vegaPerContract)}/contract per 1% vol · breakeven ${formatMoney(breakeven)} · ` +
      `${Math.max(0, sel.expiryDay - state.simDay).toFixed(1)} days to expiry`;

    els.optEstimate.textContent =
      `${qty} contract${qty === 1 ? "" : "s"} ≈ ${formatMoney(qty * costPerContract)} total cost (premium + ${formatMoney(OPTION_COMMISSION_PER_CONTRACT)}/contract commission). Max loss = cost paid.`;

    // Holdings table
    if (state.options.size === 0) {
      els.optHoldingsBody.innerHTML = `<tr class="empty-row"><td colspan="8">No options yet. Buy a call or put in the chain above.</td></tr>`;
      return;
    }
    const rowsH = [...state.options.values()]
      .map((h) => {
        const quote = optionQuote(h.underlying, h.type, h.strike, h.expiryDay);
        const value = h.qty * OPTION_MULTIPLIER * quote.price;
        const cost = h.qty * OPTION_MULTIPLIER * h.avgPremium;
        const pl = value - cost;
        const plClass = pl > 0 ? "positive" : pl < 0 ? "negative" : "";
        const daysLeft = Math.max(0, h.expiryDay - state.simDay).toFixed(1);
        return `
          <tr>
            <td><strong>${contractLabel(h)}</strong></td>
            <td class="num">${daysLeft}d</td>
            <td class="num">${h.qty}</td>
            <td class="num">${formatMoney(h.avgPremium)}</td>
            <td class="num">${formatMoney(quote.price)}</td>
            <td class="num">${formatMoney(value)}</td>
            <td class="num ${plClass}">${formatSignedMoney(pl)}</td>
            <td><button class="chip" type="button" data-close="${h.id}">Close all</button></td>
          </tr>`;
      })
      .join("");
    els.optHoldingsBody.innerHTML = rowsH;
  }

  function renderHistory() {
    els.historyCount.textContent = `${state.trades.length} event${state.trades.length === 1 ? "" : "s"}`;
    if (state.trades.length === 0) {
      els.historyBody.innerHTML = `<tr class="empty-row"><td colspan="6">No trades yet. Buy, sell, or collect a dividend to see your history.</td></tr>`;
      return;
    }
    const eventClass = {
      BUY: "side-buy",
      SELL: "side-sell",
      DIV: "side-div",
      EXPIRY: "side-expiry",
    };
    els.historyBody.innerHTML = state.trades
      .map(
        (t) => `
        <tr>
          <td>d${t.day.toFixed(1)}</td>
          <td class="${eventClass[t.event] || ""}">${t.event}</td>
          <td>${t.label}</td>
          <td class="num">${t.qtyText}</td>
          <td class="num">${formatMoney(t.price)}</td>
          <td class="num">${formatMoney(t.total)}</td>
        </tr>`,
      )
      .join("");
  }

  function render() {
    renderRegime();
    renderUniverse();
    renderStats();
    renderSpotHoldings();
    renderOptions();
    renderHistory();
    renderChart();
  }

  // -----------------------------
  // Selection helpers
  // -----------------------------
  function selectAsset(symbol) {
    if (!ASSET_DEFS_BY_ID[symbol]) return;
    state.selectedSymbol = symbol;
    if (ASSET_DEFS_BY_ID[symbol].optionable) {
      els.optUnderlying.value = symbol;
      const sel = ensureSelectedContract();
      sel.underlying = symbol;
      const expiries = nextExpiries(state.simDay, 3);
      if (!expiries.includes(sel.expiryDay)) sel.expiryDay = expiries[0];
      const strikes = generateStrikes(priceOf(symbol));
      sel.strike = strikes[Math.floor(strikes.length / 2)];
      cachedExpiryKey = "";
    }
    renderControls();
    render();
  }

  function syncParamsFromControls() {
    const p = state.params;
    p.correlation = Number(els.correlation.value) / 100;
    p.tailDf = els.tailDf.value === "inf" ? Infinity : Number(els.tailDf.value);
    p.jumpLambda = Number(els.jumpIntensity.value) / 100;
    p.volClustering = Number(els.volClustering.value) / 100;
    p.riskFree = Number(els.riskFree.value) / 100;
    p.commission = Number(els.commission.value);
    p.regimeEnabled = els.regimeEnabled.checked;
    p.dtDays = Number(els.dtDays.value);
    p.speed = Number(els.speed.value);
  }

  // -----------------------------
  // Presets
  // -----------------------------
  const PRESETS = {
    textbook: { correlation: 0, tailDf: Infinity, jumpLambda: 0, volClustering: 0, riskFree: 0.03, commission: 0, regimeEnabled: false },
    realistic: { correlation: 0.45, tailDf: 5, jumpLambda: 0.3, volClustering: 0.9, riskFree: 0.03, commission: 1, regimeEnabled: true },
    stressed: { correlation: 0.65, tailDf: 3, jumpLambda: 1.2, volClustering: 0.96, riskFree: 0.03, commission: 1, regimeEnabled: true },
  };

  function applyPreset(name) {
    const preset = PRESETS[name];
    if (!preset) return;
    Object.assign(state.params, preset);
    const def = ASSET_DEFS_BY_ID[state.selectedSymbol];
    if (!isBasket(def)) {
      const ap = state.assetParams[def.id];
      if (name === "textbook") {
        ap.mu = 0.08;
        ap.baseVol = 0.25;
      } else if (name === "realistic") {
        ap.mu = def.mu;
        ap.baseVol = def.baseVol;
      } else if (name === "stressed") {
        ap.mu = def.mu;
        ap.baseVol = Math.min(1.5, def.baseVol * 1.35);
      }
    }
    document.querySelectorAll(".preset-btn").forEach((b) =>
      b.classList.toggle("active", b.getAttribute("data-preset") === name),
    );
    renderControls();
    render();
  }

  function clearPresetActive() {
    document.querySelectorAll(".preset-btn").forEach((b) => b.classList.remove("active"));
  }

  // -----------------------------
  // Wiring
  // -----------------------------
  function bindControls() {
    // Selected-asset sliders
    els.startPrice.addEventListener("input", (e) => {
      if (isBasket(ASSET_DEFS_BY_ID[state.selectedSymbol])) return;
      state.assetParams[state.selectedSymbol].startPrice = Number(e.target.value);
      els.startPriceValue.textContent = formatMoney(Number(e.target.value)).replace(".00", "");
    });
    els.drift.addEventListener("input", (e) => {
      if (isBasket(ASSET_DEFS_BY_ID[state.selectedSymbol])) return;
      state.assetParams[state.selectedSymbol].mu = Number(e.target.value) / 100;
      els.driftValue.textContent = `${e.target.value}%`;
      clearPresetActive();
    });
    els.volatility.addEventListener("input", (e) => {
      if (isBasket(ASSET_DEFS_BY_ID[state.selectedSymbol])) return;
      state.assetParams[state.selectedSymbol].baseVol = Number(e.target.value) / 100;
      els.volatilityValue.textContent = `${e.target.value}%`;
      clearPresetActive();
    });

    // Global realism sliders
    els.correlation.addEventListener("input", (e) => {
      state.params.correlation = Number(e.target.value) / 100;
      els.correlationValue.textContent = `${e.target.value}%`;
      clearPresetActive();
    });
    els.tailDf.addEventListener("change", (e) => {
      state.params.tailDf = e.target.value === "inf" ? Infinity : Number(e.target.value);
      els.tailDfValue.textContent = e.target.value === "inf" ? "Normal" : `t${e.target.value}`;
      clearPresetActive();
    });
    els.jumpIntensity.addEventListener("input", (e) => {
      state.params.jumpLambda = Number(e.target.value) / 100;
      els.jumpIntensityValue.textContent = `${state.params.jumpLambda.toFixed(2)}/yr`;
      clearPresetActive();
    });
    els.volClustering.addEventListener("input", (e) => {
      state.params.volClustering = Number(e.target.value) / 100;
      els.volClusteringValue.textContent = `${e.target.value}%`;
      clearPresetActive();
    });
    els.riskFree.addEventListener("input", (e) => {
      state.params.riskFree = Number(e.target.value) / 100;
      els.riskFreeValue.textContent = `${Number(e.target.value).toFixed(1)}%`;
    });
    els.commission.addEventListener("input", (e) => {
      state.params.commission = Number(e.target.value);
      els.commissionValue.textContent = formatMoney(state.params.commission);
      renderStats();
    });
    els.regimeEnabled.addEventListener("change", (e) => {
      state.params.regimeEnabled = e.target.checked;
      clearPresetActive();
      renderRegime();
    });

    els.dtDays.addEventListener("input", (e) => {
      state.params.dtDays = Number(e.target.value);
      const v = Number(e.target.value);
      els.dtDaysValue.textContent = `${v.toFixed(1)} day${v === 1 ? "" : "s"}/tick`;
    });
    els.speed.addEventListener("input", (e) => {
      state.params.speed = Number(e.target.value);
      els.speedValue.textContent = `${state.params.speed} / sec`;
      startLoop();
      setRunning(state.running);
    });

    els.resetDefaultsBtn.addEventListener("click", () => {
      state.params = defaultParams();
      for (const def of ASSET_DEFS) {
        state.assetParams[def.id] = { mu: def.mu, baseVol: def.baseVol, startPrice: def.startPrice };
      }
      applyPreset("realistic");
      startLoop();
      setRunning(state.running);
    });

    document.querySelectorAll(".preset-btn").forEach((btn) => {
      btn.addEventListener("click", () => applyPreset(btn.getAttribute("data-preset")));
    });

    els.toggleSimBtn.addEventListener("click", () => setRunning(!state.running));
    els.stepBtn.addEventListener("click", () => stepSimulation(1));
    els.resetSimBtn.addEventListener("click", () => resetSimulation());

    // Universe selection (click + keyboard)
    els.universeBody.addEventListener("click", (e) => {
      const row = e.target.closest("tr[data-symbol]");
      if (row) selectAsset(row.getAttribute("data-symbol"));
    });
    els.universeBody.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const row = e.target.closest("tr[data-symbol]");
      if (row) {
        e.preventDefault();
        selectAsset(row.getAttribute("data-symbol"));
      }
    });

    // Spot trading
    els.buyBtn.addEventListener("click", buyShares);
    els.sellBtn.addEventListener("click", sellShares);
    els.tradeAmount.addEventListener("input", () => {
      renderStats();
      clearTradeMessage();
    });
    els.maxBuyBtn.addEventListener("click", () => {
      const { ask } = bidAsk(state.selectedSymbol);
      const max = Math.max(0, Math.floor((state.cash - state.params.commission) / ask));
      els.tradeAmount.value = String(max);
      renderStats();
      clearTradeMessage();
    });
    els.sellAllBtn.addEventListener("click", () => {
      els.tradeAmount.value = String(getSelectedHolding().qty);
      renderStats();
      clearTradeMessage();
    });
    document.querySelectorAll(".chip[data-amount]").forEach((btn) => {
      btn.addEventListener("click", () => {
        els.tradeAmount.value = btn.getAttribute("data-amount");
        renderStats();
        clearTradeMessage();
      });
    });
    els.resetPortfolioBtn.addEventListener("click", resetPortfolio);

    // Options controls
    els.optUnderlying.addEventListener("change", (e) => {
      const underlying = e.target.value;
      const sel = ensureSelectedContract();
      sel.underlying = underlying;
      const strikes = generateStrikes(priceOf(underlying));
      sel.strike = strikes[Math.floor(strikes.length / 2)];
      sel.type = "call";
      cachedExpiryKey = "";
      clearOptMessage();
      renderOptions();
    });
    els.optExpiry.addEventListener("change", (e) => {
      ensureSelectedContract().expiryDay = Number(e.target.value);
      renderOptions();
    });
    els.optQty.addEventListener("input", () => renderOptions());
    els.optBuyBtn.addEventListener("click", () => {
      const sel = ensureSelectedContract();
      buyOption({ ...sel, qty: getOptQty() });
    });
    els.optSellBtn.addEventListener("click", sellSelectedOption);

    els.optChainBody.addEventListener("click", (e) => {
      const row = e.target.closest("tr[data-strike]");
      if (!row) return;
      const sel = ensureSelectedContract();
      const strike = Number(row.getAttribute("data-strike"));
      const btn = e.target.closest("button[data-trade]");
      if (btn) {
        sel.type = btn.getAttribute("data-type");
        sel.strike = strike;
        buyOption({
          underlying: sel.underlying,
          type: sel.type,
          strike,
          expiryDay: sel.expiryDay,
          qty: getOptQty(),
        });
      } else {
        sel.strike = strike;
        renderOptions();
      }
    });

    els.optHoldingsBody.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-close]");
      if (!btn) return;
      const id = btn.getAttribute("data-close");
      const holding = state.options.get(id);
      if (!holding) return;
      const label = contractLabel(holding);
      const { proceeds } = sellOptionHolding(holding, holding.qty);
      setOptMessage(`Closed all of ${label} for ${formatMoney(proceeds)}.`, "success");
      render();
    });

    let resizeTimer = null;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => renderChart(), 60);
    });
  }

  // -----------------------------
  // Init
  // -----------------------------
  function init() {
    els.optUnderlying.innerHTML = OPTIONABLE_DEFS.map(
      (d) => `<option value="${d.id}">${d.id} — ${d.name}</option>`,
    ).join("");
    els.optUnderlying.value = "NOVA";
    buildRuntime();
    syncParamsFromControls();
    renderControls();
    bindControls();
    resetSimulation();
    setRunning(true);
    startLoop();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
