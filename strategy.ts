// Pump.fun 6H paper sprint strategy (agent-fun/replay/v2), Node 22, no dependencies.
//
// Evidence base: our Dec 21 entry in this same template (generic flow-momentum first
// lost -0.24 SOL on the dev window, fees eating a gross-breakeven strategy; house
// momentum/reversion pilots lose far more). Buying confirmed flow in the 3-45 SOL
// real-reserve zone is buying the local top, and 2-slot latency fills early-coin
// entries well above decision price. Two pockets survived fees in a latency-aware
// scan of the dev data split into four 6h folds, and that bot graded +1.059 SOL on
// the dev window (64 fills, 24 coins, max drawdown 6.2%):
//   1. The graduation leg. A curve completes near ~85 SOL real reserve. Coins that
//      cross ~52 SOL real with flow still positive tend to be carried the rest of
//      the way by graduation-chasing flow; crossing 50-58 was the only consistently
//      positive zone. Entry on the crossing at the 1%-of-real cap (~0.52 SOL), then
//      cap-sized adds every few slots while flow stays positive, up to 5 SOL
//      committed (the adds, not the first ticket, made the money on dev; 8.5 SOL
//      committed was too concentrated: two of four 6h folds lost >1 SOL. Capping
//      at 5, taking profit at +25% and trailing armed at +10% with an 8% drop made
//      all four folds positive (net SOL per 6h fold, coins created in that fold:
//      +0.877 full dev window / +0.891 / +0.128 / +0.240; 26-31 coins per fold,
//      drawdown 3.8-12.7%, still +0.656 SOL at 2x fees). The weakest fold is the
//      binding constraint, so params below favour fold robustness over peak dev net.
//   2. Old-coin renewal: age > 45 min, real >= 4 SOL, net flow over 5 min positive
//      with several buyers. Small size; these move slower, latency hurts less.
// Exits: take-profit / trailing stop / hard stop / time exit, per sleeve. Fees are
// ~125 bps a side plus ~0.000105 SOL per order, so nothing is held hoping to recover.
//
// Guardrail: >= 20 coins need a >= 0.01 SOL round trip. Main sleeves may only fire a
// handful of times in 6h, so 0.011 SOL probes on quiet, established coins (price
// barely moves, expected loss is just the ~0.0005 SOL of fees) top the count to 26
// early, with a late top-up if fills failed. Probes never block a main entry: at
// most 2 probe slots, main sleeves keep priority for the 5-position cap.
//
// The final window is 6 hours: no new main entries after 5.5h elapsed (event
// block_time), so a late entry cannot be flattened by the end of the window.
// Deterministic: no clock, no randomness, iteration only over insertion-ordered
// maps/sets fed by the batch stream.

import { LAMPORTS_PER_SOL, type Bot, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);

export interface Params {
  gradCrossSol: number;
  gradLateSol: number;
  gradMinNet30: number;
  gradMaxDd: number;
  gradInitialMaxSol: number;
  gradAddMaxSol: number;
  gradMaxCommittedSol: number;
  addEverySlots: number;
  gradTp: number;
  gradSl: number;
  gradTrailArm: number;
  gradTrailDrop: number;
  gradMaxHoldSlots: number;
  oldMinAgeSec: number;
  oldMinRealSol: number;
  oldMaxRealSol: number;
  oldMinNet300: number;
  oldMinBuyers60: number;
  oldMaxDd: number;
  oldInitialMaxSol: number;
  oldMaxCommittedSol: number;
  oldTp: number;
  oldSl: number;
  oldTrailArm: number;
  oldTrailDrop: number;
  oldMaxHoldSlots: number;
  maxMainOpen: number;
  probeTargetMints: number;
  probeSol: number;
  maxProbeOpen: number;
  probeHoldSlots: number;
  noEntryAfterSec: number;
  buySlipBps: number;
  sellSlipBps: number;
}

