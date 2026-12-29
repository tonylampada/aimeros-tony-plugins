// The rules side of the plugin (lib/game.js), with no AimerOS: node --test test/game.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const G = require('../lib/game');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chess-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const play = (chess, ...moves) => { for (const m of moves) G.move(chess, m); return chess; };

test('a new game is a PGN with who is who, and is never made over a game with moves', () => {
  const file = path.join(dir, 'sub', 'a.pgn');
  const chess = G.create(file, { human: 'black', humanName: 'Ann', agentName: 'Claude', date: new Date(2026, 11, 24) });
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /\[White "Claude"\]\n\[Black "Ann"\]\n\[Result "\*"\]\n\[Human "black"\]/);
  assert.match(text, /\[Date "2026\.12\.24"\]/);
  assert.strictEqual(G.humanOf(chess), 'b');
  G.create(file, { human: 'white' }); // no moves yet: may be started again
  assert.strictEqual(G.humanOf(G.read(file)), 'w');
  play(chess, 'e4'); G.write(file, chess);
  assert.throws(() => G.create(file), { status: 409, message: /already holds a game \(1 moves\)/ });
  fs.writeFileSync(path.join(dir, 'notes.pgn'), 'shopping list');
  assert.throws(() => G.create(path.join(dir, 'notes.pgn')), { status: 409, message: /is not a game/ });
});

test('paths: absolute, .pgn, there', () => {
  assert.throws(() => G.read('a.pgn'), { status: 400 });
  assert.throws(() => G.read('/etc/hostname'), { status: 400, message: /not a \.pgn file/ });
  assert.throws(() => G.read(path.join(dir, 'none.pgn')), { status: 404 });
  fs.writeFileSync(path.join(dir, 'bad.pgn'), '1. e4 e5 2. Ke3');
  assert.throws(() => G.read(path.join(dir, 'bad.pgn')), { status: 422 });
  fs.writeFileSync(path.join(dir, 'empty.pgn'), '');
  assert.strictEqual(G.read(path.join(dir, 'empty.pgn')).history().length, 0, 'an empty file is a game not started');
});

test('moves: SAN, squares, an object; an illegal one comes back with the legal ones', () => {
  const c = G.parse('');
  assert.strictEqual(G.move(c, 'e4').san, 'e4');
  assert.strictEqual(G.move(c, { from: 'e7', to: 'e5' }).san, 'e5');
  assert.strictEqual(G.move(c, 'g1f3').san, 'Nf3');
  assert.strictEqual(G.move(c, '2... Nc6').san, 'Nc6');
  play(c, 'Bc4', 'Bc5');
  assert.strictEqual(G.move(c, '0-0').san, 'O-O');
  assert.throws(() => G.move(c, 'Ke2'), (e) => e.status === 400 && /illegal move "Ke2" for Black\.\nLegal moves: /.test(e.message) && e.legal.includes('Nf6'));
  assert.throws(() => G.move(c, { from: 'a1', to: 'a8' }), { status: 400, message: /illegal move "a1a8"/ });
});

test('describe: the board, the last move, check, the legal moves; a promotion offers four', () => {
  const c = play(G.parse(''), 'e4', 'f5', 'Qh5+');
  const d = G.describe(c, { human: 'w' });
  assert.deepStrictEqual([d.turn, d.check, d.last, d.over], ['b', 'e8', { from: 'd1', to: 'h5', san: 'Qh5+', color: 'w' }, null]);
  assert.strictEqual(d.board[0][4], 'bK');
  assert.strictEqual(d.board[3][7], 'wQ');
  assert.deepStrictEqual(d.legal, [{ from: 'g7', to: 'g6', san: 'g6' }]);
  const p = G.describe(G.parse('[SetUp "1"]\n[FEN "8/P6k/8/8/8/8/8/K7 w - - 0 1"]\n\n*'), { human: 'w' });
  assert.deepStrictEqual(p.legal.filter((m) => m.from === 'a7').map((m) => m.promotion).sort(), ['b', 'n', 'q', 'r']);
});

test('the end: mate, stalemate and the draws, written as the Result', () => {
  const file = path.join(dir, 'mate.pgn');
  const c = play(G.create(file, { human: 'white', humanName: 'Ann', agentName: 'Claude' }), 'f3', 'e5', 'g4', 'Qh4#');
  G.write(file, c);
  assert.deepStrictEqual(G.ending(c), { reason: 'checkmate', winner: 'b' });
  assert.match(fs.readFileSync(file, 'utf8'), /\[Result "0-1"\][\s\S]*1\. f3 e5 2\. g4 Qh4# 0-1/);
  assert.throws(() => G.move(G.read(file), 'a3'), { status: 409, message: /the game is over/ });
  assert.deepStrictEqual(G.ending(G.parse('[SetUp "1"]\n[FEN "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"]\n\n*')), { reason: 'stalemate', winner: null });
  assert.deepStrictEqual(G.ending(G.parse('[SetUp "1"]\n[FEN "7k/8/6K1/8/8/8/8/8 b - - 0 1"]\n\n*')), { reason: 'insufficient', winner: null });
  const rep = play(G.parse(''), 'Nf3', 'Nf6', 'Ng1', 'Ng8', 'Nf3', 'Nf6', 'Ng1', 'Ng8');
  assert.deepStrictEqual(G.ending(rep), { reason: 'repetition', winner: null });
  // A game read back from its file keeps its history, so undo works after a restart.
  const back = G.read(file); back.undo();
  assert.strictEqual(G.ending(back), null);
});

test('show: what an agent needs to choose a move', () => {
  const c = play(G.create(path.join(dir, 's.pgn'), { human: 'white', humanName: 'Ann', agentName: 'Claude' }), 'e4');
  const text = G.show(c, { human: 'w', file: 's.pgn' }).join('\n');
  assert.match(text, /^Game: s\.pgn\nWhite: Ann \(the user\) {3}Black: Claude \(you\)\nFEN: rnbqkbnr\/pppppppp\/8\/8\/4P3\/8\/PPPP1PPP\/RNBQKBNR b KQkq - 0 1/);
  assert.match(text, / 4 \| \. {2}\. {2}\. {2}\. {2}P/);
  assert.match(text, /Moves: 1\. e4\nLast move: e4 by White\nTo move: Black \(you\)\nLegal moves: .*\be5\b/);
  play(c, 'e5');
  assert.match(G.show(c, { human: 'w' }).join('\n'), /To move: White \(the user: wait, you will be told when they have moved\)/);
});
