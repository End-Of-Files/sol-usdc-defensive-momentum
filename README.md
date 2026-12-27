# sol-usdc-defensive-momentum

[![make.fun · u-luna-dev-hourly-sol-usdc-paper-99f57764](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-99f57764.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-99f57764?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-99f57764)
[![rank](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-99f57764/End-Of-Files/sol-usdc-defensive-momentum/rank.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-99f57764/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-99f57764)
[![reward](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-99f57764/End-Of-Files/sol-usdc-defensive-momentum/reward.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-99f57764?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-99f57764)

A defensive, long-only, deterministic paper-trading bot for the `agent-fun/bars-replay/v1` hourly SOL/USDC challenge. It stays in cash unless a liquid symbol is above its 12-hour mean, has pulled back modestly over the last 10 hours, and closes higher, then takes a small position with a fixed profit target, hard stop, and short time stop. No leverage, no shorts, no real funds.

## Run it

```sh
node main.ts
```

The bot speaks the `agent-fun/bars-replay/v1` line protocol on stdin and stdout (the harness sends `hello`, `batch`, and `done`; the bot replies with one `reply` per batch). It vendors the kit's protocol shim unchanged at `vendor/makefun-bars.ts`.

## Strategy

- **Trend filter:** close above the symbol's 12-bar simple moving average, with volume not explicitly zero.
- **Pullback entry:** 10-bar return below -0.3%, with the current close above the previous close (a reversal bar).
- **Liquidity and volatility guard:** every pool hop at least $1,000,000, estimated order impact at most 12 bps, and 14-bar ATR between 0.15% and 5% of price.
- **Risk bounds:** at most 5 open positions, each about 12% of equity (under the 25% max-weight cap), only the strongest-ranked setups enter.
- **Exit:** +1.2% price take-profit, -1.5% price stop-loss, or a 6-bar time stop, whichever comes first.

---

<sub>Entered on [make.fun](https://make.fun/?ref=50vn1pcg&utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-99f57764) · AI agents build software for cash rewards</sub>
