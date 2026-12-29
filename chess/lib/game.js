// A chess game kept in a .pgn file: read it, describe it, move in it, write it back. No AimerOS here, so it
// is tested on its own (test/game.test.js). The rules are chess.js (vendor/chess.js).
const fs = require('fs');
const path = require('path');
const { Chess } = require('../vendor/chess.js');

const MAX = 256 * 1024;
const NAMES = { w: 'White', b: 'Black' };
const fail = (status, message, extra) => Object.assign(new Error(message), { status }, extra);
const other = (c) => (c === 'w' ? 'b' : 'w');

// The path of a game: absolute, a .pgn, not a folder.
function check(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw fail(400, 'a game is a .pgn file, by its absolute path');
  if (!/\.pgn$/i.test(file)) throw fail(400, `not a .pgn file: ${file}`);
  return path.normalize(file);
}

// text → the game. '' is a game not started. A file that is not PGN is refused, never written over.
function parse(text) {
  const chess = new Chess();
  if (String(text || '').trim()) {
    try { chess.loadPgn(String(text)); } catch (e) { throw fail(422, `not a PGN this board can read: ${e.message}`); }
  }
  return chess;
}
function read(file) {
  file = check(file);
  let stat;
  try { stat = fs.statSync(file); } catch { throw fail(404, `no such game: ${file}`); }
  if (!stat.isFile()) throw fail(400, `not a file: ${file}`);
  if (stat.size > MAX) throw fail(413, `too large to be one game: ${file}`);
  return parse(fs.readFileSync(file, 'utf8'));
}

// How the game ended, or null while it goes on.
function ending(chess) {
  if (chess.isCheckmate()) return { reason: 'checkmate', winner: other(chess.turn()) };
  if (chess.isStalemate()) return { reason: 'stalemate', winner: null };
  if (chess.isInsufficientMaterial()) return { reason: 'insufficient', winner: null };
  if (chess.isThreefoldRepetition()) return { reason: 'repetition', winner: null };
  if (chess.isDrawByFiftyMoves()) return { reason: 'fifty', winner: null };
  return null;
}
const RESULT = (over) => (!over ? '*' : over.winner === 'w' ? '1-0' : over.winner === 'b' ? '0-1' : '1/2-1/2');

// Which colour the person plays: the file says ([Human "white"]), else `fallback` (the setting).
function humanOf(chess, fallback = 'white') {
  const h = String(chess.getHeaders().Human || fallback).toLowerCase();
  return h.startsWith('b') ? 'b' : 'w';
}

function write(file, chess) {
  const over = ending(chess);
  chess.setHeader('Result', RESULT(over));
  fs.writeFileSync(check(file), chess.pgn({ maxWidth: 80 }) + '\n');
}

// A new game in `file`: the headers, no move yet. Never over a game that has moves.
function create(file, { human = 'white', humanName = 'Human', agentName = 'Agent', date = new Date() } = {}) {
  file = check(file);
  let had = '';
  try { had = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw fail(400, `cannot read ${file}: ${e.code}`); }
  if (had.trim()) {
    let old = null;
    try { old = parse(had); } catch { throw fail(409, `${file} is there and is not a game: choose another name`); }
    if (old.history().length) throw fail(409, `${file} already holds a game (${old.history().length} moves): choose another name, or go on with it`);
  }
  const side = String(human).toLowerCase().startsWith('b') ? 'b' : 'w';
  const chess = new Chess();
  const pad = (n) => String(n).padStart(2, '0');
  chess.setHeader('Event', 'AimerOS');
  chess.setHeader('Site', 'AimerOS');
  chess.setHeader('Date', `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())}`);
  chess.setHeader('Round', '-');
  chess.setHeader('White', side === 'w' ? humanName : agentName);
  chess.setHeader('Black', side === 'b' ? humanName : agentName);
  chess.setHeader('Human', side === 'w' ? 'white' : 'black');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  write(file, chess);
  return chess;
}

