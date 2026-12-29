// A short real game against a real agent, in AimerOS's test harness (a scratch herdr-core and server).
// Not part of `node --test`: it costs tokens and minutes. It says "vamos jogar xadrez" to the agent the way
// the chat does, plays a few moves on the board with the mouse, and prints what happened.
//
//   AIMEROS_REPO=~/repos/aimeros node test/real-agent.js [moves…]      default: e2e4 g1f3 f1c4
//   AGENT='claude --allowedTools Bash(aimeros:*)'   the agent's command line
//   CHESS_SHOTS=<folder>   PROMPT='vamos jogar xadrez'
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = process.env.AIMEROS_REPO || path.join(os.homedir(), 'repos', 'aimeros');
const { open } = require(path.join(REPO, 'test', 'e2e', 'harness'));
const PLUGIN = path.join(__dirname, '..');
const SHOTS = process.env.CHESS_SHOTS || '';
const PROMPT = process.env.PROMPT || 'vamos jogar xadrez';
const AGENT = (process.env.AGENT || 'claude --allowedTools Bash(aimeros:*)').split(' ');
const MOVES = process.argv.slice(2).length ? process.argv.slice(2) : ['e2e4', 'g1f3', 'f1c4'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

(async () => {
  const t = await open({ spaces: [{ name: '♟ Xadrez', tabs: 1 }] });
  const { page } = t;
  let agent = null;
  const screen = async () => (await t.hc.call('terminal.read', { terminal: agent, lines: 200 })).text || '';
  try {
    fs.symlinkSync(PLUGIN, path.join(t.pluginsDir, 'chess'));
    await t.api('/api/plugin/enable', { id: 'chess' });
    // The plugin's notes become a skill of the agent's, the way `aimeros skill install` does it for the user:
    // here into the scratch folder's own .claude/skills, so nothing is written to the user's.
    const installed = require('child_process').execFileSync(process.execPath, [path.join(REPO, 'bin', 'aimeros'), 'skill', 'install', '--dir', path.join(t.folder, '.claude', 'skills')], { env: { ...t.env }, encoding: 'utf8' });
    say('skills installed:', installed.trim().split('\n').map((l) => path.relative(t.folder, l)).join(', '));
    // The agent's `aimeros` is this repo's, and it talks to the scratch server, never to the user's.
    const bin = path.join(t.folder, '..', 'bin');
    fs.mkdirSync(bin);
    fs.symlinkSync(path.join(REPO, 'bin', 'aimeros'), path.join(bin, 'aimeros'));
    const space = t.spaces[0];
    const run = await t.hc.call('terminal.run', {
      argv: ['env', `AIMEROS_URL=${t.url}`, `PATH=${bin}:${process.env.PATH}`, ...AGENT], cwd: t.folder, keep: true, no_parent: true,
      labels: { 'herdr.space': space.id, where: 'chess / agent' },
    });
    agent = run.address;
    say('agent terminal', agent, AGENT.join(' '));
    // A new folder: the agent asks whether to trust it. Say yes, then wait for its prompt.
    for (let i = 0; i < 60; i++) {
      const s = await screen();
      if (/trust/i.test(s) && /Enter to confirm|Yes, I trust|❯\s*1\./i.test(s)) { say('trust dialog: yes'); await t.hc.call('terminal.keys', { terminal: agent, keys: ['enter'] }); await sleep(2000); continue; }
      const st = (await t.hc.call('terminal.get', { terminal: agent })).status;
      if (st && st.state === 'idle') break;
      await sleep(1000);
    }
    await sleep(1500);
    say('said:', PROMPT);
    const sent = await t.api('/api/send', { t: agent, text: PROMPT });
    say('send →', JSON.stringify(sent));

    const pgns = () => { try { return fs.readdirSync(path.join(t.folder, 'chess')).filter((f) => f.endsWith('.pgn')); } catch { return fs.readdirSync(t.folder).filter((f) => f.endsWith('.pgn')); } };
    const frame = page.frameLocator('#view .pane.on.plugin iframe');
    const ply = () => frame.locator('#board').getAttribute('data-ply').then(Number);
    const status = () => frame.locator('#say').textContent();
    const wait = async (f, what, ms) => { for (const end = Date.now() + ms; Date.now() < end;) { try { if (await f()) return true; } catch {} await sleep(500); } say('TIMED OUT waiting for', what); return false; };
    if (!await wait(async () => (await frame.locator('#board .pc').count()) === 32, 'the agent to open a board', 180000)) throw new Error('the agent never opened a board');
    say('board open:', pgns().join(', '), '|', await status());
    if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, 'real-1-opened.png') }); }

    const at = async (sq) => {
      const board = frame.locator('#board'), box = await board.boundingBox(), bottom = await board.getAttribute('data-bottom');
      const f = 'abcdefgh'.indexOf(sq[0]), r = Number(sq[1]);
      const [col, row] = bottom === 'w' ? [f, 8 - r] : [7 - f, r - 1];
      return [box.x + (col + 0.5) * box.width / 8, box.y + (row + 0.5) * box.height / 8];
    };
    let n = 0;
    for (const mv of MOVES) {
      if (!await wait(async () => /Sua vez/.test(await status()), 'my turn', 240000)) break;
      const before = await ply(), t0 = Date.now();
      for (const sq of [mv.slice(0, 2), mv.slice(2, 4)]) { const [x, y] = await at(sq); await page.mouse.click(x, y); }
      if (!await wait(async () => (await ply()) === before + 1 || (await ply()) === before + 2, `${mv} to land`, 10000)) break;
      say(`I played ${mv}:`, await status());
      const ok = await wait(async () => (await ply()) >= before + 2, 'the agent\'s answer', 240000);
      say(ok ? `answered in ${Math.round((Date.now() - t0) / 1000)} s:` : 'no answer:', await status());
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `real-${++n + 1}-after-${mv}.png`) });
      if (!ok) break;
    }
    await sleep(4000);
    const file = pgns()[0];
    say('--- the game file ---');
    console.log(fs.readFileSync(fs.existsSync(path.join(t.folder, 'chess', file)) ? path.join(t.folder, 'chess', file) : path.join(t.folder, file), 'utf8'));
    say('--- the agent\'s terminal (end) ---');
    console.log((await screen()).split('\n').filter((l) => l.trim()).slice(-45).join('\n'));
    say('console errors:', JSON.stringify(t.errors));
  } catch (e) {
    say('FAILED:', e.message);
    if (agent) { say('--- the agent\'s terminal ---'); console.log((await screen().catch(() => '')).split('\n').filter((l) => l.trim()).slice(-60).join('\n')); }
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'real-failed.png') }).catch(() => {});
    process.exitCode = 1;
  } finally { await t.stop(); }
})();
