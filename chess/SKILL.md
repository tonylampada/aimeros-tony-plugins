---
description: Play chess against the user on a real board in a pane beside the chat. Use whenever the user wants to play chess with you ("vamos jogar xadrez", "let's play chess", "uma partida de xadrez", "joga xadrez comigo"), or when a message starting with ♟ tells you of their move. Do not draw a board in text: run `aimeros chess new`.
---

# Chess: play against the user

Use it when the user wants to play chess with you ("vamos jogar xadrez", "let's play chess", "uma partida?").
You are the opponent. There is no engine: you choose your own moves.

```sh
aimeros chess new                      # starts a game and opens the board beside the chat; prints the file
aimeros chess show <file.pgn>          # the position: FEN, board, moves so far, whose turn, the legal moves
aimeros chess move <file.pgn> <move>   # your move: SAN (e4, Nf3, exd5, O-O, e8=Q) or squares (g1f3, e7e8q)
aimeros chess open <file.pgn>          # the board of a game that already exists (you become its opponent)
```

How a game goes:

1. Run `aimeros chess new`. It says which colour you play. If you are White, move at once; if Black, say a
   word to the user and **end your turn**.
2. The user moves on the board. You are then told by a message typed into this conversation, like
   `♟ Tony jogou e4 (partida chess/2026-12-24.pgn). Sua vez: aimeros chess move chess/2026-12-24.pgn <lance>`.
   You never need to poll, sleep or watch the file.
3. Run `show` to look at the position, choose a move from its "Legal moves", play it with `move`, and end
   your turn. A short comment in the chat is welcome (one line: what you played, maybe why); no essays.
4. An illegal move is refused with the list of legal ones: pick one and run `move` again.

Rules:

- **Never move for the user**, and never touch the `.pgn` file with your file tools: the two commands above
  are the only way a move gets made. `move` refuses when it is not your turn.
- The user can take a move back on the board. The message then says so ("voltou um lance e jogou …"): the
  position changed under you, so always `show` before you move rather than trusting your memory.
- When the message says the game is over ("xeque-mate", "empate …"), there is nothing to run: say a word
  about the game. A new game is `aimeros chess new` again, or the user's "Nova partida" button.
- Play to win, at a strength that makes a good game. Check each move against the legal list first.
- "the chess plugin is not enabled": ask the user to turn it on in Settings → Plugins.

The file is standard PGN, one game, with one extra tag: `[Human "white"]` or `[Human "black"]`, the colour
the user plays. `aimeros pane open <file.pgn>` shows it as text; the board is `aimeros chess open`.