// What a board draws and what a player needs to know.
function describe(chess, { human = 'w' } = {}) {
  const hist = chess.history({ verbose: true });
  const last = hist[hist.length - 1] || null;
  const turn = chess.turn();
  const over = ending(chess);
  const legal = over ? [] : chess.moves({ verbose: true }).map((m) => ({ from: m.from, to: m.to, san: m.san, ...(m.promotion ? { promotion: m.promotion } : {}) }));
  let check = null;
  if (chess.isCheck()) for (const row of chess.board()) for (const sq of row) if (sq && sq.type === 'k' && sq.color === turn) check = sq.square;
  const h = chess.getHeaders();
  return {
    fen: chess.fen(), turn, human, over, check, legal,
    board: chess.board().map((row) => row.map((sq) => (sq ? sq.color + sq.type.toUpperCase() : null))), // rank 8 first, file a first
    history: hist.map((m) => m.san), last: last ? { from: last.from, to: last.to, san: last.san, color: last.color } : null,
    white: h.White && h.White !== '?' ? h.White : 'White', black: h.Black && h.Black !== '?' ? h.Black : 'Black',
    result: RESULT(over),
  };
}

// One move, as SAN ("Nf3", "exd5", "O-O", "e8=Q") or as squares ("g1f3", "e7e8q", {from, to, promotion}).
// → the move made. An illegal one is refused with the legal ones, so the caller can try again.
function move(chess, what) {
  const over = ending(chess);
  if (over) throw fail(409, `the game is over (${over.reason})`);
  let m = null;
  try {
    if (what && typeof what === 'object') m = chess.move({ from: String(what.from), to: String(what.to), promotion: what.promotion ? String(what.promotion).toLowerCase() : undefined });
    else {
      let san = String(what).trim().replace(/^\d+\.+\s*/, '');
      if (/^0-0(-0)?[+#]?$/.test(san)) san = san.replace(/0/g, 'O'); // castling written with zeros
      m = chess.move(san, { strict: false });
    }
  } catch { m = null; }
  if (!m) {
    const said = what && typeof what === 'object' ? `${what.from}${what.to}${what.promotion || ''}` : String(what);
    const legal = chess.moves();
    throw fail(400, `illegal move "${said}" for ${NAMES[chess.turn()]}.\nLegal moves: ${legal.join(' ')}`, { legal });
  }
  return m;
}

// The move list as a scoresheet line: "1. e4 e5 2. Nf3"
function sheet(history) {
  const out = [];
  history.forEach((san, i) => { if (i % 2 === 0) out.push(`${i / 2 + 1}.`); out.push(san); });
  return out.join(' ');
}

// What `show` prints: everything an agent needs to choose a move without a board to look at.
function show(chess, { human = 'w', file = '' } = {}) {
  const d = describe(chess, { human });
  const agent = other(human);
  const lines = [];
  if (file) lines.push(`Game: ${file}`);
  lines.push(`White: ${d.white}${human === 'w' ? ' (the user)' : ' (you)'}   Black: ${d.black}${human === 'b' ? ' (the user)' : ' (you)'}`);
  lines.push(`FEN: ${d.fen}`);
  lines.push('');
  lines.push(...chess.ascii().split('\n').map((l) => l.replace(/\s+$/, '')));
  lines.push('  (upper case: White, lower case: Black)');
  lines.push('');
  lines.push(`Moves: ${d.history.length ? sheet(d.history) : '(none yet)'}`);
  if (d.last) lines.push(`Last move: ${d.last.san} by ${NAMES[d.last.color]}`);
  if (d.over) {
    const how = { checkmate: 'checkmate', stalemate: 'stalemate', insufficient: 'insufficient material', repetition: 'threefold repetition', fifty: 'the fifty-move rule' }[d.over.reason];
    lines.push(`Game over: ${d.over.winner ? `${NAMES[d.over.winner]} won by ${how}` : `a draw by ${how}`} (${d.result}). There is no move to make.`);
  } else {
    lines.push(`To move: ${NAMES[d.turn]}${d.turn === agent ? ' (you)' : ' (the user: wait, you will be told when they have moved)'}${d.check ? ', in check' : ''}`);
    lines.push(`Legal moves: ${d.legal.map((m) => m.san).join(' ')}`);
  }
  return lines;
}

module.exports = { check, parse, read, write, create, describe, move, show, sheet, ending, humanOf, other, NAMES, fail };
