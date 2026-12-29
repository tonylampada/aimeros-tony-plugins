// The chess plugin in a real browser, on AimerOS's own test harness (a scratch herdr-core and server: nothing
// of the user's is touched). An agent stand-in sits in the space's terminal: it is told of each move by
// ctx.tell and answers through the CLI.
//
//   AIMEROS_REPO=~/repos/aimeros node --test --test-concurrency=1 test/chess.e2e.js
//   CHESS_SHOTS=<folder>   also saves screenshots there
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const REPO = process.env.AIMEROS_REPO || path.join(os.homedir(), 'repos', 'aimeros');
const { open, PHONE } = require(path.join(REPO, 'test', 'e2e', 'harness'));
const BIN = path.join(REPO, 'bin', 'aimeros');
const PLUGIN = path.join(__dirname, '..');
const CONF = path.join(os.tmpdir(), `chess-standin-${process.pid}.json`);
const SHOTS = process.env.CHESS_SHOTS || '';

let t, page, agent, day;
const cli = (...args) => new Promise((ok) => {
  execFile(process.execPath, [BIN, ...args], { env: { ...t.env, HC_TERMINAL_ID: agent }, cwd: t.folder }, (err, stdout, stderr) => ok({ code: err ? err.code : 0, out: stdout.trim(), err: stderr.trim() }));
});
const PANE = '#view .pane.on.plugin';
const frame = (p = page) => p.frameLocator(`${PANE} iframe`);
const until = async (f, what, ms = 10000) => {
  for (const end = Date.now() + ms; Date.now() < end;) { try { if (await f()) return; } catch {} await new Promise((r) => setTimeout(r, 60)); }
  assert.fail(`never: ${what}`);
};
const told = () => { try { return fs.readFileSync(CONF + '.log', 'utf8').split('\n').filter(Boolean); } catch { return []; } };
const replies = (...moves) => fs.writeFileSync(CONF + '.replies', moves.join('\n'));
const pgn = (name) => fs.readFileSync(path.join(t.folder, name), 'utf8');
const status = (p = page) => frame(p).locator('#say').textContent();
const ply = (p = page) => frame(p).locator('#board').getAttribute('data-ply').then(Number);
const shot = async (name, p = page) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await p.screenshot({ path: path.join(SHOTS, name) }); } };
// The middle of a square, in the page's own coordinates.
async function at(sq, p = page) {
  const board = frame(p).locator('#board');
  const box = await board.boundingBox(), bottom = await board.getAttribute('data-bottom');
  const f = 'abcdefgh'.indexOf(sq[0]), r = Number(sq[1]);
  const [col, row] = bottom === 'w' ? [f, 8 - r] : [7 - f, r - 1];
  return [box.x + (col + 0.5) * box.width / 8, box.y + (row + 0.5) * box.height / 8];
}
const click = async (sq, p = page) => { const [x, y] = await at(sq, p); await p.mouse.click(x, y); };
const move = async (a, b, p = page) => { await click(a, p); await click(b, p); };

test.before(async () => {
  for (const f of [CONF, CONF + '.log', CONF + '.replies']) fs.rmSync(f, { force: true });
  t = await open({ spaces: [{ name: '♟ Xadrez', tabs: 1, argv: [process.execPath, path.join(__dirname, 'standin', 'claude'), CONF] }] });
  page = t.page;
  agent = t.spaces[0].tabs[0].terminal;
  fs.writeFileSync(CONF, JSON.stringify({ url: t.url, bin: BIN, state: t.env.AIMEROS_STATE })); // the state folder holds the scratch server's key for the CLI
  fs.symlinkSync(PLUGIN, path.join(t.pluginsDir, 'chess'));
  const d = new Date(), pad = (n) => String(n).padStart(2, '0');
  day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
});
test.after(async () => { if (t) await t.stop(); for (const f of [CONF, CONF + '.log', CONF + '.replies']) fs.rmSync(f, { force: true }); });

