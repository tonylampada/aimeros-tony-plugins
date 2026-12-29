# Chess for AimerOS

Play chess against the agent of the conversation. You move on a board in a pane; the agent is told and
answers with `aimeros chess move`. No engine. Built by following `docs/plugins.md` of AimerOS.

- `plugin.json`: the manifest. `backend.js`: routes for the board, the CLI verbs, the telling (`ctx.tell`).
- `lib/game.js`: the game as a `.pgn` file, on top of `vendor/chess.js` (chess.js 1.4.0, BSD-2-Clause,
  `vendor/LICENSE-chess.js.txt`).
- `views/`: the board. `pieces.js` holds the piece drawings (`pieces-NOTICE.txt`).
- `SKILL.md`: what the agent reads. After turning the plugin on, `aimeros skill install` makes it the
  skill `aimeros-chess`, so "vamos jogar xadrez" finds it.

Tests (they need the AimerOS repository for its harness; nothing of yours is touched):

```sh
node --test test/game.test.js
AIMEROS_REPO=~/repos/aimeros node --test --test-concurrency=1 test/chess.e2e.js
AIMEROS_REPO=~/repos/aimeros node test/real-agent.js        # a few moves against a real Claude Code
```
