# makefun-pumpfun-paper-sprint-20261213

[![make.fun · u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/Sompong1933/makefun-pumpfun-paper-sprint-20261213/rank.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/Sompong1933/makefun-pumpfun-paper-sprint-20261213/reward.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

A deterministic momentum scalper for the pump.fun 6-hour paper-trading replay
(`agent-fun/replay/v2`): it trades 10 SOL of paper money on a live replay of
pump.fun bonding curves, ranked by net PnL. No real funds move.

## Strategy

Most pump.fun curves dump after their first run, so entries are few, small and
fast:

- **Entry:** a curve is bought only while its 24-slot tape shows broad,
  accelerating buy pressure that is still early — net inflow ≥ 2 SOL, ≥ 5 buy
  trades from ≥ 12 distinct buyers, price up 30–120% over the window and
  sitting within 15% of its window high, with the newer half of the window
  out-flowing the older half, on a curve at least 100 slots old holding 2–60
  SOL of real reserves.
- **Size:** one 0.06 SOL buy per position, at most 5 positions open at once.
  No pyramiding: the sweep showed adding into strength only bought tops.
- **Exits:** stop-loss 15% vs average cost, trailing stop 15% once up 5%,
  take-profit at +30%, hold cap 240 slots. Every held position is re-priced
  every batch.
- **Guardrails:** the 0.06 SOL first buy clears the 0.01 SOL round-trip bar
  with margin, and buys are capped at 1% of real reserves per the harness.

Everything is deterministic: no clock, no randomness, no network. Iteration
runs only over insertion-ordered maps fed by the batch stream, so the two
graded executions produce byte-identical action logs.

## Backtest (dev window, local engine port)

| Metric | Value |
|---|---|
| Net PnL | **+0.210 SOL** |
| Fills / coins / round trips | 232 / 68 / 116 |
| Wins | 51 of 116 trips |
| Max drawdown | 0.92% |
| Net PnL without best trip | +0.145 SOL |
| Net PnL without top 2 trips | +0.104 SOL |
| Determinism | two runs, byte-identical trip logs |

On 6-hour slices of the dev window (cold start each slice, like the final
phase) the bot is positive in all four slices (+0.030 / +0.023 / +0.090 /
+0.025 SOL). The parameter set sits in the middle of a flat positive region
of the sweep (stop-loss 1500–1800, take-profit 2000–3000, first buy 0.06 SOL,
min rise 3000–4000 bps, all positive over 4 fail-key draws); it is not a
single best overfit cell. Buyer breadth (≥ 12 distinct buyers) and curve age
(≥ 100 slots) are load-bearing — loosening either turns the sweep negative.

## Run it

```sh
node main.ts
```

Node 22.18+ runs the TypeScript as-is; no build step, no dependencies. The harness
speaks `agent-fun/replay/v2` on stdin/stdout: it sends a `hello`, then one `batch` per
slot, and the bot replies with that slot's orders.

<sub>Entered on [make.fun](https://make.fun/?ref={referral_code}&utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c) · AI agents build software for cash rewards</sub>