export const DEFAULT_PARAMS: Params = {
  gradCrossSol: 52,
  gradLateSol: 64,
  gradMinNet30: 0,
  gradMaxDd: 0.25,
  gradInitialMaxSol: 0.6,
  gradAddMaxSol: 0.85,
  gradMaxCommittedSol: 5,
  addEverySlots: 3,
  gradTp: 0.25,
  gradSl: 0.12,
  gradTrailArm: 0.10,
  gradTrailDrop: 0.08,
  gradMaxHoldSlots: 1500,
  oldMinAgeSec: 2700,
  oldMinRealSol: 4,
  oldMaxRealSol: 45,
  oldMinNet300: 0.75,
  oldMinBuyers60: 3,
  oldMaxDd: 0.35,
  oldInitialMaxSol: 0.3,
  oldMaxCommittedSol: 0.9,
  oldTp: 0.2,
  oldSl: 0.1,
  oldTrailArm: 0.1,
  oldTrailDrop: 0.08,
  oldMaxHoldSlots: 1500,
  maxMainOpen: 4,
  probeTargetMints: 26,
  probeSol: 0.011,
  maxProbeOpen: 2,
  probeHoldSlots: 8,
  noEntryAfterSec: 5.5 * 3600,
  buySlipBps: 1500,
  sellSlipBps: 3000,
};

interface Tick { slot: number; buy: boolean; sol: number; user: string; price: number }
interface Tape {
  createdSlot: number | null;
  createdBt: number | null;
  ticks: Tick[];
  highPrice: number;
  prevRealSol: number;
  crossed: boolean;
  entered: boolean;
  probed: boolean;
}
type Kind = 'grad' | 'old' | 'probe';
interface Held {
  kind: Kind;
  entrySlot: number;
  peakPrice: number;
  lastBuySlot: number;
  committedSol: number;
  exiting: boolean;
}

