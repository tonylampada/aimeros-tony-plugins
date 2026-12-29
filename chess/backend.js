// Chess for AimerOS: the person moves on the board in a pane, the agent of the conversation answers with
// `aimeros chess move`. The game is a .pgn file; this backend is the only writer of it, so both sides go
// through the same rules (lib/game.js, chess.js). After the person's move the agent is told by ctx.tell.
const fs = require('fs');
const path = require('path');
const G = require('./lib/game');

const AGENT = { 'claude-code': 'Claude', codex: 'Codex', antigravity: 'Antigravity' };
const WHY = { checkmate: 'xeque-mate', stalemate: 'empate por afogamento', insufficient: 'empate por material insuficiente', repetition: 'empate por tripla repetição', fifty: 'empate pela regra dos 50 lances' };

module.exports.routes = (router, ctx) => {
  const S = state(ctx);

  // The game as the board draws it. Nothing is changed here.
  router.get('/game', async ({ query }) => S.view(query.file, query.pane));

  // The person's move, from the board: { file, pane, from, to, promotion }.
  router.post('/move', async ({ body }) => {
    const chess = G.read(body.file), human = S.human(chess);
    if (!G.ending(chess) && chess.turn() !== human) throw ctx.fail(409, 'não é a sua vez');
    const m = G.move(chess, { from: body.from, to: body.to, promotion: body.promotion });
    G.write(body.file, chess);
    S.announce(body.file, body.pane, chess, m);
    return S.view(body.file, body.pane);
  });

  // Take back the person's last move and the agent's answer to it. Only on the person's turn.
  router.post('/undo', async ({ body }) => {
    const chess = G.read(body.file), human = S.human(chess);
    if (chess.turn() !== human && !G.ending(chess)) throw ctx.fail(409, 'só dá para voltar na sua vez');
    const n = chess.history().length;
    // On the person's turn the last move is the agent's; after the person's own mate or draw it is theirs.
    const back = n && chess.history({ verbose: true })[n - 1].color === human ? 1 : 2;
    if (n < back) throw ctx.fail(409, 'não há lance seu para voltar');
    for (let i = 0; i < back; i++) chess.undo();
    G.write(body.file, chess);
    S.undone(body.file);
    return S.view(body.file, body.pane);
  });

  // Tell the agent again (the first try failed, or it never answered).
  router.post('/tell', async ({ body }) => {
    const chess = G.read(body.file), hist = chess.history({ verbose: true }), last = hist[hist.length - 1];
    await S.announce(body.file, body.pane, chess, last && last.color === S.human(chess) ? last : null).catch(() => {});
    return S.view(body.file, body.pane);
  });
  // Resolves when the telling under way has landed or failed: the board waits here instead of polling.
  router.get('/told', async ({ query }) => { await S.settled(query.file); return S.view(query.file, query.pane); });

  // A new game beside this one, opened in the same space: { file, pane, space }.
  router.post('/new', async ({ body }) => {
    const old = G.check(body.file);
    const who = S.opponent(old, body.pane);
    const agent = who ? await ctx.agent(who).catch(() => null) : null;
    const file = S.fresh(path.dirname(old));
    S.create(file, agent);
    if (who && who.terminal) S.remember(file, S.known(old));
    const opened = await ctx.openPane({ space: String(body.space || '') }, 'board', { file });
    const chess = G.read(file);
    if (S.human(chess) === 'b') S.announce(file, opened.id, chess, null, { fresh: true });
    return { file, pane: opened.id };
  });
};

