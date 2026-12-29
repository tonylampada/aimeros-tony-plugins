// The radar plugin in a real browser, on AimerOS's own test harness (a scratch herdr-core and server: nothing
// of the user's is touched). A stand-in agent sits in the space's terminal and keeps what it is told.
//
//   AIMEROS_REPO=~/repos/aimeros node --test --test-concurrency=1 test/radar.e2e.js
//   RADAR_SHOTS=<folder>    also saves screenshots there
//   RADAR_PILOT=<folder>    a folder with a radar.json (and notes/) to draw instead of the small one made here
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { execFile } = require('child_process');

const REPO = process.env.AIMEROS_REPO || path.join(os.homedir(), 'repos', 'aimeros');
const { open, pointerIn, PHONE } = require(path.join(REPO, 'test', 'e2e', 'harness'));
const BIN = path.join(REPO, 'bin', 'aimeros');
const STANDIN = path.join(REPO, 'test', 'fixtures', 'plugins', 'claude');
const PLUGIN = path.join(__dirname, '..');
const HEARD = path.join(os.tmpdir(), `radar-e2e-${process.pid}.txt`);
const SHOTS = process.env.RADAR_SHOTS || '';
const PILOT = process.env.RADAR_PILOT || '';

let t, page, agent, file;
const cli = (...args) => new Promise((ok) => {
  execFile(process.execPath, [BIN, ...args], { env: { ...t.env, HC_TERMINAL_ID: agent }, cwd: t.folder }, (err, stdout, stderr) => ok({ code: err ? err.code : 0, out: stdout.trim(), err: stderr.trim() }));
});
const radar = async (...args) => { const r = await cli('radar', ...args); assert.strictEqual(r.code, 0, `aimeros radar ${args.join(' ')}: ${r.err}`); return r.out; };
const PANE = '#view .pane.on.plugin';
const frame = (p = page) => p.frameLocator(`${PANE} iframe`);
const until = async (f, what, ms = 10000) => {
  for (const end = Date.now() + ms; Date.now() < end;) { try { if (await f()) return; } catch {} await new Promise((r) => setTimeout(r, 60)); }
  assert.fail(`never: ${what}`);
};
const heard = () => { try { return fs.readFileSync(HEARD, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
const data = () => JSON.parse(fs.readFileSync(file, 'utf8'));
const st = (p = page) => frame(p).locator('body').evaluate(() => window.radar.state());
const shot = async (name, p = page) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await p.waitForTimeout(700); await p.screenshot({ path: path.join(SHOTS, name) }); } };

test.before(async () => {
  fs.rmSync(HEARD, { force: true });
  t = await open({ spaces: [{ name: '📡 Radar', tabs: 1, argv: [process.execPath, STANDIN, HEARD] }] });
  page = t.page;
  agent = t.spaces[0].tabs[0].terminal;
  fs.symlinkSync(PLUGIN, path.join(t.pluginsDir, 'radar'));
  await t.api('/api/plugin/enable', { id: 'radar' });
  file = path.join(t.folder, 'radar', 'radar.json');
  await until(async () => {
    const fg = ((await t.hc.call('terminal.get', { terminal: agent })) || {}).foreground || {};
    return /(^|[\s/])claude(\s|$)/.test([fg.name, ...(fg.argv || [])].join(' '));
  }, 'hc sees the stand-in agent', 20000);
});
test.after(async () => { if (t) await t.stop(); fs.rmSync(HEARD, { force: true }); });

test('the plugin is found whole and its commands are listed', async () => {
  const found = (await t.get('/api/plugins')).plugins.find((p) => p.id === 'radar');
  assert.deepStrictEqual([found.status, found.error], ['enabled', null]);
  const listed = (await cli('plugins')).out;
  assert.match(listed, /^radar {2}enabled {2}Radar 0\.1\.0/m);
  assert.match(listed, /aimeros radar focus <slice \| none>/);
  assert.match(listed, /aimeros radar notify <id \| -> "<what happened>" \[--kind new\|up\|changed\|closed\|waiting\] \[--ref <url>\]/);
  assert.match((await cli('plugins', 'skill', 'radar')).out, /Never edit the `\.json` with your file tools/);
});

test('the agent builds a radar by command, and the pane draws it', async () => {
  if (PILOT) fs.cpSync(PILOT, path.join(t.folder, 'radar'), { recursive: true });
  else {
    await radar('area', 'add', 'personal', '#0f8466', 'Personal');
    await radar('area', 'add', 'work', '#2c5fc7', 'Work');
    for (const [a, e, n] of [['personal', '🧒', 'filho'], ['personal', '🩺', 'saude'], ['personal', '💸', 'contas'], ['work', '🧭', 'planning'], ['work', '👀', 'reviews'], ['work', '🤖', 'devbot']]) await radar('slice', 'add', a, e, n);
    const add = (title, ...rest) => radar('add', title, ...rest);
    await add('Water bill: ask for a review', '--slice', 'contas', '--ring', 'today', '--icon', '💧', '--weight', '5', '--due', '2031-01-05', '--next', 'Send the request on the site', '--sub', 'December came three times higher.',
      '--action', 'Send the request::Send the review request for the water bill on the site, with the bill attached.', '--action', 'Remind me tomorrow::Remind me about the water bill tomorrow at 9.',
      '--note', '## Request\\n- [ ] attach the bill\\n- [x] find the meter reading\\n\\n> Dear team, I ask for a review of the December bill.');
    await add('Pay the therapist', '--slice', 'contas', '--ring', 'today', '--icon', '💳', '--weight', '4');
    await add('Car tax', '--slice', 'contas', '--ring', 'week', '--icon', '🚗', '--weight', '3');
    await add('Insurance renewal', '--slice', 'contas', '--ring', 'later', '--icon', '🛡️', '--weight', '2');
    await add('Refund from the airline', '--slice', 'contas', '--ring', 'waiting', '--icon', '✈️', '--weight', '2');
    await add('Blood test on Tuesday', '--slice', 'saude', '--ring', 'now', '--icon', '🩸', '--weight', '5');
    await add('Book the dentist', '--slice', 'saude', '--ring', 'week', '--icon', '🦷', '--weight', '2');
    await add('School meeting', '--slice', 'filho', '--ring', 'week', '--icon', '🏫', '--weight', '3');
    await add('Security reports have no owner', '--slice', 'devbot', '--ring', 'today', '--icon', '🚨', '--weight', '5', '--new', '--source', 'github', '--ref', 'https://github.com/acme/devbot/issues/135');
    await add('Review the retry PR', '--slice', 'reviews', '--ring', 'today', '--icon', '👀', '--weight', '3');
    await add('Open house slide', '--slice', 'planning', '--ring', 'week', '--icon', '🖼️', '--weight', '3', '--new', '--source', 'slack');
    await add('Quarter goals', '--slice', 'planning', '--ring', 'later', '--icon', '🎯', '--weight', '2');
  }
  const out = await radar('open');
  const paneId = out.split('\n').pop();
  await page.waitForSelector(`${PANE}[data-pane="${paneId}"] iframe`);
  const n = data().items.length;
  await until(async () => (await frame().locator('#blips .blip').count()) === n, 'every item is a blip on the dial');
  await until(async () => (await frame().locator('#seg button').count()) === data().areas.length + 1, 'one button per area, and All');
  assert.ok((await frame().locator('#strips .strip').count()) > 0, 'the list has today\'s items');
  await shot('01-desktop.png');
  if (SHOTS) {   // wide enough for the map and the list side by side
    const wide = await t.newPage({ viewport: { width: 2300, height: 1150 } });
    const wf = wide.frameLocator(`${PANE} iframe`);
    await until(async () => (await wf.locator('#blips .blip').count()) === n, 'the dial on a wide screen', 20000);
    await shot('09-wide.png', wide);
    await wf.locator('#strips .strip').first().click();
    await shot('10-wide-item.png', wide);
    await wide.close();
  }
  assert.deepStrictEqual(t.errors, []);
});

test('a click opens an item: its note, its suggestions; a suggestion is two taps to the agent', async function () {
  if (PILOT) return;
  await pointerIn(page, frame().locator('#strips .strip').first());
  await frame().locator('#strips .strip', { hasText: 'Water bill' }).click();
  await until(async () => (await st()).sel === 'water-bill-ask-for-a-review', 'the item is open');
  const det = frame().locator('#detail');
  assert.match(await det.innerText(), /Dear team, I ask for a review of the December bill\./);
  assert.strictEqual(await det.locator('.md input[type=checkbox]').count(), 2);
  await shot('02-item.png');
  // first tap: the message is in the box, nothing is sent
  await det.locator('.sug button', { hasText: 'Send the request' }).click();
  await until(async () => (await det.locator('#askin').inputValue()) === 'Send the review request for the water bill on the site, with the bill attached.', 'the message is in the box');
  assert.deepStrictEqual(heard(), []);
  await det.locator('#askin').fill('Send the review request, and copy me.');
  await shot('03-armed.png');
  await det.locator('#askform button').click();
  await until(() => heard().length === 1, 'the agent was told');
  assert.strictEqual(heard()[0], '📡 Radar · 💧 Water bill: ask for a review [water-bill-ask-for-a-review]: Send the review request, and copy me.   (the item: aimeros radar show water-bill-ask-for-a-review)');
  await until(async () => /Sent to Claude Code/.test(await frame().locator('#echo').textContent()), 'the pane says it went');
  await until(async () => (await det.locator('.sug button.sent').count()) === 1, 'the suggestion is marked sent');
});

test('the pane changes the file through the backend: a tick, a note, later, done and undo', async () => {
  if (PILOT) return;
  const det = frame().locator('#detail'), id = 'water-bill-ask-for-a-review', note = path.join(t.folder, 'radar', 'notes', `${id}.md`);
  await det.locator('.md input[type=checkbox]').first().click();
  await until(() => /- \[x\] attach the bill/.test(fs.readFileSync(note, 'utf8')), 'the tick is in the note\'s file');
  await det.locator('[data-act="editnote"]').click();
  await det.locator('#notein').fill('rewritten in the pane');
  await det.locator('[data-act="savenote"]').click();
  await until(() => fs.readFileSync(note, 'utf8') === 'rewritten in the pane\n', 'the note is saved');
  await det.locator('[data-act="later"]').click();
  await until(() => data().items.find((i) => i.id === id).ring === 'week', 'the item is on the next ring');
  await det.locator('[data-act="done"]').click();
  await until(() => data().done.some((i) => i.id === id), 'the item is done');
  await until(async () => (await frame().locator(`#blips .blip[data-id="${id}"]`).count()) === 0, 'its blip is gone');
  await frame().locator('#toast [data-act="undo"]').click();
  await until(() => data().items.some((i) => i.id === id), 'undo brings it back');
});

test('the agent drives: focus, select, lens; and reads back what the user sees', async () => {
  if (PILOT) return;
  assert.match(await radar('focus', 'contas'), /the pane opens personal\/contas 💸/);
  await until(async () => (await st()).theme === 'personal/contas', 'the slice is open');
  assert.match(await frame().locator('#crumb').innerText(), /contas/);
  await shot('04-slice.png');
  await radar('select', 'car-tax');
  await until(async () => (await st()).sel === 'car-tax', 'the item is open');
  await until(async () => /Slice: personal\/contas[\s\S]*Open item: car-tax {2}🚗 Car tax/.test(await radar('where')), 'where says what is on screen');
  await radar('focus', 'none'); await radar('select', 'none'); await radar('lens', 'week'); await radar('scope', 'work');
  await until(async () => { const s = await st(); return s.theme === null && s.sel === null && s.lens === 'week' && s.scope === 'work'; }, 'the pane followed');
  await radar('scope', 'all'); await radar('lens', 'today');
});

test('what the agent changes shows in the open pane: a new item, a new slice and area, a note edited by hand', async () => {
  if (PILOT) return;
  await radar('area', 'add', 'study', '#aa55cc', 'Study');
  await radar('slice', 'add', 'study', '📚', 'course');
  await radar('add', 'Finish chapter 3', '--slice', 'course', '--ring', 'today', '--icon', '📖', '--new');
  await until(async () => (await frame().locator('#blips .blip[data-id="finish-chapter-3"]').count()) === 1, 'the new item is on the dial');
  await until(async () => (await frame().locator('#seg button').count()) === 4, 'the third area has its button');
  assert.match(await frame().locator('#selma').innerText(), /3 new/);
  const p = (await radar('note', 'car-tax')).split('\n')[0];
  await radar('select', 'car-tax');
  fs.writeFileSync(p, 'written by the agent, by hand\n');
  await until(async () => /written by the agent, by hand/.test(await frame().locator('#detail').innerText()), 'the note shows as its file changes');
  await shot('05-three-areas.png');
  await radar('select', 'none');
});

test('keys: the next slice is always clockwise, through every area', async () => {
  if (PILOT) return;
  await frame().locator('#scope').click({ position: { x: 5, y: 5 } });
  const seen = [];
  for (let i = 0; i < 7; i++) { await page.keyboard.press(']'); seen.push((await st()).theme); }
  assert.deepStrictEqual(seen, ['personal/filho', 'personal/saude', 'personal/contas', 'work/planning', 'work/reviews', 'work/devbot', 'study/course']);
  await page.keyboard.press(']');
  assert.strictEqual((await st()).theme, 'personal/filho', 'and round again');
  await page.keyboard.press('Escape');
});

// A real PNG of one colour, w × h: wide ones show whether the note holds a picture to its column.
const png = (w, h) => {
  const chunk = (type, body) => { const b = Buffer.concat([Buffer.from(type), body]), len = Buffer.alloc(4), crc = Buffer.alloc(4); len.writeUInt32BE(body.length); crc.writeUInt32BE(zlib.crc32(b)); return Buffer.concat([len, b, crc]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;   // 8 bits, RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, Buffer.from([44, 95, 199]))]);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(h).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
};
// The pictures of the open item's note, once each one has answered: what loaded, how wide it is drawn, how wide the note is.
const pics = async (f) => {
  const md = f.locator('#detail .md');
  // a picture is asked for as it comes near (loading="lazy"), and the note is drawn again as its file changes
  await until(() => md.evaluate((el) => { const all = [...el.querySelectorAll('img.pic')], left = all.filter((i) => !i.complete); if (left[0]) left[0].scrollIntoView({ block: 'center' }); return all.length > 0 && !left.length; }), 'every picture of the note answered');
  return md.evaluate((el) => {
    const cs = getComputedStyle(el), left = el.getBoundingClientRect().left + parseFloat(cs.paddingLeft), col = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), body = el.closest('.body');
    return { col, over: body.scrollWidth - body.clientWidth, page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      imgs: [...el.querySelectorAll('img')].map((i) => { const r = i.getBoundingClientRect(); return { alt: i.alt, src: i.getAttribute('src'), natural: i.naturalWidth, w: r.width, h: r.height, left: r.left - left, right: r.right - left }; }) };
  });
};
const fits = (v, where) => {
  for (const i of v.imgs) {
    assert.ok(i.natural > 0, `${i.alt} loaded ${where}`);
    assert.ok(i.w > 0 && i.h > 0 && i.left >= -0.5 && i.right <= v.col + 0.5, `${i.alt} stays in the note's column ${where}: ${JSON.stringify(i)} in ${v.col}px`);
  }
  assert.ok(v.over <= 0 && v.page <= 0, `nothing scrolls sideways ${where} (${v.over}px, ${v.page}px over)`);
};

test('a note shows the pictures beside it, held to its column; a picture from elsewhere is not asked for', async () => {
  if (PILOT) return;
  const id = 'school-trip-board', notes = path.join(t.folder, 'radar', 'notes'), note = path.join(notes, `${id}.md`);
  const text = ['## The board', '![the board](board.png)', '- [ ] call the school', '- [x] pay the trip', '', 'A small one: ![a dot](img/a%20dot.png)', '', '![the plan](../../shots/plan.png)', '', '![far away](https://example.com/far.png) and ![inline](data:image/png;base64,AAAA)', '- [ ] pack the bag'];
  fs.mkdirSync(path.join(notes, 'img'), { recursive: true });
  fs.mkdirSync(path.join(t.folder, 'shots'), { recursive: true });
  fs.writeFileSync(path.join(notes, 'board.png'), png(1800, 600));
  fs.writeFileSync(path.join(notes, 'img', 'a dot.png'), png(24, 24));   // a space in a name is written %20
  fs.writeFileSync(path.join(t.folder, 'shots', 'plan.png'), png(2400, 300));
  const asked = [], seen = (r) => asked.push(r.url());
  page.context().on('request', seen);
  await radar('add', 'School trip board', '--slice', 'filho', '--ring', 'today', '--icon', '📋', '--weight', '5', '--note', text.join('\\n'));
  assert.strictEqual(fs.readFileSync(note, 'utf8'), text.join('\n') + '\n');
  await until(async () => (await frame().locator(`#blips .blip[data-id="${id}"]`).count()) === 1, 'the new item is on the dial');
  await radar('select', id);
  await until(async () => (await st()).sel === id, 'the item is open');
  const det = frame().locator('#detail');
  const v = await pics(frame());
  assert.deepStrictEqual(v.imgs.map((i) => [i.alt, i.natural]), [['the board', 1800], ['a dot', 24], ['the plan', 2400]]);
  fits(v, 'on the desk');
  assert.ok(v.imgs[0].w < 1800 && Math.abs(v.imgs[0].w / v.imgs[0].h - 3) < 0.1, 'a wide picture is made smaller, in its own shape');
  assert.ok(Math.abs(v.imgs[1].w - 26) <= 1, `a small one keeps its size (${v.imgs[1].w}px with its border)`);
  // each one comes from the plugin's own route, by the frame's signed address
  for (const i of v.imgs) assert.match(i.src, /^\/v\/[^/]+\/api\/plugins\/radar\/pic\?file=/);
  // a picture from elsewhere is words, and nothing went out for it
  assert.match(await det.locator('.md').innerText(), /far away and inline/);
  assert.deepStrictEqual(asked.filter((u) => /example\.com|^data:/.test(u)), []);
  assert.strictEqual(new Set(asked.filter((u) => /\/api\/plugins\/radar\/pic\?/.test(u))).size, 3);
  await shot('11-picture.png');

  // a tick writes its own line, and the pictures' lines stay as they were
  assert.strictEqual(await det.locator('.md input[type=checkbox]').count(), 3);
  const lines = text.slice();
  await det.locator('.md input[type=checkbox]').nth(2).click();
  lines[10] = '- [x] pack the bag';
  await until(() => fs.readFileSync(note, 'utf8') === lines.join('\n') + '\n', 'the last box is ticked in the file, and only it');
  await det.locator('.md input[type=checkbox]').nth(0).click();
  lines[2] = '- [x] call the school';
  await until(() => fs.readFileSync(note, 'utf8') === lines.join('\n') + '\n', 'the first box is ticked in the file, and only it');
  await until(async () => (await det.locator('.md li.task.done').count()) === 3, 'the pane shows the three ticks');
  fits(await pics(frame()), 'after a tick');

  // Edit shows the markdown as it is written, and saving it keeps the pictures' lines
  await det.locator('[data-act="editnote"]').click();
  assert.strictEqual(await det.locator('#notein').inputValue(), lines.join('\n') + '\n');
  assert.strictEqual(await det.locator('.md img').count(), 0);
  await det.locator('#notein').fill(lines.join('\n') + '\none more line');
  await det.locator('[data-act="savenote"]').click();
  lines.push('one more line');
  await until(() => fs.readFileSync(note, 'utf8') === lines.join('\n') + '\n', 'the note is saved with its pictures\' lines whole');
  const again = await pics(frame());
  assert.strictEqual(again.imgs.length, 3);
  fits(again, 'after an edit');

  // on a phone the same note, in the sheet
  const phone = await t.newPage({ viewport: PHONE });
  await phone.evaluate(() => window.AM.phone('panes'));
  await radar('open');
  await phone.waitForSelector(`${PANE} iframe`);
  const f = phone.frameLocator(`${PANE} iframe`);
  await until(async () => (await f.locator('#blips .blip').count()) === data().items.length, 'the dial is drawn on the phone', 20000);
  await f.locator('body').evaluate((b, id) => window.radar.run(`select ${id}`), id);
  await until(async () => (await f.locator(`#detail.item[data-item="${id}"]`).count()) === 1, 'the item opens as a sheet');
  assert.strictEqual(await f.locator('#detail').evaluate((el) => getComputedStyle(el).position), 'fixed');
  const pv = await pics(f);
  assert.deepStrictEqual(pv.imgs.map((i) => [i.alt, i.natural]), [['the board', 1800], ['a dot', 24], ['the plan', 2400]]);
  fits(pv, 'on a phone');
  assert.ok(pv.col < PHONE.width && pv.imgs[2].w <= pv.col, `the widest one is as wide as the sheet's note, ${pv.col}px, and no wider (${pv.imgs[2].w}px)`);
  await shot('12-phone-picture.png', phone);
  // a tick under the pictures leaves the note where the user had scrolled it: drawn again, each picture has its room at once
  const top = () => f.locator('#detail .body').evaluate((el) => el.scrollTop);
  await f.locator('#detail .md input[type=checkbox]').nth(2).scrollIntoViewIfNeeded();
  const was = await top();
  assert.ok(was > 100, `the sheet is scrolled past the first picture (${was}px)`);
  await f.locator('#detail .md input[type=checkbox]').nth(2).click();
  lines[10] = '- [ ] pack the bag';
  await until(() => fs.readFileSync(note, 'utf8') === lines.join('\n') + '\n', 'the box is cleared in the file');
  await until(async () => (await f.locator('#detail .md li.task.done').count()) === 2, 'and in the sheet');
  assert.ok(Math.abs((await top()) - was) <= 2, `the note stayed where it was (${was}px, now ${await top()}px)`);
  await phone.waitForTimeout(400);
  assert.ok(Math.abs((await top()) - was) <= 2, `and stays there (${was}px, now ${await top()}px)`);
  await phone.close();
  page.context().off('request', seen);
  await radar('select', 'none');
  await until(async () => (await st()).sel === null, 'the item is closed');
  assert.deepStrictEqual(t.errors, []);
});

// A real PDF of one empty page.
const pdfFile = () => {
  const objs = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 120]>>'], at = [];
  let out = '%PDF-1.4\n';
  objs.forEach((o, n) => { at.push(out.length); out += `${n + 1} 0 obj\n${o}\nendobj\n`; });
  return `${out}xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${out.length}\n%%EOF\n`;
};
// Opens an item in a pane's frame, once the frame knows it.
const openItem = (f, id) => until(async () => { await f.locator('body').evaluate((b, id) => window.radar.run(`select ${id}`), id); return (await f.locator(`#detail.item[data-item="${id}"]`).count()) === 1; }, `${id} is open`);
// The files the open item's note attaches, as they are drawn.
const atts = (f) => f.locator('#detail .md').evaluate((el) => {
  const cs = getComputedStyle(el), left = el.getBoundingClientRect().left + parseFloat(cs.paddingLeft), col = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), body = el.closest('.body');
  return { col, over: body.scrollWidth - body.clientWidth, page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    atts: [...el.querySelectorAll('.att')].map((b) => { const r = b.getBoundingClientRect(); return { tag: b.tagName, label: b.querySelector('span').textContent, kind: b.querySelector('i').textContent, href: b.dataset.att, bad: b.classList.contains('bad'), h: r.height, left: r.left - left, right: r.right - left }; }) };
});
const reach = (v, where) => {
  for (const a of v.atts) assert.ok(a.h >= 36 && a.left >= -0.5 && a.right <= v.col + 0.5, `${a.label} is 36px tall at least and in the note's column ${where}: ${JSON.stringify(a)} in ${v.col}px`);
  assert.ok(v.over <= 0 && v.page <= 0, `nothing scrolls sideways ${where} (${v.over}px, ${v.page}px over)`);
};

