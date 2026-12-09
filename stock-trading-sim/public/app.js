(() => {
  "use strict";

  // -----------------------------
  // Utilities
  // -----------------------------
  const $ = (id) => document.getElementById(id);

  function clamp(n, min, max) {
    return Math.min(max, Math.max(min, n));
  }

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
    return sign + formatMoney(Math.abs(value)).replace("-", "");
  }

  function formatPct(value, digits = 2) {
    return `${value.toFixed(digits)}%`;
  }

  function formatSignedPct(value, digits = 2) {
    const sign = value > 0 ? "+" : "";
    return `${sign}${value.toFixed(digits)}%`;
  }

  // Standard normal via Box-Muller transform
  function randn() {
    let u = 0;
    let v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
  }

  // -----------------------------
  // DOM
  // -----------------------------
  const els = {
    statusDot: $("statusDot"),
    statusText: $("statusText"),
    symbolLabel: $("symbolLabel"),
    currentPrice: $("currentPrice"),
    priceChange: $("priceChange"),
    tickCount: $("tickCount"),
    simTime: $("simTime"),
    chart: $("priceChart"),
    chartEmpty: $("chartEmpty"),
    chartNote: $("chartNote"),

    startPrice: $("startPrice"),
    startPriceValue: $("startPriceValue"),
    drift: $("drift"),
    driftValue: $("driftValue"),
    volatility: $("volatility"),
    volatilityValue: $("volatilityValue"),
    dtDays: $("dtDays"),
    dtDaysValue: $("dtDaysValue"),
    speed: $("speed"),
    speedValue: $("speedValue"),

    resetDefaultsBtn: $("resetDefaultsBtn"),
    toggleSimBtn: $("toggleSimBtn"),
    stepBtn: $("stepBtn"),
    resetSimBtn: $("resetSimBtn"),

    cashValue: $("cashValue"),
    sharesValue: $("sharesValue"),
    holdingsValue: $("holdingsValue"),
    netWorthValue: $("netWorthValue"),
    plValue: $("plValue"),
    avgPriceValue: $("avgPriceValue"),
    resetPortfolioBtn: $("resetPortfolioBtn"),

    tradeAmount: $("tradeAmount"),
    maxBuyBtn: $("maxBuyBtn"),
    sellAllBtn: $("sellAllBtn"),
    buyBtn: $("buyBtn"),
    sellBtn: $("sellBtn"),
    tradeEstimate: $("tradeEstimate"),
    tradeMessage: $("tradeMessage"),

    historyBody: $("historyBody"),
    historyCount: $("historyCount"),
  };

  // -----------------------------
  // Config / state
  // -----------------------------
  const DEFAULTS = {
    startPrice: 100,
    driftPct: 8,       // annual %
    volPct: 25,        // annual %
    dtDays: 1,         // trading days per tick
    speed: 4,          // ticks per second
    initialCash: 10000,
  };

  const TRADING_DAYS_PER_YEAR = 252;
  const MAX_HISTORY_POINTS = 500; // stored points (includes t=0)
  const VISIBLE_POINTS = 200;     // shown on chart

  const state = {
    // model params (current)
    startPrice: DEFAULTS.startPrice,
    mu: DEFAULTS.driftPct / 100,
    sigma: DEFAULTS.volPct / 100,
    dtDays: DEFAULTS.dtDays,
    speed: DEFAULTS.speed,

    // simulation
    running: true,
    tick: 0,
    prices: [], // { tick, price }

    // portfolio
    initialCash: DEFAULTS.initialCash,
    cash: DEFAULTS.initialCash,
    shares: 0,
    avgCost: 0,
    trades: [], // newest first
  };

  let timerId = null;

  // -----------------------------
  // Simulation (GBM)
  // -----------------------------
  function gbmNextPrice(price, mu, sigma, dtYears) {
    // S(t+dt) = S(t) * exp((mu - 0.5*sigma^2)*dt + sigma*sqrt(dt)*Z)
    const z = randn();
    const driftTerm = (mu - 0.5 * sigma * sigma) * dtYears;
    const diffusionTerm = sigma * Math.sqrt(dtYears) * z;
    const next = price * Math.exp(driftTerm + diffusionTerm);

    // Guard against numerical weirdness; prices should stay positive.
    if (!Number.isFinite(next) || next <= 0) {
      return Math.max(0.01, price * 0.01);
    }
    return next;
  }

  function currentPrice() {
    if (state.prices.length === 0) return state.startPrice;
    return state.prices[state.prices.length - 1].price;
  }

  function previousPrice() {
    if (state.prices.length < 2) return state.startPrice;
    return state.prices[state.prices.length - 2].price;
  }

  function resetSimulation() {
    state.tick = 0;
    state.prices = [{ tick: 0, price: state.startPrice }];
    clearTradeMessage();
    render();
  }

  function stepSimulation(steps = 1) {
    const dtYears = state.dtDays / TRADING_DAYS_PER_YEAR;
    for (let i = 0; i < steps; i++) {
      const last = currentPrice();
      const next = gbmNextPrice(last, state.mu, state.sigma, dtYears);
      state.tick += 1;
      state.prices.push({ tick: state.tick, price: next });
    }
    // Keep a bounded history buffer (but always keep at least 2 points)
    if (state.prices.length > MAX_HISTORY_POINTS) {
      state.prices = state.prices.slice(state.prices.length - MAX_HISTORY_POINTS);
    }
    render();
  }

  function startLoop() {
    stopLoop();
    const intervalMs = Math.max(20, Math.round(1000 / state.speed));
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
  // Portfolio / trading
  // -----------------------------
  function portfolioValue() {
    return state.cash + state.shares * currentPrice();
  }

  function getTradeAmount() {
    const raw = Number(els.tradeAmount.value);
    if (!Number.isFinite(raw)) return 0;
    return Math.floor(raw);
  }

  function setTradeMessage(text, type) {
    els.tradeMessage.textContent = text;
    els.tradeMessage.className = "trade-message " + (type || "");
  }

  function clearTradeMessage() {
    setTradeMessage("", "");
  }

  function recordTrade(side, shares, price) {
    state.trades.unshift({
      tick: state.tick,
      side,
      shares,
      price,
      total: shares * price,
    });
    // Cap trade history
    if (state.trades.length > 100) state.trades.length = 100;
  }

  function buyShares() {
    const amount = getTradeAmount();
    const price = currentPrice();
    if (amount <= 0) {
      setTradeMessage("Enter a share amount greater than zero.", "error");
      return;
    }
    const cost = amount * price;
    if (cost > state.cash + 1e-9) {
      const maxAffordable = Math.floor(state.cash / price);
      setTradeMessage(
        `Not enough cash. You can afford ${maxAffordable} share${maxAffordable === 1 ? "" : "s"} at ${formatMoney(price)}.`,
        "error"
      );
      return;
    }

    const totalShares = state.shares + amount;
    const totalCostBasis = state.avgCost * state.shares + cost;
    state.shares = totalShares;
    state.avgCost = totalShares > 0 ? totalCostBasis / totalShares : 0;
    state.cash -= cost;
    recordTrade("BUY", amount, price);
    setTradeMessage(`Bought ${amount} share${amount === 1 ? "" : "s"} at ${formatMoney(price)}.`, "success");
    render();
  }

  function sellShares() {
    const amount = getTradeAmount();
    const price = currentPrice();
    if (amount <= 0) {
      setTradeMessage("Enter a share amount greater than zero.", "error");
      return;
    }
    if (amount > state.shares) {
      setTradeMessage(
        `You only own ${state.shares} share${state.shares === 1 ? "" : "s"} to sell.`,
        "error"
      );
      return;
    }

    const proceeds = amount * price;
    state.shares -= amount;
    state.cash += proceeds;
    if (state.shares === 0) state.avgCost = 0;
    recordTrade("SELL", amount, price);
    setTradeMessage(`Sold ${amount} share${amount === 1 ? "" : "s"} at ${formatMoney(price)}.`, "success");
    render();
  }

  function resetPortfolio() {
    state.cash = state.initialCash;
    state.shares = 0;
    state.avgCost = 0;
    state.trades = [];
    clearTradeMessage();
    render();
  }

  // -----------------------------
  // Chart rendering (canvas)
  // -----------------------------
  function getVisiblePrices() {
    const total = state.prices.length;
    if (total <= VISIBLE_POINTS) return state.prices;
    return state.prices.slice(total - VISIBLE_POINTS);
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

    const data = getVisiblePrices();
    els.chartEmpty.classList.toggle("show", data.length === 0);

    if (data.length === 0) {
      ctx.restore();
      return;
    }

    const pad = { top: 20, right: 64, bottom: 34, left: 16 };
    const plotW = cssWidth - pad.left - pad.right;
    const plotH = cssHeight - pad.top - pad.bottom;

    // Y range
    let minP = Infinity;
    let maxP = -Infinity;
    for (const p of data) {
      if (p.price < minP) minP = p.price;
      if (p.price > maxP) maxP = p.price;
    }
    // Include avg cost line in range if visible/relevant
    if (state.shares > 0 && state.avgCost > 0) {
      minP = Math.min(minP, state.avgCost);
      maxP = Math.max(maxP, state.avgCost);
    }
    // Include start price for context
    minP = Math.min(minP, state.startPrice);
    maxP = Math.max(maxP, state.startPrice);

    if (minP === maxP) {
      minP = minP * 0.98;
      maxP = maxP * 1.02;
    }
    const range = maxP - minP;
    const yPad = range * 0.12;
    const yMin = Math.max(0, minP - yPad);
    const yMax = maxP + yPad;
    const yRange = yMax - yMin || 1;

    const xForIndex = (i) => {
      if (data.length === 1) return pad.left + plotW / 2;
      return pad.left + (i / (data.length - 1)) * plotW;
    };
    const yForPrice = (price) => {
      return pad.top + (1 - (price - yMin) / yRange) * plotH;
    };

    // Gridlines + Y labels
    const gridLines = 5;
    ctx.font = "12px 'Segoe UI', Arial, sans-serif";
    ctx.fillStyle = "#7a8a9e";
    ctx.strokeStyle = "#e6edf5";
    ctx.lineWidth = 1;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";

    for (let i = 0; i <= gridLines; i++) {
      const t = i / gridLines;
      const price = yMax - t * yRange;
      const y = pad.top + t * plotH;
      ctx.beginPath();
      ctx.moveTo(pad.left, y + 0.5);
      ctx.lineTo(pad.left + plotW, y + 0.5);
      ctx.stroke();

      ctx.fillStyle = "#7a8a9e";
      const label = "$" + price.toLocaleString("en-US", {
        minimumFractionDigits: price >= 100 ? 0 : 2,
        maximumFractionDigits: price >= 100 ? 0 : 2,
      });
      ctx.fillText(label, pad.left + plotW + 8, y);
    }

    // X labels (first, middle, last tick)
    ctx.fillStyle = "#7a8a9e";
    ctx.textBaseline = "top";
    const xLabelY = pad.top + plotH + 8;
    const labelIndices = [0, Math.floor((data.length - 1) / 2), data.length - 1];
    const seen = new Set();
    for (const idx of labelIndices) {
      if (idx < 0 || idx >= data.length || seen.has(idx)) continue;
      seen.add(idx);
      const tick = data[idx].tick;
      const x = xForIndex(idx);
      const text = `t${tick}`;
      const w = ctx.measureText(text).width;
      let tx = x - w / 2;
      if (idx === 0) tx = pad.left;
      if (idx === data.length - 1) tx = pad.left + plotW - w;
      ctx.fillText(text, tx, xLabelY);
    }

    // Average buy price line
    if (state.shares > 0 && state.avgCost > 0) {
      const yAvg = yForPrice(state.avgCost);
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

    // Area fill under price line
    if (data.length >= 2) {
      const gradient = ctx.createLinearGradient(0, pad.top, 0, pad.top + plotH);
      gradient.addColorStop(0, "rgba(47, 125, 241, 0.22)");
      gradient.addColorStop(1, "rgba(47, 125, 241, 0.01)");
      ctx.beginPath();
      ctx.moveTo(xForIndex(0), yForPrice(data[0].price));
      for (let i = 1; i < data.length; i++) {
        ctx.lineTo(xForIndex(i), yForPrice(data[i].price));
      }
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

    // Current price point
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

    // Last price tag
    const lastPrice = data[lastIdx].price;
    const tagText = formatMoney(lastPrice);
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

    // Update note
    const fromTick = data[0].tick;
    const toTick = data[data.length - 1].tick;
    els.chartNote.textContent = `Showing ticks ${fromTick}–${toTick} (last ${data.length} points)`;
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
    els.startPrice.value = String(state.startPrice);
    els.startPriceValue.textContent = formatMoney(state.startPrice).replace(".00", "");

    els.drift.value = String(Math.round(state.mu * 100));
    els.driftValue.textContent = `${Math.round(state.mu * 100)}%`;

    els.volatility.value = String(Math.round(state.sigma * 100));
    els.volatilityValue.textContent = `${Math.round(state.sigma * 100)}%`;

    els.dtDays.value = String(state.dtDays);
    els.dtDaysValue.textContent = `${Number(state.dtDays).toFixed(1)} day${Number(state.dtDays) === 1 ? "" : "s"}/tick`;

    els.speed.value = String(state.speed);
    els.speedValue.textContent = `${state.speed} / sec`;
  }

  function renderStats() {
    const price = currentPrice();
    const prev = previousPrice();
    const delta = price - prev;
    const deltaPct = prev !== 0 ? (delta / prev) * 100 : 0;

    els.currentPrice.textContent = formatMoney(price);
    els.priceChange.textContent = `${formatSignedMoney(delta)} (${formatSignedPct(deltaPct)})`;
    els.priceChange.className = "change " + (delta > 0 ? "up" : delta < 0 ? "down" : "");

    els.tickCount.textContent = String(state.tick);
    const simDays = state.tick * state.dtDays;
    els.simTime.textContent = `${simDays.toFixed(1)}d`;

    const holdings = state.shares * price;
    const netWorth = state.cash + holdings;
    const pl = netWorth - state.initialCash;
    const plPct = state.initialCash !== 0 ? (pl / state.initialCash) * 100 : 0;

    els.cashValue.textContent = formatMoney(state.cash);
    els.sharesValue.textContent = String(state.shares);
    els.holdingsValue.textContent = formatMoney(holdings);
    els.netWorthValue.textContent = formatMoney(netWorth);

    els.plValue.textContent = `${formatSignedMoney(pl)} (${formatSignedPct(plPct)})`;
    els.plValue.className = "stat-value " + (pl > 0 ? "positive" : pl < 0 ? "negative" : "");

    els.avgPriceValue.textContent = state.shares > 0 ? formatMoney(state.avgCost) : "—";

    // Trade estimate
    const amount = getTradeAmount();
    if (amount > 0) {
      const cost = amount * price;
      els.tradeEstimate.textContent = `Estimated cost/proceeds: ${formatMoney(cost)} (${amount} × ${formatMoney(price)})`;
    } else {
      els.tradeEstimate.textContent = "Enter an amount to see estimated cost/proceeds.";
    }
  }

  function renderHistory() {
    els.historyCount.textContent = `${state.trades.length} trade${state.trades.length === 1 ? "" : "s"}`;

    if (state.trades.length === 0) {
      els.historyBody.innerHTML = `
        <tr class="empty-row">
          <td colspan="5">No trades yet. Buy or sell to see your history.</td>
        </tr>`;
      return;
    }

    const rows = state.trades.map((t) => {
      const sideClass = t.side === "BUY" ? "side-buy" : "side-sell";
      return `
        <tr>
          <td>${t.tick}</td>
          <td class="${sideClass}">${t.side}</td>
          <td>${t.shares}</td>
          <td>${formatMoney(t.price)}</td>
          <td>${formatMoney(t.total)}</td>
        </tr>`;
    }).join("");

    els.historyBody.innerHTML = rows;
  }

  function render() {
    renderStats();
    renderChart();
    renderHistory();
  }

  // -----------------------------
  // Wiring
  // -----------------------------
  function syncParamsFromControls() {
    state.startPrice = Number(els.startPrice.value);
    state.mu = Number(els.drift.value) / 100;
    state.sigma = Number(els.volatility.value) / 100;
    state.dtDays = Number(els.dtDays.value);
    state.speed = Number(els.speed.value);
  }

  function bindControls() {
    els.startPrice.addEventListener("input", (e) => {
      state.startPrice = Number(e.target.value);
      els.startPriceValue.textContent = formatMoney(state.startPrice).replace(".00", "");
      // Only affects next reset; show hint via estimate area not necessary.
    });

    els.drift.addEventListener("input", (e) => {
      state.mu = Number(e.target.value) / 100;
      els.driftValue.textContent = `${e.target.value}%`;
    });

    els.volatility.addEventListener("input", (e) => {
      state.sigma = Number(e.target.value) / 100;
      els.volatilityValue.textContent = `${e.target.value}%`;
    });

    els.dtDays.addEventListener("input", (e) => {
      state.dtDays = Number(e.target.value);
      const v = Number(e.target.value);
      els.dtDaysValue.textContent = `${v.toFixed(1)} day${v === 1 ? "" : "s"}/tick`;
    });

    els.speed.addEventListener("input", (e) => {
      state.speed = Number(e.target.value);
      els.speedValue.textContent = `${state.speed} / sec`;
      startLoop(); // restart interval with new speed
      setRunning(state.running); // keep status in sync
    });

    els.resetDefaultsBtn.addEventListener("click", () => {
      state.startPrice = DEFAULTS.startPrice;
      state.mu = DEFAULTS.driftPct / 100;
      state.sigma = DEFAULTS.volPct / 100;
      state.dtDays = DEFAULTS.dtDays;
      state.speed = DEFAULTS.speed;
      renderControls();
      startLoop();
      setRunning(state.running);
      render();
    });

    els.toggleSimBtn.addEventListener("click", () => {
      setRunning(!state.running);
    });

    els.stepBtn.addEventListener("click", () => {
      // Allow stepping even when paused
      stepSimulation(1);
    });

    els.resetSimBtn.addEventListener("click", () => {
      resetSimulation();
    });

    // Trading
    els.buyBtn.addEventListener("click", buyShares);
    els.sellBtn.addEventListener("click", sellShares);

    els.tradeAmount.addEventListener("input", () => {
      renderStats();
      clearTradeMessage();
    });

    els.maxBuyBtn.addEventListener("click", () => {
      const price = currentPrice();
      const max = Math.floor(state.cash / price);
      els.tradeAmount.value = String(max);
      renderStats();
      clearTradeMessage();
    });

    els.sellAllBtn.addEventListener("click", () => {
      els.tradeAmount.value = String(state.shares);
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

    // Redraw chart on resize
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
    syncParamsFromControls();
    renderControls();
    resetSimulation(); // also renders
    bindControls();
    setRunning(true);
    startLoop();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