// What `aimeros chess <verb>` does. `who` is the caller: the agent that will be told of the person's moves.
module.exports.cli = async (verb, { args, cwd, who }, ctx) => {
  const S = state(ctx);
  const at = (f) => G.check(path.resolve(cwd || '/', /\.pgn$/i.test(f) ? f : `${f}.pgn`));
  const rel = (file) => S.shown(file, cwd);

  if (verb === 'new') {
    if (args.length > 1) throw ctx.fail(400, 'aimeros chess new [file.pgn]');
    let file;
    if (args[0]) file = at(args[0]);
    else {
      let folder = '';
      try { folder = ctx.spaceFor(who).folder || ''; } catch {}
      file = S.fresh(path.join(folder || cwd || process.cwd(), 'chess'));
    }
    const agent = await ctx.agent(who).catch(() => null);
    const chess = S.create(file, agent);
    S.remember(file, { terminal: who.terminal, cwd });
    const human = S.human(chess), name = ctx.settings().name || 'The user';
    const out = [`New game: ${rel(file)}`];
    if (human === 'w') out.push(`${name} plays White and moves first, on the board. You play Black.`, 'Stop here and wait: you will be told when they have moved.');
    else out.push(`${name} plays Black. You play White and move first, now:`, `  aimeros chess move ${rel(file)} <move>     e.g. e4, Nf3, d4`);
    if (!who.terminal) out.push('(run from a shell, not by an agent: no agent will be told of the moves)');
    return { open: { view: 'board', params: { file } }, out };
  }

  if (verb === 'open') {
    if (args.length !== 1) throw ctx.fail(400, 'aimeros chess open <file.pgn>');
    const file = at(args[0]);
    G.read(file);
    S.remember(file, { terminal: who.terminal, cwd });
    return { open: { view: 'board', params: { file } }, out: G.show(G.read(file), { human: S.human(G.read(file)), file: rel(file) }) };
  }

  if (verb === 'show') {
    if (args.length !== 1) throw ctx.fail(400, 'aimeros chess show <file.pgn>');
    const file = at(args[0]), chess = G.read(file);
    return { out: G.show(chess, { human: S.human(chess), file: rel(file) }) };
  }

  if (verb === 'move') {
    if (args.length !== 2) throw ctx.fail(400, 'aimeros chess move <file.pgn> <move>     e.g. aimeros chess move game.pgn Nf3');
    const file = at(args[0]), chess = G.read(file), human = S.human(chess);
    const name = ctx.settings().name || 'the user';
    const over = G.ending(chess);
    if (over) throw ctx.fail(409, `the game is over (${over.reason}): there is no move to make`);
    // The agent never moves for the person.
    if (chess.turn() === human) throw ctx.fail(409, `it is ${name}'s turn (${G.NAMES[human]}), not yours. Never move for them: wait, you will be told when they have moved.`);
    let m;
    try { m = G.move(chess, args[1]); }
    catch (e) { throw ctx.fail(e.status || 400, `${e.message}\nSee the position: aimeros chess show ${rel(file)}`); }
    G.write(file, chess);
    S.remember(file, { terminal: who.terminal, cwd });
    S.answered(file);
    const end = G.ending(chess);
    const out = [`${G.NAMES[m.color]} played ${m.san}.`];
    if (end) out.push(`Game over: ${end.winner ? `${G.NAMES[end.winner]} won by ${end.reason}` : `a draw (${end.reason})`}.`);
    else out.push(`Now it is ${name}'s turn${chess.isCheck() ? ' (in check)' : ''}. Stop here and wait: you will be told when they have moved.`);
    return { out };
  }
};

module.exports.status = (ctx) => {
  const s = ctx.settings();
  return { ok: true, text: `Pronto: ${s.name || 'você'} joga de ${s.side === 'black' ? 'pretas' : 'brancas'}` };
};

