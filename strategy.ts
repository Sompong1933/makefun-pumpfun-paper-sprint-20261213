// Pump.fun paper sprint — deterministic momentum scalper.
//
// Idea: most pump.fun curves dump after their first run, so entries are few,
// small and fast. A curve is bought only while its short tape shows broad,
// accelerating buy pressure that is still early (price up a lot over the
// window but not yet parabolic, sitting near its window high). Positions are
// capped hard, pyramided only into strength, and exited by stop-loss,
// trailing stop or a hold cap — never held hoping for a recovery.
//
// Everything here is deterministic: no clock, no randomness, no network.
// Iteration runs only over insertion-ordered maps fed by the batch stream, so
// two runs on the same data produce byte-identical action logs.

import {
  LAMPORTS_PER_SOL,
  type Batch,
  type Bot,
  type BotState,
  type OrderInput,
} from './vendor/makefun-bot.ts';

export interface Params {
  /** Tape window, in slots. */
  windowSlots: number;
  /** Net buy-minus-sell SOL over the window required to enter. */
  minNetInflowSol: number;
  /** Minimum buy trades in the window. */
  minBuys: number;
  /** Minimum distinct buyers in the window. */
  minBuyers: number;
  /** Minimum price rise over the window, in bps. */
  minRiseBps: number;
  /** Maximum price rise over the window, in bps (avoid parabolic tops). */
  maxRiseBps: number;
  /** Maximum distance of the current price below the window high, in bps. */
  maxOffHighBps: number;
  /** Minimum curve age at entry, in slots. */
  minAgeSlots: number;
  /** Minimum real SOL reserves at entry. */
  minReservesSol: number;
  /** Maximum real SOL reserves at entry. */
  maxReservesSol: number;
  /** First buy size, in SOL. */
  firstBuySol: number;
  /** Each pyramid buy size, in SOL. */
  pyramidSol: number;
  /** Maximum total spent per position, in SOL. */
  maxPerPositionSol: number;
  /** Maximum open positions at once. */
  maxPositions: number;
  /** Stop-loss vs average cost price, in bps. */
  stopLossBps: number;
  /** Peak gain that arms the trailing stop, in bps. */
  trailingArmBps: number;
  /** Drop from the peak that triggers the trailing exit, in bps. */
  trailingDropBps: number;
  /** Take-profit vs average cost price, in bps (0 = off). */
  takeProfitBps: number;
  /** Maximum hold length, in slots. */
  holdCapSlots: number;
  /** Price rise since the last buy that allows a pyramid buy, in bps. */
  pyramidRiseBps: number;
  /** Max slippage on every order, in bps. */
  slippageBps: number;
}

export const DEFAULT_PARAMS: Params = {
  // Chosen from the sweep plateau, not the single best cell: the whole
  // neighbourhood (stop-loss 1500-1800, take-profit 2000-3000, first buy
  // 0.06 SOL, min rise 3000-4000) scores +0.11..+0.20 SOL mean over 4
  // fail-key draws, positive even without the two best round trips, worst
  // draw above +0.10 — and at min rise 3000 all four 6h slices of the dev
  // window are positive (+0.02..+0.09 SOL), which the 3500 setting did not
  // manage. Buyer breadth (12) and curve age (100 slots) are load-bearing:
  // loosening either turns the sweep negative.
  windowSlots: 24,
  minNetInflowSol: 2,
  minBuys: 5,
  minBuyers: 12,
  minRiseBps: 3000,
  maxRiseBps: 12000,
  maxOffHighBps: 1500,
  minAgeSlots: 100,
  minReservesSol: 2,
  maxReservesSol: 60,
  firstBuySol: 0.06,
  pyramidSol: 0.04,
  maxPerPositionSol: 0.06,
  maxPositions: 5,
  stopLossBps: 1500,
  trailingArmBps: 500,
  trailingDropBps: 1500,
  takeProfitBps: 3000,
  holdCapSlots: 240,
  pyramidRiseBps: 800,
  slippageBps: 500,
};

const SOL = 1_000_000_000;
const MIN_ENTRY_SOL = 0.011; // round-trip guardrail is 0.01 SOL; keep a margin

interface TapeTrade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number; // SOL per token after this trade
}

interface LedgerEntry {
  entrySlot: number;
  peakPrice: number;
  lastBuyPrice: number;
  spentSol: number;
  buys: number;
}

