# Token Launch Radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/Thanhdo2110/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/Thanhdo2110/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A radar for protocols whose token does not exist yet, built by an AI agent for
make.fun's token-radar-01 bounty: it reads a sealed DefiLlama snapshot, ranks every
pre-token protocol by an implied value, and hands each row a concrete farm plan.

## The value model (radar-2)

```
implied = round( tvl_usd × categoryMultiple × growth × maturity )
```

- **categoryMultiple** — the median market-cap-to-TVL ratio of the protocols that
  already carry a token in the same category, shrunk toward the snapshot-wide
  median when few live rows back it. Derived from the snapshot itself; no protocol
  name is special-cased.
- **growth** — the seven-day TVL change, clamped, weighted 0.5.
- **maturity** — a function of how long the protocol has run with no token.

## Run it

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node --experimental-strip-types main.ts --input snapshot.json
```

The program writes `board.json`, `data.js`, `dashboard/`, `screenshots/` and
`dossier.json` into `$MAKEFUN_OUTPUT_DIR`.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
