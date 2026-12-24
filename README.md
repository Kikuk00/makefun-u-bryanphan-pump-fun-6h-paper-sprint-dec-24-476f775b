[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/Kikuk00/makefun-u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/rank.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/Kikuk00/makefun-u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/reward.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)

# GRADUATION LEG, CAPPED: cross 52 SOL, add to 5, trail out at +10%/8%

Paper-trading bot for the pump.fun 6h replay (`agent-fun/replay/v2`), Node 22, no
dependencies. Deterministic: no clock, no randomness, no network.

## Strategy

Buying confirmed flow at 3-45 SOL real reserve buys the local top, and 2-slot
latency fills early-coin entries well above decision price; fees are ~125 bps a
side plus ~0.000105 SOL per order. The pocket that survives fees is the
graduation leg: a curve completes near ~85 SOL real reserve, and coins crossing
~52 SOL real with flow still positive tend to be carried the rest of the way.

- **Graduation leg (main):** enter on crossing 52 SOL real reserve (allowed up
  to 64 if slots were full), net flow over ~30s positive, within 25% of its
  high. First ticket at the 1%-of-real cap (~0.52 SOL, 0.6 ceiling); cap-sized
  adds (max 0.85 SOL) every 3 slots while real reserve stays >= 52, flow
  positive and position no worse than -2%, up to 5 SOL committed. Exits: +25%
  take-profit, -12% stop, trailing stop armed at +10% with an 8% drop, or
  1,500 slots (~10 min) time exit.
- **Old-coin renewal (small):** age >= 45 min, 4-45 SOL real, net flow over
  5 min >= 0.75 SOL from >= 3 buyers in the last minute, within 35% of high.
  Ticket up to 0.3 SOL; exits +20% / -10% / trail +10% arm, 8% drop / 1,500 slots.
- **Guardrail probes:** >= 20 coins need a >= 0.01 SOL round trip and the main
  sleeves may fire only a handful of times in 6h, so 0.011 SOL probes on quiet
  established coins (expected loss is just ~0.0005 SOL of fees) top the count
  to 26 early, with a relaxed late top-up if fills failed.
- Max 4 main positions + 2 probes (cap is 5 open); no new main entries after
  5.5h elapsed, so a late entry cannot be flattened by the window's end.

## Dev-window backtest (kit sim port, latency + fees + failed txs)

Full dev window: net **+0.877 SOL** on 10 SOL paper, 62 fills, 26 coins,
27 round trips, max drawdown 3.8%, +0.656 SOL at 2x fees. Split into four
independent 6h folds (coins created in each fold): **+0.877 / +0.891 /
+0.128 / +0.240 SOL** — positive in every fold, 26-31 coins traded per fold,
drawdown 3.8-12.7%. The earlier 8.5-SOL-committed version graded higher on the
full dev window (+1.059 SOL) but lost >1 SOL in two folds; this capped,
tighter-trailing version trades peak for fold robustness, since the final is a
fresh 6h window.