test('the plugin is found whole, is off, and is turned on in Settings → Plugins', async () => {
  const found = (await t.get('/api/plugins')).plugins.find((p) => p.id === 'chess');
  assert.deepStrictEqual([found.status, found.error, found.source], ['disabled', null, 'user']);
  assert.match((await cli('chess', 'new')).err, /the chess plugin is not enabled: the user turns it on in Settings → Plugins/);
  await page.evaluate(() => AM.emit('settings.open', { section: 'plugins' }));
  const card = '#plugins .pcard[data-plugin="chess"]';
  await page.click('#plugins .prow[data-plugin="chess"] .pgo'); // Settings → Plugins is a list; each plugin has a page
  await page.waitForSelector(card);
  page.once('dialog', (d) => d.accept()); // it has a backend: Settings asks first
  await page.click(`${card} [data-plugin-on]`);
  await page.waitForSelector(`${card}[data-status="enabled"]`);
  await page.waitForSelector(`${card} [data-plugin-health]`);
  const text = await page.locator(card).innerText();
  assert.match(text, /Pronto: Tony joga de brancas/);
  assert.match(text, /aimeros chess move <file\.pgn> <move>/);
  await shot('settings-desktop.png');
  await page.click('#settings [data-dismiss]');
  const listed = (await cli('plugins')).out;
  assert.match(listed, /^chess {2}enabled {2}Chess 0\.1\.0/m);
  assert.match(listed, /aimeros chess new \[file\.pgn\]/);
  assert.match((await cli('plugins', 'skill', 'chess')).out, /Never move for the user/);
});