test('a note attaches a file: a tap opens it in a pane beside the radar; one from outside, or one that is gone, is refused in words', async () => {
  if (PILOT) return;
  const id = 'blood-tests-pick-a-lab', notes = path.join(t.folder, 'radar', 'notes'), note = path.join(notes, `${id}.md`);
  const pdf = path.join(t.folder, 'requests', '20311225 - Dr Rui - Blood test request (1).pdf'), list = path.join(notes, 'list.txt'), outside = path.join(t.folder, '..', 'outside.pdf');
  const text = ['## Requests', '- [Blood test request (PDF)](../../requests/20311225%20-%20Dr%20Rui%20-%20Blood%20test%20request%20(1).pdf)', '- [ ] book the collection', '',
    'The list is [here](list.txt), and the lab books [on its site](https://lab.example/book).', '',
    '- [not ours](../../../outside.pdf)', '- [gone](gone.pdf)', '- [a script](javascript:alert(1)), [a disk](file:///etc/passwd), [a page](data:text/html,x)', '- [x] ask the doctor', '', 'Written as `[a label](a/path.pdf)`.'];
  fs.mkdirSync(path.dirname(pdf), { recursive: true });
  fs.writeFileSync(pdf, pdfFile());
  fs.writeFileSync(outside, pdfFile());
  await radar('add', 'Blood tests: pick a lab', '--slice', 'filho', '--ring', 'today', '--icon', '🩸', '--weight', '5', '--note', text.join('\\n'));
  fs.writeFileSync(list, 'iron\nvitamin D\n');
  assert.strictEqual(fs.readFileSync(note, 'utf8'), text.join('\n') + '\n');
  const panes = () => t.get(`/api/pane/list?terminal=${agent}`);
  const mine = (await panes()).active, before = (await panes()).panes.length;
  const back = async () => { await radar('open'); await page.waitForSelector(`${PANE}[data-pane="${mine}"] iframe`); await openItem(frame(), id); };
  await openItem(frame(), id);
  const det = frame().locator('#detail');

  // a path beside the note is a button with the file's kind on it, in a list and in a line of text
  const v = await atts(frame());
  assert.deepStrictEqual(v.atts.map((a) => [a.tag, a.kind, a.label, a.href, a.bad]), [
    ['BUTTON', 'pdf', 'Blood test request (PDF)', '../../requests/20311225%20-%20Dr%20Rui%20-%20Blood%20test%20request%20(1).pdf', false],
    ['BUTTON', 'txt', 'here', 'list.txt', false], ['BUTTON', 'pdf', 'not ours', '../../../outside.pdf', false], ['BUTTON', 'pdf', 'gone', 'gone.pdf', false]]);
  reach(v, 'on the desk');
  assert.strictEqual(await det.locator('.md .att').first().getAttribute('title'), 'Open 20311225 - Dr Rui - Blood test request (1).pdf in a pane');
  // a web address is a link as before; any other kind of address stays the text it was written, and code is not drawn
  assert.deepStrictEqual(await det.locator('.md a').evaluateAll((all) => all.map((a) => [a.textContent, a.getAttribute('href'), a.target])), [['on its site', 'https://lab.example/book', '_blank']]);
  assert.match(await det.locator('.md').innerText(), /\[a script\]\(javascript:alert\(1\)\), \[a disk\]\(file:\/\/\/etc\/passwd\), \[a page\]\(data:text\/html,x\)/);
  assert.strictEqual(await det.locator('.md code').innerText(), '[a label](a/path.pdf)');
  assert.strictEqual(await det.locator('.md').evaluate((el) => [...el.querySelectorAll('*')].filter((n) => [...n.attributes].some((x) => /^\s*(javascript|file|data):/i.test(x.value))).length), 0);
  await shot('13-attached.png');

  // a tap opens the file as the app opens any file: a pane of this space, on that very path, in front
  await det.locator('.md .att', { hasText: 'Blood test request' }).click();
  await until(async () => (await panes()).panes.some((p) => p.path === pdf), 'a pane is open on the request');
  let now = await panes();
  const shown = now.panes.find((p) => p.path === pdf);
  assert.deepStrictEqual([shown.kind, shown.title, now.active, now.panes.length], ['pdf', path.basename(pdf), shown.id, before + 1]);
  await page.waitForSelector(`#view .pane.on[data-pane="${shown.id}"]`);
  await shot('14-attached-open.png');
  await back();
  assert.deepStrictEqual((await atts(frame())).atts.map((a) => a.bad), [false, false, false, false]);

  // a file outside the radar's folder and the space's is not opened, and the pane says why, under it; so does one that is gone
  await det.locator('.md .att', { hasText: 'not ours' }).click();
  await until(async () => (await det.locator('.md .attwhy').count()) === 1, 'the pane says why');
  assert.match(await det.locator('.md .attwhy').innerText(), /^\.\.\/\.\.\/\.\.\/outside\.pdf is outside: an attached file stays in the radar's folder or in the space's folder$/);
  await det.locator('.md .att', { hasText: 'gone' }).click();
  await until(async () => (await det.locator('.md .attwhy').count()) === 2, 'the pane says the other is gone');
  assert.match(await det.locator('.md .attwhy').nth(1).innerText(), /^gone\.pdf is not there$/);
  const said = await atts(frame());
  assert.deepStrictEqual(said.atts.map((a) => a.bad), [false, false, true, true]);
  reach(said, 'with what went wrong said');
  now = await panes();
  assert.deepStrictEqual([now.active, now.panes.length, now.panes.some((p) => p.path === outside)], [mine, before + 1, false]);
  await shot('15-attached-refused.png');
  // the file comes: the next tap opens it and the words go
  fs.writeFileSync(path.join(notes, 'gone.pdf'), pdfFile());
  await det.locator('.md .att', { hasText: 'gone' }).click();
  await until(async () => (await panes()).panes.some((p) => p.path === path.join(notes, 'gone.pdf')), 'the file that came is open');
  await back();
  assert.deepStrictEqual((await atts(frame())).atts.map((a) => a.bad), [false, false, true, false]);
  // one in a line of text, of another kind
  await det.locator('.md .att', { hasText: 'here' }).click();
  await until(async () => (await panes()).panes.some((p) => p.path === list), 'the list is open');
  await back();

  // a tick and an edit leave the files' lines as they were written
  const lines = text.slice();
  await det.locator('.md input[type=checkbox]').first().click();
  lines[2] = '- [x] book the collection';
  await until(() => fs.readFileSync(note, 'utf8') === lines.join('\n') + '\n', 'the box is ticked in the file, and only it');
  await det.locator('[data-act="editnote"]').click();
  assert.strictEqual(await det.locator('#notein').inputValue(), lines.join('\n') + '\n');
  await det.locator('#notein').fill(lines.join('\n') + '\none more line');
  await det.locator('[data-act="savenote"]').click();
  lines.push('one more line');
  await until(() => fs.readFileSync(note, 'utf8') === lines.join('\n') + '\n', 'the note is saved with its files\' lines whole');
  await until(async () => (await det.locator('.md .att').count()) === 4, 'and drawn again');

  // on a phone, and on the narrowest one: each is a target for a finger, in the sheet's width; a tap opens the file
  for (const vp of [PHONE, { width: 360, height: 740 }]) {
    const where = `at ${vp.width}px`, phone = await t.newPage({ viewport: vp });
    await phone.evaluate(() => window.AM.phone('panes'));
    await radar('open');
    await phone.waitForSelector(`${PANE} iframe`);
    const f = phone.frameLocator(`${PANE} iframe`);
    await until(async () => (await f.locator('#blips .blip').count()) === data().items.length, `the dial is drawn ${where}`, 20000);
    await openItem(f, id);
    const pv = await atts(f);
    assert.strictEqual(pv.atts.length, 4);
    assert.ok(pv.col < vp.width, `the note is as wide as the sheet ${where} (${pv.col}px)`);
    reach(pv, where);
    await f.locator('#detail .md .att', { hasText: 'not ours' }).scrollIntoViewIfNeeded();
    await f.locator('#detail .md .att', { hasText: 'not ours' }).click();
    await until(async () => /is outside/.test(await f.locator('#detail .md .attwhy').innerText()), `the refusal is said ${where}`);
    reach(await atts(f), `${where}, with the refusal`);
    await shot(`16-attached-${vp.width}.png`, phone);
    assert.strictEqual((await panes()).active, mine);
    await f.locator('#detail .md .att', { hasText: 'Blood test request' }).scrollIntoViewIfNeeded();
    await f.locator('#detail .md .att', { hasText: 'Blood test request' }).click();
    await until(async () => (await panes()).active === shown.id, `the request is in front ${where}`);
    await phone.close();
  }
  now = await panes();
  assert.strictEqual(now.panes.length, before + 3);
  for (const p of now.panes) if (p.id !== mine) assert.strictEqual((await cli('pane', 'close', p.id)).code, 0);
  await radar('open');
  await page.waitForSelector(`${PANE}[data-pane="${mine}"] iframe`);
  await until(async () => { await frame().locator('body').evaluate(() => window.radar.run('select none')); return (await st()).sel === null; }, 'the item is closed');
  // each refusal is a request the browser names in its console, and nothing else is there
  const refusals = t.errors.splice(0);
  assert.deepStrictEqual([refusals.length, refusals.filter((e) => !/the server responded with a status of 40[34] /.test(e))], [4, []]);
});