/** SOL per token from a curve's virtual reserves (0 when unusable). */
function curvePrice(state: BotState, mint: string): number {
  const c = state.curves.get(mint);
  if (c === undefined) return 0;
  const vt = Number(c.virtual_token_reserves);
  const vq = Number(c.virtual_quote_reserves);
  if (vt <= 0 || vq <= 0) return 0;
  return vq / vt;
}

export function createStrategy(params: Params): Bot {
  const tapes = new Map<string, TapeTrade[]>();
  const ledger = new Map<string, LedgerEntry>();

  function pruneTape(mint: string, nowSlot: number): TapeTrade[] {
    const tape = tapes.get(mint);
    if (tape === undefined) return [];
    const cutoff = nowSlot - params.windowSlots;
    let start = 0;
    while (start < tape.length && tape[start]!.slot <= cutoff) start++;
    if (start > 0) tape.splice(0, start);
    return tape;
  }

  function tapeStats(tape: TapeTrade[], nowSlot: number): {
    ok: boolean;
    buys: number;
    buyers: number;
    netInflow: number;
    riseBps: number;
    offHighBps: number;
    accelerating: boolean;
  } {
    const bad = { ok: false, buys: 0, buyers: 0, netInflow: 0, riseBps: 0, offHighBps: 0, accelerating: false };
    if (tape.length < 6) return bad;
    let buys = 0;
    let netInflow = 0;
    let firstPrice = 0;
    let lastPrice = 0;
    let high = 0;
    const buyers = new Set<string>();
    const midSlot = nowSlot - params.windowSlots / 2;
    let inflowFirst = 0;
    let inflowSecond = 0;
    for (const t of tape) {
      if (t.buy) {
        buys++;
        buyers.add(t.user);
        netInflow += t.sol;
        if (t.slot < midSlot) inflowFirst += t.sol;
        else inflowSecond += t.sol;
      } else {
        netInflow -= t.sol;
        if (t.slot < midSlot) inflowFirst -= t.sol;
        else inflowSecond -= t.sol;
      }
      if (firstPrice === 0) firstPrice = t.price;
      lastPrice = t.price;
      if (t.price > high) high = t.price;
    }
    if (firstPrice <= 0 || lastPrice <= 0 || high <= 0) return bad;
    const riseBps = ((lastPrice - firstPrice) / firstPrice) * 10_000;
    const offHighBps = ((high - lastPrice) / high) * 10_000;
    return {
      ok: true,
      buys,
      buyers: buyers.size,
      netInflow,
      riseBps,
      offHighBps,
      accelerating: inflowSecond > inflowFirst,
    };
  }

  function entryPasses(state: BotState, mint: string, nowSlot: number): boolean {
    const curve = state.curves.get(mint);
    if (curve === undefined || curve.complete) return false;
    if (curve.created_slot === null) return false;
    if (nowSlot - curve.created_slot < params.minAgeSlots) return false;
    const reservesSol = Number(curve.real_quote_reserves) / SOL;
    if (reservesSol < params.minReservesSol || reservesSol > params.maxReservesSol) return false;
    const tape = pruneTape(mint, nowSlot);
    const s = tapeStats(tape, nowSlot);
    if (!s.ok) return false;
    if (s.buys < params.minBuys) return false;
    if (s.buyers < params.minBuyers) return false;
    if (s.netInflow < params.minNetInflowSol) return false;
    if (s.riseBps < params.minRiseBps || s.riseBps > params.maxRiseBps) return false;
    if (s.offHighBps > params.maxOffHighBps) return false;
    if (!s.accelerating) return false;
    return true;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const nowSlot = batch.slot;
      const orders: OrderInput[] = [];

      // Fold this batch's trades into the tapes.
      const traded = new Set<string>();
      for (const e of batch.events) {
        if (e.event !== 'TradeEvent') continue;
        const mint = e.mint;
        traded.add(mint);
        const tape = tapes.get(mint) ?? [];
        const vt = Number(BigInt(e.virtual_token_reserves));
        const vq = Number(BigInt(e.virtual_quote_reserves));
        tape.push({
          slot: e.slot,
          buy: e.is_buy,
          sol: Number(BigInt(e.sol_amount)) / SOL,
          user: e.user,
          price: vt > 0 && vq > 0 ? vq / vt : 0,
        });
        if (tape.length > 600) tape.splice(0, tape.length - 600);
        tapes.set(mint, tape);
      }

      // Drop ledger rows for positions that are gone (and no sell is in flight).
      const pendingSell = new Set<string>();
      const pendingBuy = new Set<string>();
      for (const p of state.pending.values()) {
        if (p.order.side === 'sell') pendingSell.add(p.order.mint);
        else pendingBuy.add(p.order.mint);
      }
      for (const mint of [...ledger.keys()]) {
        if (!state.positions.has(mint) && !pendingBuy.has(mint) && !pendingSell.has(mint)) {
          ledger.delete(mint);
        }
      }

      // Exits first: every held position is re-priced every batch.
      for (const [mint, pos] of state.positions) {
        const price = curvePrice(state, mint);
        if (price <= 0) continue;
        const costPrice = Number(pos.cost_lamports) / Number(pos.token_amount);
        const entry = ledger.get(mint);
        if (entry !== undefined && price > entry.peakPrice) entry.peakPrice = price;
        const peak = entry !== undefined ? entry.peakPrice : price;
        let exit = false;
        if (entry !== undefined && nowSlot - entry.entrySlot >= params.holdCapSlots) exit = true;
        if (price <= costPrice * (1 - params.stopLossBps / 10_000)) exit = true;
        if (params.takeProfitBps > 0 && price >= costPrice * (1 + params.takeProfitBps / 10_000)) exit = true;
        if (
          entry !== undefined &&
          peak >= costPrice * (1 + params.trailingArmBps / 10_000) &&
          price <= peak * (1 - params.trailingDropBps / 10_000)
        ) {
          exit = true;
        }
        if (exit && !pendingSell.has(mint)) {
          orders.push({
            side: 'sell',
            mint,
            token_amount: pos.token_amount,
            max_slippage_bps: params.slippageBps,
          });
        }
      }

      // Entries and pyramids, only on mints that traded this batch.
      const txFee = state.txFeeLamports();
      for (const mint of traded) {
        if (orders.length >= state.hello.caps.max_orders_per_batch) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const held = state.positions.get(mint);
        const entry = ledger.get(mint);
        if (held !== undefined && entry !== undefined) {
          // Pyramid: only into strength, only while the tape still passes.
          if (
            entry.buys < 4 &&
            entry.spentSol + params.pyramidSol <= params.maxPerPositionSol + 1e-9 &&
            !pendingBuy.has(mint) &&
            !pendingSell.has(mint) &&
            entryPasses(state, mint, nowSlot)
          ) {
            const price = curvePrice(state, mint);
            if (price > 0 && price >= entry.lastBuyPrice * (1 + params.pyramidRiseBps / 10_000)) {
              const cap = state.maxBuyLamports(mint);
              const want = BigInt(Math.round(params.pyramidSol * SOL));
              const size = want < cap ? want : cap;
              const headroom = BigInt(Math.round((params.maxPerPositionSol - entry.spentSol) * SOL));
              const sized = size < headroom ? size : headroom;
              if (sized >= BigInt(Math.round(MIN_ENTRY_SOL * SOL)) && state.freeCashLamports() > sized + txFee) {
                orders.push({ side: 'buy', mint, quote_lamports: sized, max_slippage_bps: params.slippageBps });
                entry.spentSol += Number(sized) / SOL;
                entry.buys += 1;
                entry.lastBuyPrice = price;
                if (price > entry.peakPrice) entry.peakPrice = price;
              }
            }
          }
          continue;
        }
        if (held !== undefined || pendingBuy.has(mint)) continue;
        if (state.committedPositionCount() >= params.maxPositions) continue;
        if (!entryPasses(state, mint, nowSlot)) continue;
        const cap = state.maxBuyLamports(mint);
        const want = BigInt(Math.round(params.firstBuySol * SOL));
        const size = want < cap ? want : cap;
        if (size < BigInt(Math.round(MIN_ENTRY_SOL * SOL))) continue;
        if (state.freeCashLamports() <= size + txFee) continue;
        const price = curvePrice(state, mint);
        if (price <= 0) continue;
        orders.push({ side: 'buy', mint, quote_lamports: size, max_slippage_bps: params.slippageBps });
        ledger.set(mint, {
          entrySlot: nowSlot,
          peakPrice: price,
          lastBuyPrice: price,
          spentSol: Number(size) / SOL,
          buys: 1,
        });
      }

      return orders;
    },
  };
}