test('aimeros chess new: a .pgn in the space\'s folder and its board beside the chat; the agent waits', async () => {
  const r = await cli('chess', 'new');
  assert.strictEqual(r.code, 0, r.err);
  const lines = r.out.split('\n');
  assert.deepStrictEqual(lines.slice(0, 3), [`New game: chess/${day}.pgn`, 'Tony plays White and moves first, on the board. You play Black.', 'Stop here and wait: you will be told when they have moved.']);
  await page.waitForSelector(`${PANE}[data-pane="${lines[3]}"] iframe`);
  await until(async () => (await frame().locator('#board .pc').count()) === 32, 'the pieces are on the board');
  assert.strictEqual(await status(), 'Sua vez.');
  assert.match(pgn(`chess/${day}.pgn`), /\[White "Tony"\]\n\[Black "Claude"\]\n\[Result "\*"\]\n\[Human "white"\]/);
  assert.match(await frame().locator('#top').innerText(), /Claude/);
  assert.match(await frame().locator('#bottom').innerText(), /Tony\s*\(você\)\s*sua vez/);
  await until(() => page.evaluate(() => AM.space().panes.some((p) => p.title === '♟ Tony × Claude')), 'the pane is named after the players');
  assert.strictEqual(await frame().locator('#undo').isDisabled(), true, 'nothing to take back yet');
  // The agent may look, and may not move for the person.
  assert.match((await cli('chess', 'show', `chess/${day}.pgn`)).out, /To move: White \(the user: wait, you will be told when they have moved\)\nLegal moves: .*\be4\b/);
  const cheat = await cli('chess', 'move', `chess/${day}.pgn`, 'e4');
  assert.strictEqual(cheat.code, 1);
  assert.match(cheat.err, /it is Tony's turn \(White\), not yours\. Never move for them/);
  assert.doesNotMatch(pgn(`chess/${day}.pgn`), /1\. e4/);
});

test('the target: a square pointed at goes to the chat as the square and its piece, and the piece does not move', async () => {
  await page.evaluate(() => { window.__refs = []; AM.on('pane.ref', (r) => window.__refs.push(r)); });
  const pointAt = async (sq) => {
    const n = await page.evaluate(() => window.__refs.length);
    await page.click('#addr [data-target]');
    const [x, y] = await at(sq);
    await page.mouse.move(x, y);
    await page.mouse.click(x, y);
    await until(async () => (await page.evaluate(() => window.__refs.length)) === n + 1, `a reference to ${sq}`);
    return page.evaluate(() => window.__refs[window.__refs.length - 1]);
  };
  const before = await ply();
  const e2 = await pointAt('e2');
  assert.deepStrictEqual([e2.kind, e2.label, e2.text], ['casa', 'Xadrez · e2 · peão branco', 'Peão branco em e2']);
  assert.match(e2.src, /\.pgn$/, 'the game file is the source');
  const d8 = await pointAt('d8');
  assert.deepStrictEqual([d8.label, d8.text], ['Xadrez · d8 · dama preta', 'Dama preta em d8']);
  const e4 = await pointAt('e4');
  assert.deepStrictEqual([e4.label, e4.text], ['Xadrez · e4 · vazia', 'Casa e4, vazia']);
  assert.strictEqual(await ply(), before, 'pointing moved nothing');
  assert.strictEqual(await frame().locator('#board rect.sel').count(), 0, 'and selected nothing');
  await shot('target-desktop.png');
  while (await page.locator('#atts .att.ref [data-unatt]').count()) await page.locator('#atts .att.ref [data-unatt]').first().click();
});

test('a click on a piece shows where it may go; the move is told to the agent, which answers; the board follows', async () => {
  await click('e2');
  assert.strictEqual(await frame().locator('#board .sel').count(), 1);
  assert.strictEqual(await frame().locator('#board .dot').count(), 2, 'e3 and e4');
  await click('e5'); // not a move: the piece is let go
  assert.strictEqual(await frame().locator('#board .sel').count(), 0);
  assert.strictEqual(await ply(), 0);
  replies('e5');
  await move('e2', 'e4');
  await until(() => told().includes(`TOLD ♟ Tony jogou e4 (partida chess/${day}.pgn). Sua vez: aimeros chess move chess/${day}.pgn <lance>`), `the agent was told (${told().join(' | ')})`);
  await until(async () => (await ply()) === 2, 'the agent\'s answer is on the board');
  assert.strictEqual(await status(), 'Claude jogou e5. Sua vez.');
  assert.match(pgn(`chess/${day}.pgn`), /1\. e4 e5 \*/);
  assert.deepStrictEqual(await frame().locator('#moves li').evaluateAll((els) => els.map((li) => [...li.children].map((c) => c.textContent).join(' '))), ['1. e4 e5']);
  assert.strictEqual(await frame().locator('#moves .m.now').textContent(), 'e5');
  assert.strictEqual(await frame().locator('#board .last').count(), 2, 'the last move is marked');
  assert.match(told().join('\n'), /PLAYED e5: Black played e5\./);
  await shot('board-desktop.png');
});

test('an illegal move from the agent is refused with the legal ones, and changes nothing', async () => {
  replies('Nf6');
  await move('g1', 'f3');
  await until(async () => (await ply()) === 4, 'Nf3 Nf6');
  // (the stand-in answered; now try what a confused agent would)
  const before = pgn(`chess/${day}.pgn`);
  const wrongTurn = await cli('chess', 'move', `chess/${day}.pgn`, 'Ke7');
  assert.match(wrongTurn.err, /it is Tony's turn/);
  replies('Ke6');
  await move('f1', 'c4');
  await until(() => told().some((l) => /^FAILED aimeros: illegal move "Ke6" for Black\./.test(l)), 'the illegal move was refused');
  const bad = await cli('chess', 'move', `chess/${day}.pgn`, 'Qxf2');
  assert.strictEqual(bad.code, 1);
  assert.match(bad.err, /^aimeros: illegal move "Qxf2" for Black\.\nLegal moves: .*\bNc6\b.*\nSee the position: aimeros chess show chess\//);
  assert.strictEqual(pgn(`chess/${day}.pgn`), before.replace('2. Nf3 Nf6 *', '2. Nf3 Nf6 3. Bc4 *'));
  assert.match(await status(), /^Aguardando Claude…$/);
  assert.strictEqual(await frame().locator('#undo').isDisabled(), true, 'no taking back while the agent is to move');
  await shot('waiting-desktop.png');
  const ok = await cli('chess', 'move', `chess/${day}.pgn`, 'b8c6'); // by squares
  assert.deepStrictEqual([ok.code, ok.out.split('\n')[0]], [0, 'Black played Nc6.']);
  await until(async () => (await ply()) === 6, 'the board took the agent\'s move');
});

test('dragging a piece, turning the board, and taking a move back (told to the agent with the next move)', async () => {
  const [x1, y1] = await at('d2'), [x2, y2] = await at('d3');
  replies('d6');
  await page.mouse.move(x1, y1); await page.mouse.down(); await page.mouse.move((x1 + x2) / 2, (y1 + y2) / 2, { steps: 4 });
  assert.strictEqual(await frame().locator('#board .pc.drag').count(), 1, 'the piece is in the air');
  await page.mouse.move(x2, y2, { steps: 4 }); await page.mouse.up();
  await until(async () => (await ply()) === 8, 'd3 by drag, and d6');
  assert.match(pgn(`chess/${day}.pgn`), /4\. d3 d6/);

  await frame().locator('#flip').click();
  assert.strictEqual(await frame().locator('#board').getAttribute('data-bottom'), 'b');
  assert.match(await frame().locator('#bottom').innerText(), /Claude/);
  await frame().locator('#flip').click();

  await frame().locator('#undo').click();
  await until(async () => (await ply()) === 6, 'two moves back: the person\'s and the answer');
  assert.doesNotMatch(pgn(`chess/${day}.pgn`), /d3/);
  replies('d6');
  await move('e1', 'g1'); // castling, by the king's two squares
  await until(() => told().some((l) => l.startsWith('TOLD ♟ Tony voltou um lance e jogou O-O (partida')), 'the agent hears of the take-back');
  await until(async () => (await ply()) === 8, 'O-O d6');
  assert.match(pgn(`chess/${day}.pgn`), /4\. O-O d6/);
});

test('the agent cannot be told: the board says so and offers to try again', async () => {
  await t.api('/api/test/status', { terminal: agent, status: 'blocked' });
  await move('h2', 'h3');
  await until(async () => /^Não consegui avisar Claude: .*dialog or a menu/.test(await status()), 'the failure is on the board');
  assert.match(pgn(`chess/${day}.pgn`), /5\. h3 \*/, 'the move is kept');
  await t.api('/api/test/status', { terminal: agent, status: null });
  replies('a6');
  await frame().locator('[data-act="retell"]').click();
  await until(() => told().some((l) => l.startsWith('TOLD ♟ Tony jogou h3 (partida')), 'told on the second try');
  await until(async () => (await ply()) === 10, 'and it answered');
});

test('a promotion asks which piece', async () => {
  fs.writeFileSync(path.join(t.folder, 'promo.pgn'), '[White "Tony"]\n[Black "Claude"]\n[Human "white"]\n[SetUp "1"]\n[FEN "7k/P7/8/8/8/8/1P6/K7 w - - 0 1"]\n\n*\n');
  const r = await cli('chess', 'open', 'promo.pgn');
  assert.strictEqual(r.code, 0, r.err);
  await page.waitForSelector(`${PANE}[data-pane="${r.out.split('\n').pop()}"] iframe`);
  await until(async () => (await frame().locator('#board .pc').count()) === 4, 'the position from the file');
  replies('Kg7');
  await move('a7', 'a8');
  await frame().locator('#promo [data-promo="n"]').waitFor();
  assert.strictEqual(await frame().locator('#promo [data-promo]').count(), 4);
  await shot('promotion-desktop.png');
  await frame().locator('#promo [data-promo="n"]').click();
  await until(() => /1\. a8=N/.test(pgn('promo.pgn')), 'a knight');
  await until(() => told().some((l) => l.startsWith('TOLD ♟ Tony jogou a8=N (partida promo.pgn)')), 'told');
});

test('mate ends the game: the board says who won, the agent is told there is nothing to play, and a new game opens', async () => {
  const r = await cli('chess', 'new', 'fool');
  assert.strictEqual(r.out.split('\n')[0], 'New game: fool.pgn');
  await page.waitForSelector(`${PANE}[data-pane="${r.out.split('\n').pop()}"] iframe`);
  await until(async () => (await frame().locator('#board .pc').count()) === 32, 'a fresh board');
  replies('e5', 'Qh4#');
  await move('f2', 'f3');
  await until(async () => (await ply()) === 2, 'f3 e5');
  await move('g2', 'g4');
  await until(async () => (await status()) === 'Xeque-mate. Claude venceu.', 'mate on the board');
  assert.match(pgn('fool.pgn'), /\[Result "0-1"\][\s\S]*2\. g4 Qh4# 0-1/);
  assert.strictEqual(await frame().locator('#board .chk').count(), 1, 'the mated king is marked');
  assert.match(told().join('\n'), /PLAYED Qh4#: Black played Qh4#\./);
  await shot('mate-desktop.png');
  // Taking the losing move back reopens the game; then the person mates instead.
  await frame().locator('#undo').click();
  await until(async () => (await ply()) === 2, 'back before g4');
  assert.doesNotMatch(pgn('fool.pgn'), /0-1/);
  assert.strictEqual(await status(), 'Claude jogou e5. Sua vez.');

  const w = await cli('chess', 'new', 'win.pgn');
  await page.waitForSelector(`${PANE}[data-pane="${w.out.split('\n').pop()}"] iframe`);
  await until(async () => (await ply().catch(() => -1)) === 0 && (await frame().locator('#board .pc').count()) === 32, 'another fresh board');
  replies('f6', 'g5');
  await move('e2', 'e4');
  await until(async () => (await ply()) === 2, 'e4 f6');
  await move('d2', 'd4');
  await until(async () => (await ply()) === 4, 'd4 g5');
  await move('d1', 'h5');
  await until(async () => (await status()) === 'Xeque-mate. Você venceu!', 'the person mates');
  await until(() => told().includes('TOLD ♟ Tony jogou Qh5#: xeque-mate, Tony venceu (partida win.pgn). Fim de jogo, não há lance a fazer.'), `the agent hears the end (${told().slice(-2).join(' | ')})`);
  assert.strictEqual(await frame().locator('#undo').isDisabled(), false, 'the last move can still be taken back');
  await frame().locator('#new').click();
  await until(async () => (await t.get(`/api/pane/list?space=${t.spaces[0].id}`)).panes.some((p) => p.path === path.join(t.folder, `${day}.pgn`)), 'a new game beside the old one');
  await until(async () => (await ply().catch(() => -1)) === 0 && (await status()) === 'Sua vez.', 'its board is showing');
});

test('playing Black: the setting turns the board, and the agent is asked to move first', async () => {
  await fetch(`${t.url}/api/plugin/settings`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'chess', settings: { side: 'black' } }) });
  const r = await cli('chess', 'new', 'black.pgn');
  assert.deepStrictEqual(r.out.split('\n').slice(0, 3), ['New game: black.pgn', 'Tony plays Black. You play White and move first, now:', '  aimeros chess move black.pgn <move>     e.g. e4, Nf3, d4']);
  await page.waitForSelector(`${PANE}[data-pane="${r.out.split('\n').pop()}"] iframe`);
  await until(async () => (await frame().locator('#board').getAttribute('data-bottom')) === 'b', 'Black at the bottom');
  assert.match(await status(), /^Aguardando Claude…$/);
  assert.match(pgn('black.pgn'), /\[White "Claude"\]\n\[Black "Tony"\]/);
  assert.strictEqual((await cli('chess', 'move', 'black.pgn', 'd4')).code, 0);
  await until(async () => (await status()) === 'Claude jogou d4. Sua vez.', 'the agent opened');
  replies('c4');
  await move('d7', 'd5');
  await until(async () => (await ply()) === 3, 'd5 c4');
  await shot('black-desktop.png');
  await fetch(`${t.url}/api/plugin/settings`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'chess', settings: { side: 'white' } }) });
});

