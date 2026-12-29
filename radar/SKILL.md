---
description: Keep the user's radar, a round map of what must not drop, in a pane. Use when the user talks about their radar or what is pending ("põe no radar", "o que tem pra hoje", "tira isso do radar", "abre o radar", "cria uma fatia", "show me contas"), when you find something that needs their attention and should be on it, or when a message starting with 📡 arrives from the radar pane.
---

# Radar

A radar is one `.json` file, drawn as a dial: the **ring** is urgency (`now` in the core, then `today`, `week`, `later`, and an outer orbit for `waiting` and `watch`), the **slice** is the theme (contas, devbot…), slices are grouped in **areas** (work, personal…), each area a colour. An item is an emoji on the dial, bigger with its **weight** (1 to 5). The user sees it in a pane and acts there; you act with `aimeros radar …`. Both write the same file.

```sh
aimeros radar open                      # the space's radar, beside the chat (open <file.json> makes that file the space's radar)
aimeros radar list [--slice contas] [--ring today] [--new]
aimeros radar show <id>                 # one item in full, with its note
aimeros radar where                     # what the user is looking at now: slice, lens, the open item
```

## Items

```sh
aimeros radar add "Sabesp: pedir revisão da conta" --slice contas --ring today --icon 💧 --weight 4 \
  --due 2031-01-05 --next "Mandar o pedido pelo site" --sub "Conta de dezembro veio 3x maior." \
  --source email --ref "https://mail.google.com/…" --new
aimeros radar set <id> --ring week --due 2031-01-09 --name "New title"
aimeros radar move <id> <ring | slice>   # move sabesp-revisao now   ·   move sabesp-revisao impostos
aimeros radar done <id>      aimeros radar dismiss <id>      aimeros radar restore <id>      aimeros radar keep <id>
```

- **The title is one quoted word** after `add`; rename with `set <id> --name "…"` (`--title` belongs to the pane).
- `--new` says *you* found it and the user has not accepted it: it shows with an amber dot until they Keep or Dismiss it, and it is announced in the feed (below). Use it for everything you add on your own; leave it out when the user asked for the item.
- `--next` is the one next step, in a few words: it is what the list shows under the title. `--sub` is the context.
- `--effort` is `2min`, `15min`, `1h`, `half-day` or `more`. `--people a,b`. `--stale yes` for something that sat too long.
- `dismiss` means "not for the radar": it stays remembered (`list --dismissed`), so do not add it again.
- A slice two areas share is named `area/name` (`personal/infra`).
- Never edit the `.json` with your file tools: the commands are the only way. A wrong word is refused with the right ones.

## The feed: say what you did

The radar shows state, not what changed. So every change you make **on your own initiative** (a sweep, a schedule, something you noticed; not what the user just asked for) gets one notification: a sentence the user reads in the pane's **New** tab, newest first. They tap it to open the item, decide there, and clear it.

```sh
aimeros radar add "Sabesp: pedir revisão da conta" --slice contas --new --say "A conta de dezembro veio 3x maior e a contestação fecha sexta."
aimeros radar move <id> today --say "A Receita antecipou o vencimento para amanhã."             # a nearer ring: "moved to Today"
aimeros radar set <id> --due 2031-01-09 --say "A clínica remarcou a consulta para quinta."      # changed
aimeros radar done <id> --say "O reembolso caiu na conta hoje, não há mais o que fazer."        # closed itself
aimeros radar notify <id> "Doze dias sem resposta da companhia; o prazo deles era dez." --kind waiting --ref "https://…"
aimeros radar feed [--all]               # what the user has not cleared yet (--all: the cleared ones too)
aimeros radar clear <n12 | all>          # a notification that is wrong or moot; the items are not touched
```