// The lighter list as it is drawn: its label, its rows, and where its box and the item's sit.
const lighter = (f) => f.locator('body').evaluate(() => {
  const q = (s) => document.querySelector(s), box = (el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; };
  const part = (b) => ({ id: b.dataset.id, n: +b.querySelector('.n').textContent, icon: b.querySelector('.em').textContent, title: b.querySelector('.tx b').textContent, when: b.querySelector('.wh').textContent,
    made: [b.tagName, b.className.replace(' sel', ''), ...[...b.children].map((c) => c.className)].join(' '), ...box(b) });
  const dock = q('#dock'), pin = q('.pin');
  return { label: dock.querySelector('.lb') ? dock.querySelector('.lb').textContent : null, shown: getComputedStyle(dock).display !== 'none', height: dock.getBoundingClientRect().height,
    top: [...document.querySelectorAll('#strips .strip')].map(part), rows: [...dock.querySelectorAll('.strip')].map(part), other: dock.querySelectorAll('button:not(.strip)').length,
    dock: box(dock), over: dock.scrollHeight - dock.clientHeight, at: dock.scrollTop, detail: box(q('#detail')), dial: box(q('#scope')), pin: pin.scrollHeight - pin.clientHeight,
    win: [innerWidth, innerHeight], page: [document.documentElement.scrollWidth - document.documentElement.clientWidth, document.documentElement.scrollHeight - document.documentElement.clientHeight] };
});

