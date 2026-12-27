// Defensive pullback trend-following paper bot for agent-fun/bars-replay/v1.
//
// Long only, no leverage, deterministic. The bot stays in cash unless a liquid symbol is in a
// short-term uptrend (close above its 12-hour mean), has pulled back modestly over the last 10
// hours, and prints an up close (a reversal bar). Only the strongest few setups are taken, each
// at a small weight, with a fixed profit target, a hard stop and a short time stop so risk per
// trade and total exposure stay tightly bounded. Orders are decided on a bar's close and fill at
// the next bar's open, as the protocol specifies.

import { BPS, runBars, type Bar, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const TREND_BARS = 12;
const LOOKBACK_BARS = 10;
const ATR_BARS = 14;
const MIN_HISTORY = 16;
const MIN_PULLBACK = 0.003;
// Exits are compared on position value against cost (which includes the buy fee): a +1.2% price
// target and a -1.5% price stop from the fill price are about 1011/1000 and 984/1000 of cost.
const TAKE_PROFIT_NUM = 1011n;
const TAKE_PROFIT_DEN = 1000n;
const STOP_LOSS_NUM = 984n;
const STOP_LOSS_DEN = 1000n;
const TIME_STOP_BARS = 6;
const MAX_POSITIONS = 5;
const POSITION_PCT = 12n;
const MAX_WEIGHT_BPS = 2500n;
const MAX_SLIPPAGE_BPS = 100;
const MIN_DEPTH_RAW = 1_000_000_000_000n; // $1,000,000 per pool hop, USDC 6 decimals
const MAX_IMPACT_BPS = 12n;
const MIN_ATR_PCT = 0.0015;
const MAX_ATR_PCT = 0.05;
const INTERVAL_MS = { '1m': 60_000, '1h': 3_600_000, '1d': 86_400_000 } as const;

interface SymState {
  closes: number[];
  prevClose: number | null;
  atr: number | null;
  trSeed: number[];
  trendSma: number | null;
}

const states = new Map<string, SymState>();
const openedAt = new Map<string, number>();

function getState(symbol: string): SymState {
  let s = states.get(symbol);
  if (s === undefined) {
    s = { closes: [], prevClose: null, atr: null, trSeed: [], trendSma: null };
    states.set(symbol, s);
  }
  return s;
}

function meanLast(xs: readonly number[], n: number): number {
  let sum = 0;
  for (let i = xs.length - n; i < xs.length; i++) sum += xs[i]!;
  return sum / n;
}

function push(bar: Bar): SymState {
  const s = getState(bar.symbol);
  const h = Number(bar.h);
  const l = Number(bar.l);
  const c = Number(bar.c);
  if (s.prevClose !== null) {
    const tr = Math.max(h - l, Math.abs(h - s.prevClose), Math.abs(l - s.prevClose));
    if (s.atr === null) {
      s.trSeed.push(tr);
      if (s.trSeed.length === ATR_BARS) {
        let sum = 0;
        for (const x of s.trSeed) sum += x;
        s.atr = sum / ATR_BARS;
      }
    } else {
      s.atr = (s.atr * (ATR_BARS - 1) + tr) / ATR_BARS;
    }
  }
  s.prevClose = c;
  s.closes.push(c);
  if (s.closes.length > 64) s.closes.shift();
  s.trendSma = s.closes.length >= TREND_BARS ? meanLast(s.closes, TREND_BARS) : null;
  return s;
}

/** Entry score (higher is stronger), or null when the setup is not clear enough. */
function entryScore(state: BarsState, symbol: string, bar: Bar): number | null {
  if (bar.v === '0') return null;
  const s = states.get(symbol)!;
  if (s.closes.length < MIN_HISTORY || s.trendSma === null || s.atr === null) return null;
  const c = s.closes[s.closes.length - 1]!;
  const prev = s.prevClose === null ? c : s.closes[s.closes.length - 2]!;
  if (!(c > s.trendSma)) return null;
  if (!(c > prev)) return null;
  const earlier = s.closes[s.closes.length - 1 - LOOKBACK_BARS]!;
  const pullback = c / earlier - 1;
  if (!(pullback < -MIN_PULLBACK)) return null;
  const atrPct = s.atr / c;
  if (!(atrPct >= MIN_ATR_PCT) || atrPct > MAX_ATR_PCT) return null;
  // Round-trip liquidity: every pool hop deep enough and our ticket's estimated impact small.
  const depth = state.depthAt(symbol);
  if (depth === null) return null;
  for (const d of depth) if (d < MIN_DEPTH_RAW) return null;
  return -pullback + (c / prev - 1);
}

function shouldExit(state: BarsState, symbol: string, held: { qty: bigint; cost: bigint }, now: number, intervalMs: number): boolean {
  const value = state.value(symbol, held.qty);
  if (value * TAKE_PROFIT_DEN >= held.cost * TAKE_PROFIT_NUM) return true;
  if (value * STOP_LOSS_DEN <= held.cost * STOP_LOSS_NUM) return true;
  const opened = openedAt.get(symbol);
  if (opened !== undefined && now - opened >= TIME_STOP_BARS * intervalMs) return true;
  return false;
}

await runBars({
  onHello() {
    states.clear();
    openedAt.clear();
  },
  onBatch(state, batch) {
    for (const f of batch.fills) {
      if (f.side === 'buy' && f.status === 'filled') openedAt.set(f.symbol, batch.t);
      else if (f.side === 'sell' && f.status === 'filled') openedAt.delete(f.symbol);
    }

    const fresh = new Map<string, Bar>();
    for (const bar of batch.bars) {
      push(bar);
      fresh.set(bar.symbol, bar);
    }
    if (state.warmingUp) return [];

    const { caps, fees } = state.hello;
    const intervalMs = INTERVAL_MS[state.hello.bar_interval];
    const minNotional = BigInt(fees.min_notional_quote_units);
    const byWeight = (BigInt(caps.max_weight_bps) * state.equity) / BPS;
    const ticketCap = (state.equity * POSITION_PCT) / 100n;
    const maxTicket = ticketCap < byWeight ? ticketCap : byWeight;
    const maxWeight = BigInt(caps.max_weight_bps);
    const weightCap = maxWeight < MAX_WEIGHT_BPS ? maxWeight : MAX_WEIGHT_BPS;

    const sells: SellInput[] = [];
    const entries: { symbol: string; notional: bigint; score: number }[] = [];

    for (const { symbol } of state.hello.symbols) {
      const bar = fresh.get(symbol);
      if (bar === undefined) continue;
      const held = state.positions.get(symbol);
      if (held !== undefined) {
        if (shouldExit(state, symbol, held, batch.t, intervalMs)) {
          sells.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        }
      } else {
        const score = entryScore(state, symbol, bar);
        if (score === null) continue;
        let slice = maxTicket;
        const weightRoom = (weightCap * state.equity) / BPS;
        if (weightRoom < slice) slice = weightRoom;
        if (slice < minNotional) continue;
        const impact = state.impactBps(symbol, slice);
        if (impact === null || impact > MAX_IMPACT_BPS) continue;
        entries.push({ symbol, notional: slice, score });
      }
    }

    const orders: (SellInput | BuyInput)[] = sells.slice(0, caps.max_orders_per_bar);
    entries.sort((a, b) => b.score - a.score);
    const maxPositions = Math.min(MAX_POSITIONS, caps.max_open_positions);
    let room = maxPositions - state.positions.size;
    let cash = state.cash;
    for (const e of entries) {
      if (room <= 0 || orders.length >= caps.max_orders_per_bar) break;
      let slice = e.notional;
      if (cash < slice) slice = cash;
      if (slice < minNotional) break;
      const impact = state.impactBps(e.symbol, slice);
      if (impact === null || impact > MAX_IMPACT_BPS) continue;
      orders.push({ side: 'buy', symbol: e.symbol, notional_quote_units: slice, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cash -= slice;
      room--;
    }
    return orders;
  },
});