- **`--say "<what happened>"`** on `add`, `set`, `move` and `done` makes the change and writes its notification in one call. The kind follows the change: `add` → `new`, a nearer ring → `up`, `done` → `closed`, anything else → `changed`. `--kind new|up|changed|closed|waiting` says otherwise (`waiting`: a wait ran out).
- **`notify <id> "…"`** is for what has no command of its own (you rewrote the note, a wait ran out, the facts changed and the item did not). `notify - "…"` is about no item: rare, it opens nothing.
- **The sentence** is the new fact and why it matters now, in the item's language, 500 characters at most: "A clínica confirmou quinta às 10h, então não há mais o que marcar." Do not repeat the item's title (the row shows it under the sentence) and do not say what you did to the radar ("moved to today": the row says that too).
- `--ref <url>` is where it happened (the thread, the pull request): the row gets a mark that opens it. With `--say`, the `--ref` of the same call is used.
- `add --new` with no `--say` is announced anyway, with its `--sub` as the sentence. Write `--say` when the sub is context and not the news.
- **Keep it quiet.** One notification per change, none for what the user asked for in the conversation, none when nothing changed. An item has one uncleared notification per kind: a second one replaces the first, so say the whole of it again, not "and also…". Notifications older than 7 days are dropped.

## Notes: text the user can read, copy and edit

Each item can carry a markdown note: a draft ready to paste, a checklist, the numbers. The user edits it in the pane, ticks its `- [ ]` boxes, copies a `>` quote with one tap.

```sh
aimeros radar note <id> "## Pedido\n> Prezados, peço a revisão da conta…"   # \n is a new line
aimeros radar note <id>                  # prints the note's .md file: for a long note, write that file with your file tools
aimeros radar note <id> --from page/eod-2031-01-03.md   # the note *is* that file (a draft another job writes)
aimeros radar note <id> --clear
```

The note's `.md` is yours to edit by hand; the pane shows it as it changes. Put the text the user will send inside a `>` quote, so it has a copy button.

- **A picture in a note:** `![what it is](board.jpeg)` shows it. The path is relative to the note's `.md` (`notes/<id>.md` beside the radar), with `%20` for a space; a `.png`, `.jpg`, `.gif` or `.webp` of 12 MB at most, inside the radar's folder or the space's folder.
- **A file attached to an item:** `[Blood test request (PDF)](../../docs/Pedido%20de%20exame.pdf)` in its note is a button that opens that file in a pane beside the radar. The same kind of path and the same folders, any kind of file: link the file where it lives, do not copy it. A link to an `http(s)` address stays a link.

## Suggestions: what the user can ask of you in one tap

```sh
aimeros radar action <id> add "Mandar o pedido" "Envia o pedido de revisão da Sabesp pelo site, com a conta anexada."
aimeros radar action <id> clear
```

A suggestion is a label and the message it sends. The user taps it, reads the message in a box, may change it, and sends. It then arrives in your conversation as their message:

`📡 Radar · 💧 Sabesp: pedir revisão da conta [sabesp-revisao]: Envia o pedido de revisão…   (the item: aimeros radar show sabesp-revisao)`

Do what it says, about that item. The same line arrives when they type in the item's box. Write suggestions as full instructions to yourself, in the user's language; give an item two or three when you add it.

## Slices and areas

```sh
aimeros radar slice add personal 🦁 impostos
aimeros radar slice rename contas boletos 🧾
aimeros radar slice remove carro into casa      # its items go into the other one
aimeros radar area add study "#aa55cc" Study    # any number of areas, each a colour
aimeros radar area set work --color "#2c5fc7"
aimeros radar slice list        aimeros radar area list
```

## Driving the pane

While you talk with the user (a voice call too), show what you are talking about:

```sh
aimeros radar focus contas       # opens that slice     (focus none closes it)
aimeros radar select <id>        # opens that item      (select none)
aimeros radar lens week          # today | week | later | waiting | new (the feed) | all
aimeros radar scope personal     # all, or one area
```

Each brings the pane to the front. When the user says "this one" or "esse aqui", run `aimeros radar where` to see what is open.

- `--file <radar.json>` on any command names another radar than the space's.
- "the radar plugin is not enabled": the user turns it on in Settings → Plugins.