// ---------- what the backend keeps between calls ----------
// One per loaded backend. `games.json` in the plugin's data folder remembers which agent plays each file
// (the one that last ran a chess verb on it), so a restart of AimerOS does not lose the opponent.
let made = null;
module.exports.dispose = () => { made = null; };
function state(ctx) {
  if (made && made.ctx === ctx) return made.api;
  const book = path.join(ctx.dataDir, 'games.json');
  const load = () => { try { const v = JSON.parse(fs.readFileSync(book, 'utf8')); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
  const telling = new Map(); // file -> { state: 'sending' | 'sent' | 'failed', error, ply, promise }
  const wentBack = new Set(); // files where the person took a move back since the agent was last told

  const api = {
    human: (chess) => G.humanOf(chess, ctx.settings().side),
    known: (file) => load()[path.normalize(file)] || null,
    // The file as the agent can type it: relative to where it works when it sits under there.
    shown(file, cwd) {
      const r = cwd ? path.relative(cwd, file) : file;
      return cwd && r && !r.startsWith('..') && !path.isAbsolute(r) ? r : file;
    },
    remember(file, rec) {
      if (!rec || !rec.terminal) return;
      const all = load();
      all[path.normalize(file)] = { terminal: rec.terminal, cwd: rec.cwd || null, at: Date.now() };
      const keys = Object.keys(all).sort((a, b) => all[b].at - all[a].at);
      for (const k of keys.slice(200)) delete all[k];
      fs.writeFileSync(book, JSON.stringify(all, null, 2));
    },
    // Who is told of the person's moves: the agent that last played this file, else the one that opened the pane.
    opponent(file, pane) {
      const rec = api.known(file);
      if (rec) return { terminal: rec.terminal };
      return typeof pane === 'string' && pane ? { pane } : null;
    },
    // chess/2026-12-24.pgn, then -2, -3 …
    fresh(folder) {
      const d = new Date(), pad = (n) => String(n).padStart(2, '0');
      const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      let file = path.join(folder, `${day}.pgn`);
      for (let i = 2; fs.existsSync(file) && fs.readFileSync(file, 'utf8').trim(); i++) file = path.join(folder, `${day}-${i}.pgn`);
      return file;
    },
    create(file, agent) {
      const s = ctx.settings();
      return G.create(file, { human: s.side, humanName: s.name || 'Human', agentName: agent ? AGENT[agent.agent] || agent.name || agent.title : 'Agent' });
    },
    undone(file) { wentBack.add(path.normalize(file)); telling.delete(path.normalize(file)); },
    answered(file) { telling.delete(path.normalize(file)); wentBack.delete(path.normalize(file)); },
    settled: async (file) => { const t = telling.get(path.normalize(String(file || ''))); if (t) await t.promise.catch(() => {}); },

    // The line the agent reads. Portuguese, like the person; the command is spelled out so no skill is needed.
    line(file, chess, m, { fresh = false, cwd = null } = {}) {
      const name = ctx.settings().name || 'O usuário', f = api.shown(file, cwd), over = G.ending(chess);
      const cmd = `aimeros chess move ${f} <lance>`;
      if (fresh) return `♟ Nova partida de xadrez: ${f}. Você joga de brancas e começa: ${cmd}`;
      const back = wentBack.has(path.normalize(file)) ? 'voltou um lance e ' : '';
      const did = m ? `${name} ${back}jogou ${m.san}` : `${name} está esperando o seu lance`;
      if (over) return `♟ ${did}: ${WHY[over.reason]}${over.winner ? `, ${over.winner === api.human(chess) ? name : 'você'} venceu` : ''} (partida ${f}). Fim de jogo, não há lance a fazer.`;
      return `♟ ${did} (partida ${f}). Sua vez: ${cmd}`;
    },

    // Tells the opponent, in the background: the move is already in the file, the board must not wait for a
    // person's unfinished draft in the agent's terminal. The outcome is kept for the board (view()).
    announce(file, pane, chess, m, opts = {}) {
      const key = path.normalize(file), who = api.opponent(file, pane), rec = api.known(file);
      const ply = chess.history().length;
      if (!who) { telling.set(key, { state: 'failed', error: 'nenhum agente abriu esta partida', ply, promise: Promise.resolve() }); return Promise.resolve(); }
      const text = api.line(file, chess, m, { ...opts, cwd: rec && rec.cwd });
      const entry = { state: 'sending', error: null, ply };
      entry.promise = ctx.tell(who, text).then(
        () => { entry.state = 'sent'; wentBack.delete(key); },
        (e) => { entry.state = 'failed'; entry.error = e.message; ctx.log.warn(`could not tell the agent of ${path.basename(file)}: ${e.message}`); throw e; },
      );
      entry.promise.catch(() => {});
      telling.set(key, entry);
      return entry.promise;
    },

    async view(file, pane) {
      const chess = G.read(file), human = api.human(chess);
      const d = G.describe(chess, { human });
      const who = api.opponent(file, pane);
      let agent = null;
      if (who) { try { agent = await ctx.agent(who); } catch { agent = null; } }
      const t = telling.get(path.normalize(file));
      const waiting = !d.over && d.turn !== human;
      return {
        ...d, waiting, canUndo: (d.turn === human || !!d.over) && d.history.length >= (d.last && d.last.color === human ? 1 : 2),
        you: ctx.settings().name || 'Você',
        agent: agent ? { name: AGENT[agent.agent] || agent.name || agent.title, title: agent.title, status: agent.status } : null,
        tell: t && t.ply === d.history.length ? { state: t.state, error: t.error } : null,
        command: `aimeros chess move ${api.shown(file, (api.known(file) || {}).cwd)} <lance>`,
      };
    },
  };
  made = { ctx, api };
  return api;
}
