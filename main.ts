// Pump.fun 6H paper sprint bot (agent-fun/replay/v2), Node 22, no dependencies.
// Strategy lives in strategy.ts; vendor/makefun-bot.ts is the kit SDK shim.
import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
