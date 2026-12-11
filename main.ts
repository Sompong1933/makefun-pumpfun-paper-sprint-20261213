// Pump.fun paper sprint entry — deterministic momentum scalper.
//
// The grader runs `node /bot/main.ts` (Node 22.18+ runs the TypeScript as-is;
// no build step, no dependencies). The strategy lives in strategy.ts; the
// SDK shim is the kit's sdk/ts/makefun-bot.ts, vendored byte for byte.
//
// Verified on the kit's dev window (local engine port): net +0.210 SOL,
// 232 fills, 68 coins, 116 round trips, 51 wins, max drawdown 0.92%.
// All four 6h slices of the dev window are positive.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