test('a file that is not a game, and a game nobody plays', async () => {
  fs.writeFileSync(path.join(t.folder, 'list.pgn'), 'milk, eggs\n');
  await t.api('/api/pane/open', { space: t.spaces[0].id, target: `plugin:chess/board?file=${path.join(t.folder, 'list.pgn')}` });
  await until(async () => /^Este arquivo não é uma partida que eu consiga ler/.test(await status()), 'the board says the file is not a game');
  assert.strictEqual(fs.readFileSync(path.join(t.folder, 'list.pgn'), 'utf8'), 'milk, eggs\n', 'and leaves it alone');
  // Opened by the user, with no agent: the first move has nobody to go to.
  await t.api('/api/pane/open', { space: t.spaces[0].id, target: `plugin:chess/board?file=${path.join(t.folder, 'alone.pgn')}` });
  await until(async () => (await status().catch(() => '')) === 'Sua vez.', 'an empty file is a game not started');
  await move('e2', 'e4');
  await until(async () => /nenhum agente está nesta partida/.test(await status()), 'nobody to tell');
  await frame().locator('[data-act="ask"]').click();
  await until(async () => /aimeros chess open .*alone\.pgn/.test(await page.evaluate(() => (document.querySelector('#composer textarea, #input, textarea') || {}).value || '')), 'the way out is in the composer');
});