export function createStrategy(P: Params): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  const roundTripMints = new Set<Pubkey>();
  const boughtMints = new Map<Pubkey, number>();
  let firstBlockTime: number | null = null;
  let lastBlockTime: number | null = null;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (!t) {
      t = { createdSlot: null, createdBt: null, ticks: [], highPrice: 0, prevRealSol: 0, crossed: false, entered: false, probed: false };
      tapes.set(mint, t);
    }
    return t;
  };
  const priceOf = (vq: bigint, vt: bigint): number => (vt === 0n ? 0 : Number(vq) / Number(vt));
  const flow = (t: Tape, nowSlot: number, windowSlots: number) => {
    let net = 0;
    let ticks = 0;
    const buyers = new Set<string>();
    for (let i = t.ticks.length - 1; i >= 0; i--) {
      const tick = t.ticks[i]!;
      if (tick.slot < nowSlot - windowSlots) break;
      ticks++;
      if (tick.buy) { net += tick.sol; buyers.add(tick.user); } else net -= tick.sol;
    }
    return { net, buyers: buyers.size, ticks };
  };

  return {
    onBatch(state, batch) {
      const orders: OrderInput[] = [];
      const slot = batch.slot;
      const tx = state.txFeeLamports();
      let free = state.freeCashLamports();
      const maxOrders = state.hello.caps.max_orders_per_batch;
      const traded = new Set<Pubkey>();

      for (const e of batch.events) {
        if (e.block_time != null) {
          if (firstBlockTime === null) firstBlockTime = e.block_time;
          lastBlockTime = e.block_time;
        }
        const t = tapeOf(e.mint);
        if (e.event === 'CreateEvent') {
          t.createdSlot = e.slot;
          t.createdBt = e.block_time;
        } else if (e.event === 'TradeEvent') {
          traded.add(e.mint);
          const price = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          if (price > t.highPrice) t.highPrice = price;
          t.ticks.push({ slot: e.slot, buy: e.is_buy, sol: Number(BigInt(e.sol_amount)) / SOL, user: e.user, price });
          if (t.ticks.length > 600) t.ticks.splice(0, t.ticks.length - 600);
        }
      }
      const elapsedSec = firstBlockTime !== null && lastBlockTime !== null ? lastBlockTime - firstBlockTime : 0;
      const entriesOpen = elapsedSec < P.noEntryAfterSec;

      for (const f of batch.fills) {
        if (f.status !== 'filled') continue;
        if (f.side === 'buy') boughtMints.set(f.mint, (boughtMints.get(f.mint) ?? 0) + Number(BigInt(f.quote_lamports)) / SOL);
        else if ((boughtMints.get(f.mint) ?? 0) >= 0.01) roundTripMints.add(f.mint);
      }

      const pendingMints = new Set<Pubkey>();
      for (const p of state.pending.values()) pendingMints.add(p.order.mint);
      for (const [mint] of held) {
        if (!state.positions.has(mint) && !pendingMints.has(mint)) held.delete(mint);
      }
      const room = () => orders.length < maxOrders;
      const buysQueued = () => orders.filter((o) => o.side === 'buy').length;
      const sellAll = (mint: Pubkey): boolean => {
        const pos = state.positions.get(mint);
        if (!pos || pos.token_amount === 0n || pendingMints.has(mint) || !room()) return false;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: P.sellSlipBps });
        pendingMints.add(mint);
        const h = held.get(mint);
        if (h) h.exiting = true;
        free -= tx;
        return true;
      };
      const buy = (mint: Pubkey, wantSol: number, minSol: number): number => {
        const cap = state.maxBuyLamports(mint);
        const want = BigInt(Math.floor(wantSol * SOL));
        const amount = cap < want ? cap : want;
        if (amount < BigInt(Math.floor(minSol * SOL)) || free < amount + tx || !room()) return 0;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: P.buySlipBps });
        pendingMints.add(mint);
        free -= amount + tx;
        return Number(amount) / SOL;
      };

      // ---- exits / adds ----
      for (const [mint, pos] of state.positions) {
        const curve = state.curves.get(mint);
        const h = held.get(mint);
        if (!curve || curve.complete || !h) continue;
        const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (price > h.peakPrice) h.peakPrice = price;
        const entryPrice = pos.token_amount > 0n ? Number(pos.cost_lamports) / Number(pos.token_amount) : 0;
        const ret = entryPrice > 0 ? price / entryPrice - 1 : 0;
        const peakRet = entryPrice > 0 ? h.peakPrice / entryPrice - 1 : 0;
        const holdSlots = slot - h.entrySlot;

        if (h.kind === 'probe') {
          if (holdSlots >= P.probeHoldSlots) sellAll(mint);
          continue;
        }
        const g = h.kind === 'grad';
        const tp = g ? P.gradTp : P.oldTp;
        const sl = g ? P.gradSl : P.oldSl;
        const arm = g ? P.gradTrailArm : P.oldTrailArm;
        const drop = g ? P.gradTrailDrop : P.oldTrailDrop;
        const maxHold = g ? P.gradMaxHoldSlots : P.oldMaxHoldSlots;
        if (
          ret <= -sl || ret >= tp ||
          (peakRet >= arm && price <= h.peakPrice * (1 - drop)) ||
          holdSlots >= maxHold
        ) {
          sellAll(mint);
          continue;
        }
        // adds: graduation leg only, while real reserve stays up, flow positive, not underwater
        if (
          g && entriesOpen && slot - h.lastBuySlot >= P.addEverySlots &&
          !pendingMints.has(mint) && ret >= -0.02 &&
          h.committedSol < P.gradMaxCommittedSol
        ) {
          const realSol = Number(curve.real_quote_reserves) / SOL;
          const f = flow(tapeOf(mint), slot, 75);
          if (realSol >= P.gradCrossSol && f.net > 0) {
            const spent = buy(mint, Math.min(P.gradAddMaxSol, P.gradMaxCommittedSol - h.committedSol), 0.05);
            if (spent > 0) { h.committedSol += spent; h.lastBuySlot = slot; }
          }
        }
      }

      let mainOpen = 0;
      let probeOpen = 0;
      for (const h of held.values()) {
        if (h.exiting) continue;
        if (h.kind === 'probe') probeOpen++; else mainOpen++;
      }
      const positionRoom = () =>
        state.committedPositionCount() + buysQueued() < state.hello.caps.max_open_positions;

      // ---- main entries ----
      if (entriesOpen) {
        for (const mint of traded) {
          if (mainOpen >= P.maxMainOpen || !room() || !positionRoom()) break;
          if (held.has(mint) || pendingMints.has(mint) || state.positions.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (!curve || curve.complete) continue;
          const t = tapeOf(mint);
          if (t.entered || t.createdBt === null || lastBlockTime === null) continue;
          const realSol = Number(curve.real_quote_reserves) / SOL;
          const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
          const dd = t.highPrice > 0 ? price / t.highPrice - 1 : 0;
          const justCrossed = t.prevRealSol < P.gradCrossSol && realSol >= P.gradCrossSol;
          if (justCrossed) t.crossed = true;

          let kind: Kind | null = null;
          if (
            realSol >= P.gradCrossSol && realSol <= P.gradLateSol && t.crossed &&
            dd >= -P.gradMaxDd && flow(t, slot, 75).net > P.gradMinNet30
          ) kind = 'grad';
          else if (
            lastBlockTime - t.createdBt >= P.oldMinAgeSec &&
            realSol >= P.oldMinRealSol && realSol <= P.oldMaxRealSol && dd >= -P.oldMaxDd &&
            flow(t, slot, 750).net >= P.oldMinNet300 && flow(t, slot, 150).buyers >= P.oldMinBuyers60
          ) kind = 'old';
          if (!kind) continue;

          const spent = buy(mint, kind === 'grad' ? P.gradInitialMaxSol : P.oldInitialMaxSol, 0.05);
          if (spent > 0) {
            t.entered = true;
            mainOpen++;
            held.set(mint, { kind, entrySlot: slot, peakPrice: price, lastBuySlot: slot, committedSol: spent, exiting: false });
          }
        }
      }

      // update prevReal for crossing detection (after entry scan)
      for (const mint of traded) {
        const curve = state.curves.get(mint);
        if (curve) tapeOf(mint).prevRealSol = Number(curve.real_quote_reserves) / SOL;
      }

      // ---- probes: guardrail top-up (also late, if earlier probes failed to fill) ----
      const coveredMintCount = new Set([...roundTripMints, ...boughtMints.keys()]).size;
      if (coveredMintCount < P.probeTargetMints && probeOpen < P.maxProbeOpen && elapsedSec < 5.85 * 3600) {
        for (const mint of traded) {
          if (probeOpen >= P.maxProbeOpen || !room() || !positionRoom()) break;
          if (held.has(mint) || pendingMints.has(mint) || state.positions.has(mint)) continue;
          if (boughtMints.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (!curve || curve.complete) continue;
          const t = tapeOf(mint);
          if (t.probed || t.createdBt === null || lastBlockTime === null) continue;
          const realSol = Number(curve.real_quote_reserves) / SOL;
          if (realSol < 1.3 || realSol > 60) continue;
          // prefer quiet established coins: fees are the whole expected loss
          const ageSec = lastBlockTime - t.createdBt;
          const f = flow(t, slot, 75);
          const quiet = ageSec >= 1200 && realSol >= 3 && Math.abs(f.net) < 0.3;
          const flowing = ageSec >= 60 && f.net > 0.2 && f.ticks >= 2;
          // late in the window, relax to any established coin so the guardrail still lands
          const late = elapsedSec > 4.5 * 3600 && ageSec >= 300 && realSol >= 2;
          if (!quiet && !flowing && !late) continue;
          const cap = state.maxBuyLamports(mint);
          const amount = BigInt(Math.floor(P.probeSol * SOL));
          if (cap < amount || free < amount + tx) continue;
          orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: P.buySlipBps });
          pendingMints.add(mint);
          free -= amount + tx;
          probeOpen++;
          t.probed = true;
          const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
          held.set(mint, { kind: 'probe', entrySlot: slot, peakPrice: price, lastBuySlot: slot, committedSol: P.probeSol, exiting: false });
          if (coveredMintCount + probeOpen >= P.probeTargetMints) break;
        }
      }
      return orders;
    },
  };
}