test('what does not fit the top is a list under it: the same rows, with their titles; a tap opens one; a long one scrolls in its own box', async () => {
  if (PILOT) return;
  const items = new Map(data().items.map((i) => [i.id, i])), all = items.size;
  const whole = (v, top, where) => {
    assert.strictEqual(v.top.length, top, `${top} rows on top ${where}`);
    assert.ok(all - top >= 8, `the radar has enough left to list ${where} (${all - top})`);
    assert.deepStrictEqual([v.shown, v.label, v.rows.length, v.other], [true, `Lighter · ${all - top}`, all - top, 0], `the rest is listed under its label, and nothing else is in it ${where}`);
    for (const r of v.rows) {
      assert.deepStrictEqual([r.title, r.icon], [items.get(r.id).title, items.get(r.id).icon], `${r.id} shows its title and its icon ${where}`);
      assert.ok(r.when, `${r.id} says when ${where}`);
      assert.strictEqual(r.made, v.top[0].made, `${r.id} is made as a row of the top list is ${where}`);
    }
    assert.deepStrictEqual([...v.top, ...v.rows].map((r) => r.n), [...Array(all).keys()].map((k) => k + 1), `the rows are numbered on from the top list ${where}`);
    assert.strictEqual(new Set([...v.top, ...v.rows].map((r) => r.id)).size, all, `every item is in one list or the other ${where}`);
  };
  const everything = (f) => f.locator('body').evaluate(() => { window.radar.run('select none'); window.radar.run('focus none'); window.radar.run('scope all'); window.radar.run('lens all'); });

  // beside the chat: the pane is narrow, the page is one column and scrolls as a page does
  await everything(frame());
  await until(async () => (await frame().locator('#dock .strip').count()) === all - 6, 'the rest is listed');
  let v = await lighter(frame());
  whole(v, 6, 'beside the chat');
  assert.deepStrictEqual([v.over, v.page[0]], [0, 0], 'there the list is whole in the page, and nothing scrolls sideways');
  await shot('17-lighter.png');
  const last = v.rows[v.rows.length - 1];
  await frame().locator('#dock .strip').last().click();
  await until(async () => (await st()).sel === last.id, 'a tap on a row opens its item');
  assert.match(await frame().locator('#detail').innerText(), new RegExp(last.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.strictEqual(await frame().locator('#dock .strip.sel').getAttribute('data-id'), last.id);
  await frame().locator('body').evaluate(() => window.radar.run('select none'));

  // a slice with few items: nothing is left, and the section is not there at all
  await frame().locator('body').evaluate(() => window.radar.run('focus personal/saude'));
  await until(async () => (await st()).theme === 'personal/saude', 'the slice is open');
  v = await lighter(frame());
  assert.deepStrictEqual([v.top.length, v.rows.length, v.label, v.shown, v.height], [2, 0, null, false, 0]);
  await everything(frame());

  // a wide window, the list in one column beside the dial: the lighter list scrolls in its own box, and the dial,
  // the top list and the item under it stay where they are
  const wide = await t.newPage({ viewport: { width: 2300, height: 1150 } });
  const wf = wide.frameLocator(`${PANE} iframe`);
  await until(async () => (await wf.locator('#blips .blip').count()) === all, 'the dial on a wide screen', 20000);
  await everything(wf);
  await until(async () => (await wf.locator('#dock .strip').count()) === all - 6, 'the rest is listed on a wide screen');
  v = await lighter(wf);
  whole(v, 6, 'on a wide screen');
  assert.ok(v.win[0] >= 860 && v.dial.right <= v.dock.left, `the list is beside the dial (${JSON.stringify(v.win)})`);
  assert.ok(v.over > 0 && v.pin === 0 && v.page[1] === 0, `the lighter list scrolls in its own box, and nothing else does (${v.over}px, ${v.pin}px, ${v.page[1]}px)`);
  assert.ok(v.detail.bottom <= v.win[1] && v.dock.bottom <= v.detail.top && v.top[5].bottom <= v.dock.top, 'the top list is whole above it and the card is whole under it');
  assert.ok(v.rows[0].bottom <= v.dock.bottom && v.rows[v.rows.length - 1].top >= v.dock.bottom, 'its first row shows, its last one is further down');
  assert.deepStrictEqual([...new Set([...v.top, ...v.rows].map((r) => Math.round(r.right - r.left)))].length, 1, 'the rows of both lists are as wide as each other');
  await shot('18-lighter-wide.png', wide);
  // an item of it opened from elsewhere (the dial, a key, the agent): its row is brought into the box
  await wf.locator('body').evaluate((b, id) => window.radar.run(`select ${id}`), last.id);
  await until(async () => (await wf.locator(`#detail.item[data-item="${last.id}"]`).count()) === 1, 'the item is open on a wide screen');
  v = await lighter(wf);
  const row = v.rows.find((r) => r.id === last.id);
  assert.ok(row.top >= v.dock.top && row.bottom <= v.dock.bottom, `the open item's row is in view (${row.top} to ${row.bottom} in ${v.dock.top} to ${v.dock.bottom})`);
  assert.ok(v.pin === 0 && v.detail.bottom <= v.win[1] && v.detail.bottom - v.detail.top >= 260, 'and the item has its room under the list');
  // the list is drawn again (a row is hovered, the file changes): it stays where the user scrolled it
  await wf.locator('#dock').evaluate((el) => { el.scrollTop = 40; });
  await radar('set', last.id, '--next', 'Drawn again');
  await until(async () => (await wf.locator('#dock .strip.sel .tx span').textContent()) === 'Drawn again', 'the pane drew the change');
  assert.strictEqual((await lighter(wf)).at, 40, 'the list stayed where it was scrolled');
  await shot('19-lighter-wide-item.png', wide);
  await wide.close();

  // on a phone: four on top, the rest under them in the page; the dial is above and the page is no wider
  const phone = await t.newPage({ viewport: PHONE });
  await phone.evaluate(() => window.AM.phone('panes'));
  await radar('open');
  await phone.waitForSelector(`${PANE} iframe`);
  const pf = phone.frameLocator(`${PANE} iframe`);
  await until(async () => (await pf.locator('#blips .blip').count()) === all, 'the dial is drawn on the phone', 20000);
  await everything(pf);
  await until(async () => (await pf.locator('#dock .strip').count()) === all - 4, 'the rest is listed on the phone');
  v = await lighter(pf);
  whole(v, 4, 'on a phone');
  assert.deepStrictEqual([v.over, v.page[0]], [0, 0], 'the list is whole in the page, and nothing scrolls sideways');
  assert.ok(v.dial.top >= 0 && v.dial.bottom <= v.top[0].top && v.top[3].bottom <= v.dock.top, 'the dial is where it was, above both lists');
  for (const r of v.rows) assert.ok(r.left >= 0 && r.right <= v.win[0] && r.bottom - r.top >= 36, `${r.id} is in the page's width, and tall enough for a finger`);
  await pf.locator('#dock').evaluate((el) => el.scrollIntoView({ block: 'end' }));
  await shot('20-lighter-phone.png', phone);
  await pf.locator('#dock .strip').last().click();
  await until(async () => (await pf.locator(`#detail.item[data-item="${last.id}"]`).count()) === 1, 'a tap opens the item as a sheet');
  await pf.locator('body').evaluate(() => window.radar.run('select none'));
  await phone.close();
  await radar('lens', 'today');
  await until(async () => { const s = await st(); return s.lens === 'today' && s.sel === null; }, 'the pane is as it was');
  assert.deepStrictEqual(t.errors, []);
});

// The feed's rows as the page has them: the sentence, what is under it, what can be tapped, and whether it is whole.
const feedRows = (f) => f.locator('#plist').evaluate((plist) => [...plist.querySelectorAll('.strip.fd')].map((r) => {
  const b = r.querySelector('.fo b'), cs = getComputedStyle(b), box = r.getBoundingClientRect();
  return { n: r.dataset.n, id: r.dataset.id || null, tap: r.querySelector('.fo').tagName === 'BUTTON', text: b.textContent, meta: [...r.querySelectorAll('.fm > span')].map((x) => x.textContent),
    link: (r.querySelector('[data-ref]') || { dataset: {} }).dataset.ref || null, keep: !!r.querySelector('[data-act="keep"]'), drop: !!r.querySelector('[data-act="dismiss"]'), clear: !!r.querySelector('[data-clear]'),
    lines: Math.round(b.getBoundingClientRect().height / parseFloat(cs.lineHeight)), cut: b.scrollHeight > b.clientHeight + 1 || b.scrollWidth > b.clientWidth + 1 || cs.webkitLineClamp !== 'none',
    left: box.left, right: box.right, top: box.top, bottom: box.bottom, where: r.closest('#dock') ? 'dock' : 'top', win: innerWidth,
    over: document.documentElement.scrollWidth - document.documentElement.clientWidth };
}));
const LONG = 'The state published the 2031 calendar this morning: plates ending in 4 pay by Friday, and after that date the 3% discount for paying in one go is lost, which on this car is about 140; the slip is already generated and attached to the note.';
const SIX = [
  'A customer pasted a live API key in a support chat on Saturday and nobody has answered yet.',
  LONG,
  'She moved the session, so the payment is due Monday instead of Friday.',
  'Twelve days without an answer from the airline; their own deadline was ten.',
  'The clinic confirmed Thursday at 10:00 by email, so there is nothing left to book.',
  'The morning sweep read 214 Slack messages and 31 emails: nothing else needs you.',
];

test('the New tab is the feed: what the agent did, a sentence each, newest first; a tap opens the item; the user clears as they read', async () => {
  if (PILOT) return;
  const count = async (f = frame()) => (await f.locator('#lens [data-lens="new"] .c').textContent()).trim();
  const rows = (f = frame()) => f.locator('#plist .strip.fd');
  const row = (text, f = frame()) => f.locator('#plist .strip.fd', { hasText: text });
  const unread = () => data().feed.filter((e) => !e.cleared);
  const itemsNow = () => JSON.stringify(data().items);
  // a picture of the pane alone, with the feed brought to its top where the page scrolls
  const paneShot = async (name, p = page) => {
    if (!SHOTS) return;
    fs.mkdirSync(SHOTS, { recursive: true });
    await p.frameLocator(`${PANE} iframe`).locator('#lens').evaluate((el) => { if (innerWidth < 860) el.scrollIntoView({ block: 'start' }); });
    await p.waitForTimeout(500);
    await p.locator(`${PANE} iframe`).screenshot({ path: path.join(SHOTS, name) });
  };

  // the items the tests above added with --new and no sentence were announced in their own words: nothing was silent
  assert.deepStrictEqual(unread().map((e) => [e.item, e.kind, e.text]), [['security-reports-have-no-owner', 'new', 'Security reports have no owner'], ['open-house-slide', 'new', 'Open house slide'], ['finish-chapter-3', 'new', 'Finish chapter 3']]);
  await until(async () => (await count()) === '3', 'the tab counts the notifications');
  assert.match(await radar('clear', 'all'), /cleared 3 notifications/);
  // the pane is on another tab and nobody touches it: it hears of the clearing as of any change
  await until(async () => (await count()) === '0', 'the counter follows a clearing made by command');
  assert.deepStrictEqual([data().items.find((i) => i.id === 'open-house-slide').new, (await st()).lens], [true, 'today'], 'the items are as they were, and so is the pane');
  await frame().locator('#lens [data-lens="new"]').click();
  await until(async () => (await frame().locator('#strips .empty').textContent()) === 'Nothing new.', 'the empty feed is one quiet line');
  assert.deepStrictEqual([await rows().count(), await frame().locator('#hclear').isVisible(), await frame().locator('#lens [data-lens="new"] .nd').count()], [0, false, 0]);
  await paneShot('feed-620-empty.png');
  await radar('lens', 'today');
  await until(async () => (await st()).lens === 'today', 'back on today');

  // six things the agent did on its own, each said as it is done
  await radar('notify', '-', SIX[5]);
  assert.match(await radar('done', 'book-the-dentist', '--say', SIX[4]), /notified {2}n\d+ {2}closed/);
  await radar('notify', 'refund-from-the-airline', SIX[3], '--kind', 'waiting');
  await radar('set', 'pay-the-therapist', '--due', '2031-01-06', '--say', SIX[2]);
  assert.match(await radar('move', 'car-tax', 'today', '--say', SIX[1]), /notified {2}n\d+ {2}up/);
  await radar('add', 'Leaked API key reported on Intercom', '--slice', 'devbot', '--ring', 'now', '--icon', '🔑', '--weight', '5', '--new', '--source', 'intercom', '--ref', 'https://example.com/conversations/88', '--say', SIX[0]);
  assert.deepStrictEqual((await radar('feed')).split('\n').map((l) => l.split('  ')[2]), ['new', 'up', 'changed', 'waiting', 'closed', 'changed']);
  // live: the tab's counter and the header say so while the user looks at today
  await until(async () => (await count()) === '6', 'the counter follows what arrives');
  assert.match(await frame().locator('#selma').textContent(), /6 new\s+from Selma/);
  assert.strictEqual(await frame().locator('#lens [data-lens="new"] .nd').count(), 1);

  await frame().locator('#lens [data-lens="new"]').click();
  await until(async () => (await rows().count()) === 6, 'six rows');
  let v = await feedRows(frame());
  const HM = /^\d\d:\d\d$/;
  assert.deepStrictEqual(v.map((r) => r.text), SIX, 'each row is its sentence, the newest first');
  assert.deepStrictEqual(v.map((r) => [r.id, r.tap]), [['leaked-api-key-reported-on-intercom', true], ['car-tax', true], ['pay-the-therapist', true], ['refund-from-the-airline', true], [null, false], [null, false]], 'a row opens its item; one whose item left, or that has none, opens nothing');
  assert.deepStrictEqual(v.map((r) => r.meta.filter((m) => !HM.test(m))), [['🔑Leaked API key reported on Intercom', 'new'], ['🚗Car tax', 'moved to Today'], ['💳Pay the therapist', 'changed'], ['✈️Refund from the airline', 'wait ran out'], ['🦷Book the dentist', 'closed itself'], ['changed']], 'under it: the item, and the kind in words');
  assert.ok(v.every((r) => r.meta.filter((m) => HM.test(m)).length === 1), 'and the hour, for one of today');
  assert.deepStrictEqual(v.map((r) => [r.link, r.keep, r.drop, r.clear]), [['https://example.com/conversations/88', true, true, true], [null, false, false, true], [null, false, false, true], [null, false, false, true], [null, false, false, true], [null, false, false, true]], 'a link mark where there is a link; Keep and Dismiss on the new one only; an X on each');
  assert.ok(v[1].lines >= 2 && v.every((r) => !r.cut), `a long sentence wraps and none is cut (${v.map((r) => r.lines)})`);
  assert.ok(v.every((r) => r.over === 0 && r.left >= 0 && r.right <= r.win), 'nothing is wider than the pane');
  assert.strictEqual(await frame().locator('#h2').textContent(), 'New from Selma');
  assert.strictEqual(await frame().locator('#hp').textContent(), '6 updates');
  assert.ok(v[0].win > 560 && v[0].win < 700, `this page has the pane beside the chat, about 620 px (${v[0].win})`);
  await paneShot('feed-620.png');
  if (SHOTS) {
    // on a wide screen the list is beside the dial: in one column, and in two where there is room
    for (const [name, viewport] of [['feed-wide.png', { width: 2300, height: 1150 }], ['feed-xwide.png', { width: 3440, height: 1300 }]]) {
      const p = await t.newPage({ viewport }), f = p.frameLocator(`${PANE} iframe`);
      await until(async () => (await f.locator('#blips .blip').count()) === data().items.length, `the dial at ${viewport.width}`, 20000);
      await f.locator('body').evaluate(() => window.radar.run('lens new'));   // (the tabs scroll sideways in a narrow column: not a thing to aim a click at)
      await until(async () => (await rows(f).count()) === 6, `six rows at ${viewport.width}`);
      const w = await feedRows(f);
      assert.ok(w.every((r) => !r.cut && r.over === 0 && r.right <= r.win), `whole at ${viewport.width}`);
      console.log(name, 'pane', w[0].win, 'rows', w.map((r) => `${Math.round(r.right - r.left)}x${Math.round(r.bottom - r.top)}`).join(' '));
      await paneShot(name, p);
      await f.locator('#plist .strip.fd .fo').nth(1).click();
      await until(async () => (await f.locator('#detail.item[data-item="car-tax"]').count()) === 1, `the item opens at ${viewport.width}`);
      await paneShot(name.replace('.png', '-item.png'), p);
      await p.close();
    }
  }

  // a tap on a row opens its item, with its decisions; the notification stays until it is cleared
  await rows().nth(1).locator('.fo').click();
  await until(async () => (await st()).sel === 'car-tax', 'the item of the row is open');
  await until(async () => (await frame().locator('#detail.item[data-item="car-tax"] [data-act="done"]').count()) === 1, 'with its buttons');
  assert.deepStrictEqual([await count(), await rows().nth(1).getAttribute('class')], ['6', 'strip fd sel']);
  // (an earlier test left the sheet tall: closed and opened again it is as a first tap finds it)
  await frame().locator('#detail [data-act="close"]').click();
  await until(async () => (await st()).sel === null, 'the sheet is closed');
  // a row with no item, and one whose item is done, open nothing
  await rows().nth(5).locator('.fo').click();
  await rows().nth(4).locator('.fo').click();
  await frame().locator('#plist').evaluate(() => new Promise((r) => setTimeout(r, 150)));
  assert.strictEqual((await st()).sel, null);
  // the link mark opens the source, and not the item
  await frame().locator('body').evaluate(() => { window.__opened = []; window.open = (u) => { window.__opened.push(u); return null; }; });
  await rows().nth(0).locator('[data-ref]').click();
  await until(async () => (await frame().locator('body').evaluate(() => window.__opened.join())) === 'https://example.com/conversations/88', 'the source is opened');
  assert.strictEqual((await st()).sel, null);
  await rows().nth(1).locator('.fo').click();
  await until(async () => (await frame().locator('#detail.item[data-item="car-tax"]').count()) === 1, 'the item is open again');
  await paneShot('feed-620-item.png');
  await frame().locator('#detail [data-act="close"]').click();
  await until(async () => (await st()).sel === null, 'the sheet is closed');

  // the X clears one: it leaves the list, the file keeps it as cleared, the item is untouched; Undo brings it back
  let items = itemsNow();
  await row(SIX[5]).locator('[data-clear]').click();
  await until(async () => (await rows().count()) === 5 && (await count()) === '5', 'the row is gone and the counter is one less');
  assert.deepStrictEqual([data().feed.find((e) => e.text === SIX[5]).cleared, unread().length, itemsNow() === items], [true, 5, true]);
  await frame().locator('#toast [data-act="undo"]').click();
  await until(async () => (await rows().count()) === 6 && unread().length === 6, 'undo brings it back');
  await row(SIX[5]).locator('[data-clear]').click();
  await until(async () => (await rows().count()) === 5, 'cleared again');
  // clearing the notification of the open item leaves the item open and as it was (the sheet is over the row here)
  await frame().locator('body').evaluate(() => window.radar.run('select car-tax'));
  await until(async () => (await st()).sel === 'car-tax' && (await st()).lens === 'new', 'the item is open, the feed still shows');
  await row(LONG).locator('[data-clear]').dispatchEvent('click');
  await until(async () => (await rows().count()) === 4, 'its row is gone');
  assert.deepStrictEqual([(await st()).sel, itemsNow() === items, data().items.find((i) => i.id === 'car-tax').ring], ['car-tax', true, 'today']);
  await frame().locator('#detail [data-act="close"]').click();
  await until(async () => (await st()).sel === null, 'the sheet is closed');

  // Keep on the row of a new item: it is kept, and its notification is cleared with it; the open item stays
  await row(SIX[0]).locator('[data-act="keep"]').click();
  await until(() => data().items.find((i) => i.id === 'leaked-api-key-reported-on-intercom').new === false, 'the item is kept');
  await until(async () => (await rows().count()) === 3 && unread().every((e) => e.item !== 'leaked-api-key-reported-on-intercom'), 'and its notification is cleared');
  assert.strictEqual((await st()).sel, null, 'a button of the row opens nothing');
  // something new arrives while the user reads the feed, with nothing said: it is there, in the item's own words
  await radar('add', 'Second find', '--slice', 'reviews', '--icon', '🧪', '--new', '--sub', 'Found in the review queue this afternoon.');
  await until(async () => (await rows().count()) === 4, 'the new row arrives by itself');
  v = await feedRows(frame());
  assert.deepStrictEqual([v[0].text, v[0].id, v[0].keep, v[0].meta.filter((m) => !HM.test(m))], ['Found in the review queue this afternoon.', 'second-find', true, ['🧪Second find', 'new']]);
  // Dismiss on its row: the item leaves, and the notification with it
  await rows().nth(0).locator('[data-act="dismiss"]').click();
  await until(() => data().dismissed.some((i) => i.id === 'second-find'), 'the item is dismissed');
  await until(async () => (await rows().count()) === 3 && unread().every((e) => e.item !== 'second-find'), 'and its notification is cleared');
  // a second thing of the same kind about the same item takes the place of the first: one row, the new sentence, on top
  await radar('set', 'pay-the-therapist', '--weight', '5', '--say', 'She asked to be paid today after all.');
  await until(async () => (await feedRows(frame()))[0].text === 'She asked to be paid today after all.', 'the row says the newer thing');
  v = await feedRows(frame());
  assert.deepStrictEqual([v.length, v.filter((r) => r.id === 'pay-the-therapist').length, v.map((r) => r.text).includes(SIX[2])], [3, 1, false]);

  // Clear all: the list is empty, and no item changed
  items = itemsNow();
  await frame().locator('#hclear').click();
  await until(async () => (await rows().count()) === 0 && (await count()) === '0', 'the feed is empty');
  assert.strictEqual(await frame().locator('#strips .empty').textContent(), 'Nothing new.');
  assert.deepStrictEqual([unread().length, itemsNow() === items, await frame().locator('#selma').isVisible()], [0, true, false]);
  await radar('select', 'none'); await radar('lens', 'today');
  await until(async () => { const s = await st(); return s.lens === 'today' && s.sel === null; }, 'the pane is as it was');
  assert.deepStrictEqual(t.errors, []);
});

test('the feed on a phone: the sentence whole in the page\'s width, a tap opens the item as a sheet', async () => {
  if (PILOT) return;
  for (const [n, text] of ['A short one, about the airline.', LONG, 'Thing three.', 'Thing four.', 'Thing five.'].entries()) await radar('notify', ['refund-from-the-airline', 'car-tax', 'school-meeting', 'quarter-goals', '-'][n], text, '--kind', ['waiting', 'up', 'changed', 'changed', 'changed'][n]);
  await radar('add', 'Third find', '--slice', 'reviews', '--icon', '🧪', '--new', '--ref', 'https://example.com/pull/7', '--say', 'A pull request of yours has had two approvals since Monday and is not merged.');
  const phone = await t.newPage({ viewport: PHONE });
  await phone.evaluate(() => window.AM.phone('panes'));
  await radar('open');
  await phone.waitForSelector(`${PANE} iframe`);
  const f = phone.frameLocator(`${PANE} iframe`);
  await until(async () => (await f.locator('#blips .blip').count()) === data().items.length, 'the dial is drawn on the phone', 20000);
  await f.locator('#lens [data-lens="new"]').click();
  await until(async () => (await f.locator('#plist .strip.fd').count()) === 6, 'six rows on the phone');
  const v = await feedRows(f);
  assert.deepStrictEqual([v.map((r) => r.where).join(), await f.locator('#dock .lb').textContent()], ['top,top,top,top,dock,dock', 'Earlier · 2'], 'four on top, the earlier ones under them');
  assert.ok(v.every((r) => !r.cut && r.over === 0 && r.left >= 0 && r.right <= r.win), `every sentence is whole, in the page's width (${JSON.stringify(v.map((r) => [r.lines, r.cut, r.over]))})`);
  assert.ok(v.find((r) => r.text === LONG).lines >= 4, 'the long one wraps');
  const targets = await f.locator('#plist').evaluate((el) => [...el.querySelectorAll('.fd [data-clear], .fd [data-ref], .fd .fa .mini')].map((b) => Math.round(Math.min(b.getBoundingClientRect().width, b.getBoundingClientRect().height))));
  assert.ok(targets.length === 9 && targets.every((x) => x >= 32), `the X, the link and the two buttons are large enough for a finger (${targets})`);
  await f.locator('#lens').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  if (SHOTS) { await phone.waitForTimeout(500); await phone.screenshot({ path: path.join(SHOTS, 'feed-390.png') }); }
  await f.locator('#plist .strip.fd', { hasText: LONG }).locator('.fo').click();
  await until(async () => (await f.locator('#detail.item[data-item="car-tax"]').count()) === 1, 'a tap opens the item as a sheet');
  if (SHOTS) { await phone.waitForTimeout(500); await phone.screenshot({ path: path.join(SHOTS, 'feed-390-item.png') }); }
  await f.locator('body').evaluate(() => window.radar.run('select none'));
  await f.locator('#plist .strip.fd', { hasText: 'Thing five.' }).locator('[data-clear]').click();
  await until(() => data().feed.filter((e) => !e.cleared).length === 5, 'the X clears on a phone too');
  await f.locator('#hclear').click();
  await until(async () => (await f.locator('#strips .empty').textContent()) === 'Nothing new.', 'Clear all leaves the quiet line');
  await f.locator('#lens').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  if (SHOTS) { await phone.waitForTimeout(500); await phone.screenshot({ path: path.join(SHOTS, 'feed-390-empty.png') }); }
  assert.strictEqual(data().feed.filter((e) => !e.cleared).length, 0);
  await f.locator('body').evaluate(() => window.radar.run('lens today'));
  await phone.close();
  assert.deepStrictEqual(t.errors, []);
});

test('on a phone: no sideways scroll, the item is a sheet, and it is on the same file', async () => {
  const phone = await t.newPage({ viewport: PHONE });
  await phone.evaluate(() => window.AM.phone('panes'));
  await radar('open');
  await phone.waitForSelector(`${PANE} iframe`);
  const f = phone.frameLocator(`${PANE} iframe`);
  await until(async () => (await f.locator('#blips .blip').count()) === data().items.length, 'the dial is drawn on the phone', 20000);
  const over = await f.locator('body').evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(over <= 0, `nothing scrolls sideways (${over}px over)`);
  await shot('06-phone.png', phone);
  await f.locator('#strips .strip').first().click();
  await until(async () => (await f.locator('#detail.item').count()) === 1, 'the item opens as a sheet');
  const pos = await f.locator('#detail').evaluate((el) => getComputedStyle(el).position);
  assert.strictEqual(pos, 'fixed');
  await shot('07-phone-sheet.png', phone);
  // a light theme: the dial follows it
  await t.api('/api/theme', { theme: 'solarized-light' });
  await until(async () => (await frame().locator('body').evaluate((b) => getComputedStyle(b).backgroundColor)) === 'rgb(253, 246, 227)', 'the view took the light theme');
  await shot('08-light.png');
  await phone.close();
  assert.deepStrictEqual(t.errors, []);
});