test('on a phone: the board fits, a tap moves, the buttons are a finger wide', async () => {
  const p = await t.newPage({ viewport: PHONE });
  await p.evaluate(() => window.AM.phone('panes'));
  await cli('chess', 'open', 'black.pgn');
  await p.waitForSelector(`${PANE} iframe`);
  const fr = frame(p);
  await until(async () => (await fr.locator('#board .pc').count()) === 32 - 0 && (await status(p)) !== 'Abrindo a partida…', 'the board on the phone');
  const box = await fr.locator('#board').boundingBox();
  assert.ok(box.width >= 300 && box.x >= 0 && box.x + box.width <= PHONE.width, `the board is as wide as the phone allows (${Math.round(box.width)})`);
  assert.ok(await fr.locator('body').evaluate((b) => b.scrollWidth <= innerWidth), 'no sideways scroll');
  for (const id of ['flip', 'undo']) assert.ok((await fr.locator(`#${id}`).boundingBox()).height >= 36, `${id}: a finger can hit it`);
  const n = await ply(p);
  replies('Nc3');
  for (const sq of ['e7', 'e6']) { const [x, y] = await at(sq, p); await p.touchscreen.tap(x, y); }
  await until(async () => (await ply(p)) === n + 2, 'a tap, a tap, and the answer');
  await until(async () => (await ply()) === n + 2, 'the desk follows the phone');
  await shot('board-phone.png', p);
  // A light theme: the squares follow the accent, the pieces stay black and white.
  await t.api('/api/theme', { theme: 'solarized-light' });
  await until(async () => (await fr.locator('body').evaluate((b) => getComputedStyle(b).backgroundColor)) === 'rgb(253, 246, 227)', 'the view took the light theme');
  const sq = await fr.locator('#board rect.l').first().evaluate((r) => getComputedStyle(r).fill);
  assert.notStrictEqual(sq, 'rgb(0, 0, 0)', 'the squares have a colour of the theme\'s');
  await shot('board-phone-light.png', p);
  await shot('board-desktop-light.png');
  await t.api('/api/theme', { theme: 'aimeros' });
  await p.close();
});

test('the console stayed clean', () => {
  assert.deepStrictEqual(t.errors.filter((e) => !/Failed to load resource/.test(e)), []);
});
