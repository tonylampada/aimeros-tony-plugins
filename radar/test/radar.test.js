// The radar's rules and its commands, with no AimerOS: a stand-in ctx, a scratch folder.
//   node --test test/radar.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const R = require('../lib/store');
const B = require('../backend');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-test-'));
const space = path.join(dir, 'space');
fs.mkdirSync(space, { recursive: true });
const file = path.join(space, 'radar', 'radar.json');
const told = [], ran = [];
const ctx = {
  id: 'radar', dir: path.join(__dirname, '..'), dataDir: path.join(dir, 'data'),
  settings: () => ({ agent: 'Selma' }),
  log: { info() {}, warn() {}, error() {} },
  fail: (status, message) => Object.assign(new Error(message), { status }),
  spaceFor: (who) => { if (!who || !(who.terminal || who.space)) throw new Error('no space'); return { id: 's1', name: 'Test', folder: space }; },
  agent: async (who) => (who.terminal === 't1' ? { terminal: 't1', name: 'Claude Code', title: 'Selma', agent: 'claude-code', status: 'idle' } : null),
  tell: async (who, text) => { told.push({ who, text }); return { name: 'Claude Code' }; },
  // the app's command, as the backend runs it: kept, and answered as `aimeros pane open` answers
  exec: async (cmd, args, opts) => { ran.push({ cmd, args, opts }); return ran.answer || { code: 0, stdout: 'p123\n', stderr: '' }; },
  streams: [],
  stream() { const s = { sent: [], closed: false, send(m) { s.sent.push(m); }, onClose() {}, close() { s.closed = true; } }; this.streams.push(s); return s; },
};
fs.mkdirSync(ctx.dataDir, { recursive: true });
const who = { terminal: 't1' };
const cli = async (...args) => { const r = await B.cli(args[0], { args: args.slice(1), cwd: space, who }, ctx); return r; };
const out = async (...args) => (await cli(...args)).out.join('\n');
const fails = async (status, re, ...args) => { await assert.rejects(() => cli(...args), (e) => { assert.strictEqual(e.status, status, e.message); if (re) assert.match(e.message, re); return true; }); };
const data = () => JSON.parse(fs.readFileSync(file, 'utf8'));

// The routes, called the way the server would.
const routes = {};
B.routes({ get: (p, f) => { routes['GET ' + p] = f; }, post: (p, f) => { routes['POST ' + p] = f; } }, ctx);
const get = (p, query) => routes['GET ' + p]({ query });
const post = (p, body, res) => routes['POST ' + p]({ body, res });

test.after(() => { B.dispose(); fs.rmSync(dir, { recursive: true, force: true }); });

test('an empty radar opens and says how to fill it', async () => {
  const r = await cli('open');
  assert.deepStrictEqual(r.open, { view: 'scope', params: { file }, title: 'Radar' });
  assert.match(r.out.join('\n'), /It is empty/);
  await fails(409, /no slice yet/, 'add', 'A thing', '--slice', 'x');
});

test('areas are data: any number, each a colour', async () => {
  await cli('area', 'add', 'work', '#2c5fc7', 'Work');
  await cli('area', 'add', 'personal', '#0f8466');
  await cli('area', 'add', 'study', '#aa55cc', 'Study');
  await fails(400, /colour is #rrggbb/, 'area', 'add', 'x', 'blue');
  await fails(409, /already there/, 'area', 'add', 'work', '#000000');
  assert.deepStrictEqual(data().areas.map((a) => [a.key, a.name, a.color]), [['work', 'Work', '#2c5fc7'], ['personal', 'Personal', '#0f8466'], ['study', 'Study', '#aa55cc']]);
  await cli('area', 'set', 'study', '--color', '#cc8800', '--name', 'Courses');
  assert.strictEqual(data().areas[2].color, '#cc8800');
  await cli('area', 'remove', 'study');
  assert.strictEqual(data().areas.length, 2);
});

test('slices: add, rename, remove with its items going into another', async () => {
  await cli('slice', 'add', 'work', '🤖', 'devbot');
  await cli('slice', 'add', 'personal', '💸', 'contas');
  await cli('slice', 'add', 'personal', '🏠', 'casa');
  await cli('slice', 'add', 'work', '🔧', 'infra');
  await cli('slice', 'add', 'personal', '🔧', 'infra');
  await fails(404, /no area "nope"/, 'slice', 'add', 'nope', '🙂', 'x');
  await fails(409, /already there/, 'slice', 'add', 'work', '🤖', 'devbot');
  await cli('add', 'Sabesp: pedir revisão', '--slice', 'contas', '--ring', 'today', '--icon', '💧', '--weight', '4', '--due', '2031-01-05', '--next', 'Mandar o pedido');
  await cli('add', 'Trocar o filtro', '--slice', 'casa');
  // a name two areas share needs its area
  await fails(409, /say work\/infra or personal\/infra/, 'add', 'Backup', '--slice', 'infra');
  await cli('add', 'Backup', '--slice', 'personal/infra', '--ring', 'later');
  await fails(409, /has 1 item/, 'slice', 'remove', 'casa');
  assert.match(await out('slice', 'remove', 'casa', 'into', 'contas'), /its 1 item went to personal\/contas/);
  assert.deepStrictEqual(data().items.map((i) => i.slice), ['contas', 'contas', 'infra']);
  await cli('slice', 'rename', 'contas', 'bills', '🧾');
  assert.ok(data().items.every((i) => i.slice !== 'contas'));
  assert.deepStrictEqual(data().slices.find((s) => s.name === 'bills'), { area: 'personal', name: 'bills', emoji: '🧾' });
  await cli('slice', 'rename', 'bills', 'contas', '💸');
});

test('items: ids, fields, moves, and a typo is heard', async () => {
  const d = data(), sab = d.items[0];
  assert.strictEqual(sab.id, 'sabesp-pedir-revisao');
  assert.deepStrictEqual([sab.ring, sab.weight, sab.due, sab.icon, sab.area, sab.new], ['today', 4, '2031-01-05', '💧', 'personal', false]);
  await fails(400, /a ring is one of/, 'set', sab.id, '--ring', 'soon');
  await fails(400, /weight is 1 to 5/, 'set', sab.id, '--weight', '9');
  await fails(400, /YYYY-MM-DD/, 'set', sab.id, '--due', 'tomorrow');
  await fails(404, /no item "nope"/, 'done', 'nope');
  await cli('move', sab.id, 'now');
  assert.strictEqual(data().items[0].ring, 'now');
  await cli('move', sab.id, 'work/devbot');
  assert.deepStrictEqual([data().items[0].area, data().items[0].slice], ['work', 'devbot']);
  await cli('move', sab.id, 'contas');
  await cli('set', sab.id, '--name', 'Sabesp: revisão da conta', '--people', 'Ana, Rui', '--stale');
  const i = data().items[0];
  assert.deepStrictEqual([i.title, i.people, i.stale], ['Sabesp: revisão da conta', ['Ana', 'Rui'], true]);
  // the same title twice gets another id
  await cli('add', 'Sabesp: pedir revisão', '--slice', 'contas', '--new', '--source', 'email', '--ref', 'https://mail.example/x');
  const two = data().items.find((x) => x.id === 'sabesp-pedir-revisao-2');
  assert.deepStrictEqual([two.new, two.source.type, two.source.ref], [true, 'email', 'https://mail.example/x']);
  assert.match(await out('list', '--new'), /^sabesp-pedir-revisao-2 .* new /);
  assert.strictEqual((await out('list')).split('\n').length, 4);
  assert.strictEqual((await out('list', '--slice', 'contas', '--ring', 'now')).split('\n').length, 1);
});

test('keep, done, dismiss and restore', async () => {
  await cli('keep', 'sabesp-pedir-revisao-2');
  assert.strictEqual(data().items.find((x) => x.id === 'sabesp-pedir-revisao-2').new, false);
  await cli('dismiss', 'sabesp-pedir-revisao-2');
  await cli('done', 'trocar-o-filtro');
  assert.deepStrictEqual([data().items.length, data().done.length, data().dismissed.length], [2, 1, 1]);
  assert.match(await out('list', '--done'), /trocar-o-filtro/);
  await cli('restore', 'trocar-o-filtro');
  assert.deepStrictEqual([data().items.length, data().done.length], [3, 0]);
  // an id that was dismissed is not given out again
  await cli('add', 'Sabesp: pedir revisão', '--slice', 'contas');
  assert.ok(data().items.some((x) => x.id === 'sabesp-pedir-revisao-3'));
  await cli('dismiss', 'sabesp-pedir-revisao-3');
});

test('a note is a markdown file beside the radar, written by command or by hand', async () => {
  const id = 'sabesp-pedir-revisao';
  assert.match(await out('note', id, '## Pedido\\n- [ ] anexar a conta\\n\\n> Prezados, peço a revisão.'), /wrote .*notes\/sabesp-pedir-revisao\.md/);
  const p = path.join(space, 'radar', 'notes', `${id}.md`);
  assert.strictEqual(fs.readFileSync(p, 'utf8'), '## Pedido\n- [ ] anexar a conta\n\n> Prezados, peço a revisão.\n');
  assert.strictEqual(data().items[0].note, 'notes/sabesp-pedir-revisao.md');
  assert.match(await out('show', id), /note: .*sabesp-pedir-revisao\.md\n\n## Pedido/);
  // with no text it prints the file, to edit by hand
  assert.strictEqual((await out('note', 'backup')).split('\n')[0], path.join(space, 'radar', 'notes', 'backup.md'));
  fs.writeFileSync(path.join(space, 'radar', 'notes', 'backup.md'), 'by hand\n');
  assert.strictEqual((await get('/radar', { file })).items.find((i) => i.id === 'backup').body, 'by hand\n');
  // point at a file that is already there, anywhere in the space; not outside it
  fs.mkdirSync(path.join(space, 'page'), { recursive: true });
  fs.writeFileSync(path.join(space, 'page', 'eod.md'), '# EOD\nready to paste\n');
  await cli('note', 'backup', '--from', 'page/eod.md');
  assert.strictEqual(data().items.find((i) => i.id === 'backup').note, '../page/eod.md');
  assert.match((await get('/radar', { file, space: 's1' })).items.find((i) => i.id === 'backup').body, /ready to paste/);
  fs.writeFileSync(path.join(dir, 'secret.md'), 'no');
  await fails(403, /stays in the radar's folder/, 'note', 'backup', '--from', path.join(dir, 'secret.md'));
  await cli('note', id, '--clear');
  assert.strictEqual(fs.readFileSync(p, 'utf8'), '');
});

test('a picture in a note is served from beside the note, and nothing else is', async () => {
  // the smallest PNG there is: one pixel
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const notes = path.join(space, 'radar', 'notes'), d = data(), by = (id) => d.items.find((i) => i.id === id);
  const sab = by('sabesp-pedir-revisao'), bak = by('backup'), bare = by('trocar-o-filtro');
  assert.deepStrictEqual([sab.note, bak.note, bare.note], ['notes/sabesp-pedir-revisao.md', '../page/eod.md', '']);
  fs.writeFileSync(path.join(notes, 'board.png'), png);
  fs.mkdirSync(path.join(notes, 'img'), { recursive: true });
  fs.writeFileSync(path.join(notes, 'img', 'Photo.JPEG'), 'jpeg');
  fs.writeFileSync(path.join(space, 'radar', 'map.webp'), 'webp');
  fs.writeFileSync(path.join(space, 'page', 'shot.gif'), 'gif');
  fs.writeFileSync(path.join(space, 'loose.jpg'), 'jpg');
  fs.writeFileSync(path.join(dir, 'outside.png'), png);
  // the rule: the path is read from the note's folder, and the name says what kind it is
  assert.deepStrictEqual(R.picFile(file, sab, 'board.png', null), { path: path.join(notes, 'board.png'), type: 'image/png' });
  assert.deepStrictEqual(R.picFile(file, sab, 'img/Photo.JPEG', null), { path: path.join(notes, 'img', 'Photo.JPEG'), type: 'image/jpeg' });
  assert.deepStrictEqual(R.picFile(file, sab, '../map.webp', null), { path: path.join(space, 'radar', 'map.webp'), type: 'image/webp' });
  // a note elsewhere in the space shows the pictures beside it, and the space's folder is as far as it goes
  assert.deepStrictEqual(R.picFile(file, bak, 'shot.gif', space), { path: path.join(space, 'page', 'shot.gif'), type: 'image/gif' });
  assert.deepStrictEqual(R.picFile(file, sab, '../../loose.jpg', space).type, 'image/jpeg');
  const no = (status, re, ...a) => assert.throws(() => R.picFile(file, ...a), (e) => { assert.strictEqual(e.status, status, e.message); assert.match(e.message, re); return true; });
  no(403, /stays in the radar's folder/, sab, '../../loose.jpg', null);
  no(403, /stays in the radar's folder/, bak, 'shot.gif', null);
  no(403, /stays in the radar's folder/, sab, '../../../outside.png', space);
  no(403, /stays in the radar's folder/, sab, path.join(dir, 'outside.png'), space);
  no(403, /stays in the radar's folder/, sab, '//example.com/x.png', space);
  no(400, /a picture is a \.png/, sab, 'sabesp-pedir-revisao.md', space);
  no(400, /a picture is a \.png/, sab, '../radar.json', space);
  no(400, /a picture is a \.png/, sab, 'board.png.svg', space);
  no(400, /a picture is a \.png/, sab, '', space);
  no(404, /nope\.png is not there/, sab, 'nope.png', space);
  no(404, /has no note/, bare, 'board.png', space);
  fs.mkdirSync(path.join(notes, 'folder.png'));
  no(404, /folder\.png is not a file/, sab, 'folder.png', space);
  fs.writeFileSync(path.join(notes, 'huge.png'), ''); fs.truncateSync(path.join(notes, 'huge.png'), 12 * 1024 * 1024 + 1);
  no(413, /12 MB at most/, sab, 'huge.png', space);

  // the route: the bytes, typed as a picture and as nothing a browser would run
  const pic = async (query) => { const res = { writeHead(status, headers) { res.status = status; res.headers = headers; }, end(body) { res.body = body; } }; const r = await routes['GET /pic']({ query, res }); assert.strictEqual(r, undefined); return res; };
  const ok = await pic({ file, id: sab.id, src: 'board.png' });
  assert.deepStrictEqual([ok.status, ok.headers['content-type'], ok.headers['content-length'], ok.headers['x-content-type-options']], [200, 'image/png', png.length, 'nosniff']);
  assert.match(ok.headers['content-security-policy'], /sandbox/);
  assert.ok(ok.body.equals(png));
  assert.strictEqual((await pic({ file, space: 's1', id: 'backup', src: 'shot.gif' })).headers['content-type'], 'image/gif');
  const refused = async (status, re, query) => { await assert.rejects(() => pic(query), (e) => { assert.strictEqual(e.status, status, e.message); assert.match(e.message, re); return true; }); };
  await refused(403, /stays in the radar's folder/, { file, id: 'backup', src: 'shot.gif' });
  await refused(403, /stays in the radar's folder/, { file, space: 's1', id: sab.id, src: '../../../outside.png' });
  await refused(400, /a picture is a \.png/, { file, space: 's1', id: sab.id, src: '../radar.json' });
  await refused(404, /not there/, { file, id: sab.id, src: 'gone.png' });
  await refused(404, /has no note/, { file, id: bare.id, src: 'board.png' });
  await refused(404, /no such item/, { file, id: 'nope', src: 'board.png' });
  await refused(400, /absolute path to a \.json/, { file: path.join(notes, 'board.png'), id: sab.id, src: 'board.png' });
  for (const f of ['folder.png', 'huge.png']) fs.rmSync(path.join(notes, f), { recursive: true });
  // a path is written as an address is: %20 where the name has a space
  fs.writeFileSync(path.join(notes, 'my board (1).png'), png);
  assert.strictEqual(R.picFile(file, sab, 'my%20board%20(1).png', null).path, path.join(notes, 'my board (1).png'));
  assert.ok((await pic({ file, id: sab.id, src: 'my%20board%20(1).png' })).body.equals(png));
});

test('a note attaches a file beside it: any kind, a path written as an address, and only from inside', async () => {
  const notes = path.join(space, 'radar', 'notes'), d = data(), by = (id) => d.items.find((i) => i.id === id);
  const sab = by('sabesp-pedir-revisao'), bak = by('backup'), bare = by('trocar-o-filtro');
  const pdf = path.join(space, 'docs', 'Pedido de exame (1).pdf'), href = '../../docs/Pedido%20de%20exame%20(1).pdf';
  fs.mkdirSync(path.join(space, 'docs'), { recursive: true });
  fs.writeFileSync(pdf, '%PDF-1.4\n');
  fs.writeFileSync(path.join(notes, 'list.txt'), 'x');
  fs.writeFileSync(path.join(notes, '100%.txt'), 'x');
  fs.writeFileSync(path.join(dir, 'outside.pdf'), 'x');
  assert.strictEqual(R.attFile(file, sab, 'list.txt', null), path.join(notes, 'list.txt'));
  assert.strictEqual(R.attFile(file, sab, href, space), pdf);
  assert.strictEqual(R.attFile(file, sab, '../../docs/Pedido%20de%20exame%20%281%29.pdf', space), pdf);
  assert.strictEqual(R.attFile(file, sab, pdf.replace(/ /g, '%20'), space), pdf);
  assert.strictEqual(R.attFile(file, bak, '../docs/Pedido%20de%20exame%20(1).pdf', space), pdf);
  // a % that is no encoding is the name as it is written
  assert.strictEqual(R.attFile(file, sab, '100%.txt', null), path.join(notes, '100%.txt'));
  const no = (status, re, ...a) => assert.throws(() => R.attFile(file, ...a), (e) => { assert.strictEqual(e.status, status, e.message); assert.match(e.message, re); return true; });
  // outside the radar's folder and the space's: refused whether the file is there or not, however it is written
  no(403, /Pedido de exame \(1\)\.pdf is outside: an attached file stays in the radar's folder or in the space's folder/, sab, href, null);
  no(403, /is outside/, sab, '../../../outside.pdf', space);
  no(403, /is outside/, sab, '..%2F..%2F..%2Foutside.pdf', space);
  no(403, /is outside/, sab, path.join(dir, 'outside.pdf'), space);
  no(403, /is outside/, sab, '/etc/passwd', space);
  no(403, /is outside/, sab, '../../../nope/nope.pdf', space);
  no(403, /is outside/, sab, '../..', space);
  // an address is not a file
  for (const a of ['https://example.com/x.pdf', 'file:///etc/passwd', 'FILE:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', '//example.com/x.pdf', '', undefined, 'a%00b.pdf']) no(400, /a path beside the note, not an address/, sab, a, space);
  no(404, /nope\.pdf is not there/, sab, 'nope.pdf', space);
  no(404, /img is not a file/, sab, 'img', space);
  no(404, /has no note/, bare, 'list.txt', space);

  // the route: the pane sends the link as the note writes it; the file opens in a pane of that space, by the app's own command
  const open = (body) => post('/open', body);
  assert.deepStrictEqual(await open({ file, space: 's1', id: sab.id, href }), { path: pdf, pane: 'p123' });
  assert.strictEqual(ran.length, 1);
  assert.deepStrictEqual(ran[0].args.slice(-5), ['pane', 'open', pdf, '--space', 's1']);
  assert.match(ran[0].opts.env.AIMEROS_URL, /^http:\/\/127\.0\.0\.1:\d+$/);
  const refused = async (status, re, body) => { await assert.rejects(() => open(body), (e) => { assert.strictEqual(e.status, status, e.message); assert.match(e.message, re); return true; }); };
  await refused(403, /is outside/, { file, space: 's1', id: sab.id, href: '../../../outside.pdf' });
  await refused(400, /not an address/, { file, space: 's1', id: sab.id, href: 'file:///etc/passwd' });
  await refused(404, /is not there/, { file, space: 's1', id: sab.id, href: 'gone.pdf' });
  await refused(404, /has no note/, { file, space: 's1', id: bare.id, href: 'list.txt' });
  await refused(404, /no such item/, { file, space: 's1', id: 'nope', href: 'list.txt' });
  await refused(409, /not in a space/, { file, id: sab.id, href: 'list.txt' });
  await refused(400, /absolute path to a \.json/, { file: pdf, space: 's1', id: sab.id, href: 'list.txt' });
  assert.strictEqual(ran.length, 1, 'nothing was opened for a file that is refused');
  // the app would not open it: its words reach the pane
  ran.answer = { code: 1, stdout: '', stderr: 'aimeros: no such file: x\n' };
  await refused(502, /could not open list\.txt: aimeros: no such file: x/, { file, space: 's1', id: sab.id, href: 'list.txt' });
  ran.answer = null;
});

test('suggestions on an item', async () => {
  const id = 'sabesp-pedir-revisao';
  await cli('action', id, 'add', 'Mandar o pedido', 'Envia o pedido de revisão da Sabesp pelo site.');
  await cli('action', id, 'add', 'Lembrar amanhã', 'Me lembra disso amanhã às 9h.');
  assert.deepStrictEqual(data().items[0].actions.map((a) => a.label), ['Mandar o pedido', 'Lembrar amanhã']);
  await cli('add', 'Com ação', '--slice', 'contas', '--action', 'Pagar::Paga isso pra mim.', '--note', 'texto');
  const it = data().items.find((i) => i.id === 'com-acao');
  assert.deepStrictEqual(it.actions, [{ label: 'Pagar', prompt: 'Paga isso pra mim.' }]);
  await cli('action', id, 'clear');
  assert.deepStrictEqual(data().items[0].actions, []);
});

test('the pane: changes go through the same rules, all or none', async () => {
  const before = fs.readFileSync(file, 'utf8');
  await assert.rejects(() => post('/op', { file, ops: [{ op: 'set', id: 'backup', patch: { ring: 'week' } }, { op: 'set', id: 'backup', patch: { ring: 'nope' } }] }), /a ring is one of/);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
  const v = await post('/op', { file, space: 's1', ops: [{ op: 'add', fields: { title: 'Da tela', slice: 'personal/contas', ring: 'today' } }, { op: 'note', id: 'backup', text: 'da tela' }] });
  assert.deepStrictEqual(v.ids, ['da-tela', 'backup']);
  assert.strictEqual(v.items.find((i) => i.id === 'backup').body, 'da tela\n');
  assert.strictEqual(fs.readFileSync(path.join(space, 'page', 'eod.md'), 'utf8'), 'da tela\n');
  await post('/op', { file, ops: [{ op: 'remove', id: 'da-tela' }] });
  assert.ok(!data().items.some((i) => i.id === 'da-tela'));
  await assert.rejects(() => get('/radar', { file: '/etc/passwd' }), /absolute path to a \.json/);
});

test('the agent drives the pane, and can ask what it shows', async () => {
  assert.match(await out('where'), /No radar pane is open/);
  // nobody is listening: the command waits for the pane
  const r = await cli('focus', 'contas');
  assert.deepStrictEqual(r.open.params, { file });
  await cli('select', 'backup');
  await fails(404, /no slice "nope"/, 'focus', 'nope');
  await fails(400, /lens <today/, 'lens', 'soon');
  await fails(400, /scope <all \| work \| personal>/, 'scope', 'nope');
  const res = {};
  await post('/live', { file, pane: 'p1' }, res);
  // the pane was told what it missed
  assert.deepStrictEqual(ctx.streams[0].sent, [{ t: 'hello', seq: 2 }, { t: 'cmd', cmd: 'focus personal/contas', n: 1 }, { t: 'cmd', cmd: 'select backup', n: 2 }]);
  // and hears the next one as it is given
  await cli('lens', 'week');
  assert.deepStrictEqual(ctx.streams[0].sent[3], { t: 'cmd', cmd: 'lens week', n: 3 });
  // a pane whose stream cannot open asks instead, and hears each command once
  assert.deepStrictEqual((await get('/poll', { file, since: '1' })).cmds, [{ cmd: 'select backup', n: 2 }, { cmd: 'lens week', n: 3 }]);
  assert.deepStrictEqual((await get('/poll', { file, since: '3' })).cmds, []);
  await post('/seen', { file, pane: 'p1', state: { scope: 'personal', slice: 'personal/contas', lens: 'all', sel: 'backup', top: ['backup'] } });
  const where = await out('where');
  assert.match(where, /Scope: personal {3}Slice: personal\/contas {3}Lens: all/);
  assert.match(where, /Open item: backup {2}📌 Backup/);
  assert.match(where, /the pane is on screen/);
});

test('a suggestion sent from the pane is typed into the agent\'s conversation', async () => {
  told.length = 0;
  const r = await post('/tell', { file, pane: 'p1', terminal: 't1', id: 'sabesp-pedir-revisao', text: 'Envia o pedido\nde revisão.' });
  assert.strictEqual(r.agent, 'Claude Code');
  assert.deepStrictEqual(await get('/told', { n: r.n }), { state: 'sent', error: null, agent: 'Claude Code' });
  assert.deepStrictEqual(told[0].who, { terminal: 't1' });
  assert.strictEqual(told[0].text, '📡 Radar · 💧 Sabesp: revisão da conta [sabesp-pedir-revisao]: Envia o pedido de revisão.   (the item: aimeros radar show sabesp-pedir-revisao)');
  // nobody on screen beside the pane: the agent that last ran a radar command on this file
  await post('/tell', { file, pane: 'p9', id: 'backup', text: 'faz' });
  assert.deepStrictEqual(told[1].who, { terminal: 't1' });
  await assert.rejects(() => post('/tell', { file, id: 'backup', text: '   ' }), /nothing to send/);
});

// ---------- the feed ----------
// A radar of its own for these, written the way a file from before the feed is: no "feed" in it.
const ffile = path.join(space, 'radar', 'feed.json');
const fcli = (...args) => cli(...args, '--file', ffile);
const fout = async (...args) => (await fcli(...args)).out.join('\n');
const ffails = (status, re, ...args) => fails(status, re, ...args, '--file', ffile);
const fdata = () => JSON.parse(fs.readFileSync(ffile, 'utf8'));
const open = () => fdata().feed.filter((e) => !e.cleared);
const item = (id, more) => ({ id, icon: '📌', title: id, sub: '', next: '', ring: 'week', due: null, area: 'work', slice: 'devbot', people: [], source: { type: 'you', ref: '', when: '2031-01-01' }, weight: 3, effort: '', new: false, stale: false, note: '', actions: [], added: '2031-01-01', updated: '2031-01-01', ...more });
const old = () => ({ radar: 1, areas: [{ key: 'work', name: 'Work', color: '#2c5fc7' }], slices: [{ area: 'work', name: 'devbot', emoji: '🤖' }], items: [item('alpha'), item('beta', { ring: 'waiting' }), item('gamma', { ring: 'today' })], done: [], dismissed: [] });
const ago = (days) => new Date(Date.now() - days * 864e5).toISOString();

test('a file from before the feed has an empty one, and stays whole', async () => {
  fs.writeFileSync(ffile, JSON.stringify(old()));
  assert.strictEqual(await fout('feed'), 'no uncleared notifications');
  assert.strictEqual(await fout('feed', '--all'), 'no notifications');
  assert.strictEqual((await fout('list')).split('\n').length, 3);
  assert.deepStrictEqual((await get('/radar', { file: ffile })).feed, []);
  assert.strictEqual(await fout('clear', 'all'), 'nothing to clear');
  assert.strictEqual(fdata().items.length, 3);
  // reading wrote nothing; the first change writes the feed with it
  fs.writeFileSync(ffile, JSON.stringify(old()));
  await fcli('list'); await fcli('feed');
  assert.strictEqual('feed' in fdata(), false);
  await fcli('set', 'alpha', '--weight', '4');
  assert.deepStrictEqual(fdata().feed, []);
});

test('notify: one sentence about an item, or about none', async () => {
  const before = Date.now();
  assert.match(await fout('notify', 'alpha', 'The vendor answered: the fix ships on Friday.'), /^notified {2}n1 {2}\d{4}-\d\d-\d\d \d\d:\d\d {2}changed {2}alpha {2}The vendor answered: the fix ships on Friday\.$/);
  const [e] = fdata().feed;
  assert.deepStrictEqual({ ...e, at: null }, { id: 'n1', at: null, kind: 'changed', text: 'The vendor answered: the fix ships on Friday.', item: 'alpha', ref: '', ring: 'week', cleared: false });
  assert.ok(Date.parse(e.at) >= before && Date.parse(e.at) <= Date.now());
  await fcli('notify', 'beta', 'Ten days with no answer from the vendor.', '--kind', 'waiting', '--ref', 'https://example.com/thread/9');
  assert.deepStrictEqual([fdata().feed[1].kind, fdata().feed[1].ref, fdata().feed[1].ring], ['waiting', 'https://example.com/thread/9', 'waiting']);
  // words without quotes are one sentence; "-" is about no item
  await fcli('notify', '-', 'The', 'morning   sweep', 'found nothing.');
  assert.deepStrictEqual([fdata().feed[2].item, fdata().feed[2].text, fdata().feed[2].ring], [null, 'The morning sweep found nothing.', '']);
  await ffails(400, /a kind is one of new, up, changed, closed, waiting, not "urgent"/, 'notify', 'alpha', 'x', '--kind', 'urgent');
  await ffails(404, /no item "nope"/, 'notify', 'nope', 'x');
  await ffails(400, /aimeros radar notify <id \| ->/, 'notify', 'alpha');
  await ffails(400, /http\(s\) address/, 'notify', 'alpha', 'x', '--ref', 'notes/x.md');
  await ffails(400, /one sentence: 500 characters at most/, 'notify', 'alpha', 'x'.repeat(501));
  assert.strictEqual(fdata().feed.length, 3);
  // newest first, for the agent and for the pane
  assert.deepStrictEqual((await fout('feed')).split('\n').map((l) => l.split('  ')[0]), ['n3', 'n2', 'n1']);
  assert.match((await fout('feed')).split('\n')[1], /^n2 {2}\S+ \S+ {2}waiting {2}beta {2}Ten days with no answer from the vendor\. {2}https:\/\/example\.com\/thread\/9$/);
  assert.deepStrictEqual((await get('/radar', { file: ffile })).feed.map((n) => n.id), ['n3', 'n2', 'n1']);
});

test('a second notification of the same kind about the same item takes the place of the first', async () => {
  const first = fdata().feed.find((e) => e.id === 'n1');
  await new Promise((r) => setTimeout(r, 5));
  await fcli('notify', 'alpha', 'The fix shipped a day early.', '--ref', 'https://example.com/pr/1');
  const d = fdata(), now = d.feed.find((e) => e.id === 'n1');
  assert.strictEqual(d.feed.length, 3);
  assert.deepStrictEqual([now.text, now.ref, now.cleared], ['The fix shipped a day early.', 'https://example.com/pr/1', false]);
  assert.ok(Date.parse(now.at) > Date.parse(first.at), 'it has the time of the second');
  assert.strictEqual((await fout('feed')).split('\n')[0].split('  ')[0], 'n1', 'and is the newest now');
  // another kind about the same item is another notification; so is one about no item, each time
  await fcli('notify', 'alpha', 'It is due tomorrow now.', '--kind', 'up');
  await fcli('notify', '-', 'The evening sweep found nothing.');
  assert.deepStrictEqual(open().map((e) => [e.id, e.item, e.kind]), [['n1', 'alpha', 'changed'], ['n2', 'beta', 'waiting'], ['n3', null, 'changed'], ['n4', 'alpha', 'up'], ['n5', null, 'changed']]);
  // a cleared one is not written over: what comes after it is new
  await fcli('clear', 'n1');
  await fcli('notify', 'alpha', 'And it was rolled back.');
  assert.deepStrictEqual(fdata().feed.filter((e) => e.item === 'alpha' && e.kind === 'changed').map((e) => [e.id, e.cleared, e.text]), [['n1', true, 'The fix shipped a day early.'], ['n6', false, 'And it was rolled back.']]);
});

test('clear, and clear all: the notification goes, the item is as it was', async () => {
  const items = JSON.stringify(fdata().items);
  assert.strictEqual(await fout('clear', 'n2'), 'cleared n2');
  await ffails(404, /no notification "n99"/, 'clear', 'n99');
  await ffails(400, /aimeros radar clear <notification id \| all>/, 'clear');
  assert.deepStrictEqual((await fout('feed')).split('\n').map((l) => l.split('  ')[0]), ['n6', 'n5', 'n4', 'n3']);
  const all = (await fout('feed', '--all')).split('\n');
  assert.strictEqual(all.length, 6);
  assert.deepStrictEqual(all.filter((l) => / {2}\(cleared\)$/.test(l)).map((l) => l.split('  ')[0]).sort(), ['n1', 'n2']);
  assert.strictEqual(await fout('clear', 'all'), 'cleared 4 notifications');
  assert.strictEqual(await fout('clear', 'all'), 'nothing to clear');
  assert.deepStrictEqual([open().length, fdata().feed.length], [0, 6]);
  assert.strictEqual(JSON.stringify(fdata().items), items);
});

test('--say: the change and its notification in one call, with the kind the change has', async () => {
  // add → new (kept or not)
  assert.match(await fout('add', 'Renew the certificate', '--slice', 'devbot', '--ring', 'week', '--say', 'It expires in nine days; the renewal takes five.'), /^added {2}renew-the-certificate .*\nnotified {2}n7 {2}new$/);
  // move to a nearer ring → up, and it remembers the ring; anywhere else → changed
  assert.match(await fout('move', 'renew-the-certificate', 'today', '--say', 'The renewal window opened this morning.'), /\nnotified {2}n8 {2}up$/);
  await fcli('move', 'gamma', 'later', '--say', 'The customer pushed the call to next month.');
  await fcli('move', 'beta', 'week', '--say', 'The vendor answered at last.');
  // set → changed, unless it brings the item nearer; --kind says otherwise
  await fcli('set', 'alpha', '--due', '2031-02-01', '--say', 'The deadline moved to February 1.', '--ref', 'https://example.com/doc');
  await fcli('set', 'gamma', '--ring', 'now', '--say', 'The call is back on, in an hour.');
  await fcli('move', 'alpha', 'today', '--say', 'Nobody answered in two weeks.', '--kind', 'waiting');
  // done → closed, and the item it names has left the radar
  assert.match(await fout('done', 'beta', '--say', 'The vendor shipped the fix; nothing left to do.'), /^done {2}📌 beta\nnotified {2}n14 {2}closed$/);
  assert.deepStrictEqual(open().map((e) => [e.id, e.item, e.kind, e.ring, e.ref]), [
    ['n7', 'renew-the-certificate', 'new', 'week', ''], ['n8', 'renew-the-certificate', 'up', 'today', ''], ['n9', 'gamma', 'changed', 'later', ''], ['n10', 'beta', 'up', 'week', ''],
    ['n11', 'alpha', 'changed', 'week', 'https://example.com/doc'], ['n12', 'gamma', 'up', 'now', ''], ['n13', 'alpha', 'waiting', 'today', ''], ['n14', 'beta', 'closed', '', '']]);
  assert.strictEqual(fdata().items.find((i) => i.id === 'alpha').source.ref, 'https://example.com/doc', '--ref is still the item\'s own');
  // the pane is told what the item was, since it cannot look it up among the live ones
  const v = await get('/radar', { file: ffile });
  assert.deepStrictEqual(v.feed.find((n) => n.id === 'n14').was, { icon: '📌', title: 'beta', area: 'work', slice: 'devbot' });
  assert.strictEqual(v.feed.find((n) => n.id === 'n13').was, undefined);
  // all or none; and only where it means something
  const before = fs.readFileSync(ffile, 'utf8');
  await ffails(400, /a kind is one of/, 'move', 'alpha', 'week', '--say', 'x', '--kind', 'nope');
  await ffails(400, /says what happened/, 'move', 'alpha', 'week', '--say', '  ');
  await ffails(400, /--say goes with add, set, move, done/, 'dismiss', 'alpha', '--say', 'x');
  await ffails(400, /--say goes with add, set, move, done/, 'note', 'alpha', 'text', '--say', 'x');
  assert.strictEqual(fs.readFileSync(ffile, 'utf8'), before);
  await fcli('clear', 'all');
});

test('add --new with nothing said is announced in the item\'s own words; an item the user asked for is silent', async () => {
  await fcli('add', 'Rotate the leaked key', '--slice', 'devbot', '--new', '--sub', 'A customer pasted a live key in the chat.', '--next', 'Rotate it', '--ref', 'https://example.com/chat/7');
  await fcli('add', 'Answer the audit', '--slice', 'devbot', '--new', '--next', 'Send the two reports');
  await fcli('add', 'Bare', '--slice', 'devbot', '--new', '--ref', 'page/x.md');
  await fcli('add', 'Asked for', '--slice', 'devbot', '--sub', 'The user asked for this one.');
  await fcli('add', 'Said', '--slice', 'devbot', '--new', '--sub', 'Its context.', '--say', 'Its own sentence.');
  assert.deepStrictEqual(open().map((e) => [e.item, e.kind, e.text, e.ref]), [
    ['rotate-the-leaked-key', 'new', 'A customer pasted a live key in the chat.', 'https://example.com/chat/7'],
    ['answer-the-audit', 'new', 'Send the two reports', ''], ['bare', 'new', 'Bare', ''], ['said', 'new', 'Its own sentence.', '']]);
  // a context longer than a sentence is cut for the feed, and whole on the item
  await fcli('add', 'Long', '--slice', 'devbot', '--new', '--sub', 'word '.repeat(200));
  const e = open().find((x) => x.item === 'long');
  assert.ok(e.text.length <= 500 && e.text.endsWith('…'));
  assert.strictEqual(fdata().items.find((i) => i.id === 'long').sub.length, 999);
});

test('what the user does in the pane makes no notification; it clears them, all or none', async () => {
  const n = () => fdata().feed.length, was = n();
  const v = await post('/op', { file: ffile, ops: [{ op: 'add', fields: { title: 'From the pane', slice: 'devbot', ring: 'today', new: true, sub: 'typed by the user' } }, { op: 'set', id: 'alpha', patch: { ring: 'now' } }, { op: 'keep', id: 'bare' }, { op: 'done', id: 'asked-for' }, { op: 'dismiss', id: 'long' }, { op: 'restore', id: 'long' }] });
  assert.strictEqual(n(), was);
  assert.strictEqual(v.feed.length, 5);
  // Keep from a row of the feed: the item is kept and its notification cleared, in one change
  const id = (item) => open().find((e) => e.item === item).id;
  const k = id('rotate-the-leaked-key');
  const r = await post('/op', { file: ffile, ops: [{ op: 'keep', id: 'rotate-the-leaked-key' }, { op: 'clear', n: k }] });
  assert.deepStrictEqual([fdata().items.find((i) => i.id === 'rotate-the-leaked-key').new, fdata().feed.find((e) => e.id === k).cleared, r.feed.some((e) => e.id === k)], [false, true, false]);
  // and its undo brings both back
  await post('/op', { file: ffile, ops: [{ op: 'set', id: 'rotate-the-leaked-key', patch: { new: true } }, { op: 'unclear', n: k }] });
  assert.deepStrictEqual([fdata().items.find((i) => i.id === 'rotate-the-leaked-key').new, fdata().feed.find((e) => e.id === k).cleared], [true, false]);
  // clearing does not touch the item
  const items = JSON.stringify(fdata().items);
  await post('/op', { file: ffile, ops: [{ op: 'clear', n: id('said') }] });
  assert.strictEqual(JSON.stringify(fdata().items), items);
  const before = fs.readFileSync(ffile, 'utf8');
  await assert.rejects(() => post('/op', { file: ffile, ops: [{ op: 'clear', n: k }, { op: 'clear', n: 'n999' }] }), /no notification "n999"/);
  assert.strictEqual(fs.readFileSync(ffile, 'utf8'), before);
});

test('a notification older than 7 days is dropped at the next write, cleared or not', async () => {
  const d = fdata();
  d.feed = [
    { id: 'n90', at: ago(8), kind: 'changed', text: 'old and unread', item: 'alpha', ref: '', ring: 'week', cleared: false },
    { id: 'n91', at: ago(7.01), kind: 'up', text: 'old and cleared', item: 'alpha', ref: '', ring: 'week', cleared: true },
    { id: 'n92', at: ago(6.9), kind: 'waiting', text: 'six days, unread', item: 'alpha', ref: '', ring: 'week', cleared: false },
    { id: 'n93', at: ago(2), kind: 'changed', text: 'two days, cleared', item: null, ref: '', ring: '', cleared: true },
  ];
  fs.writeFileSync(ffile, JSON.stringify(d));
  // a read drops nothing from the file
  assert.strictEqual((await fout('feed', '--all')).split('\n').length, 4);
  assert.strictEqual(fdata().feed.length, 4);
  // any write does: here one that is not about the feed at all
  await fcli('set', 'gamma', '--weight', '2');
  assert.deepStrictEqual(fdata().feed.map((e) => e.id), ['n92', 'n93']);
  // ids go on from the highest there is, and an old one is not written over
  await fcli('notify', 'alpha', 'still nobody', '--kind', 'waiting');
  await fcli('notify', 'alpha', 'a new thing');
  assert.deepStrictEqual(fdata().feed.map((e) => [e.id, e.text]), [['n92', 'still nobody'], ['n93', 'two days, cleared'], ['n94', 'a new thing']]);
  // never more than 200 in the file: the oldest go first
  const many = fdata();
  many.feed = Array.from({ length: 230 }, (_, k) => ({ id: `n${k + 1}`, at: new Date(Date.now() - (230 - k) * 1000).toISOString(), kind: 'changed', text: `t${k + 1}`, item: null, ref: '', ring: '', cleared: false }));
  fs.writeFileSync(ffile, JSON.stringify(many));
  await fcli('notify', '-', 'one more');
  assert.deepStrictEqual([fdata().feed.length, fdata().feed[0].id, fdata().feed[199].id], [200, 'n32', 'n231']);
  await fcli('clear', 'all');
});

test('a pane that is open hears of a notification, and of a clearing, as of any change', async () => {
  const sig = async () => (await get('/poll', { file: ffile, since: '0' })).sig;
  const a = await sig();
  await new Promise((r) => setTimeout(r, 15));
  await fcli('notify', 'alpha', 'heard live');
  const b = await sig();
  assert.notStrictEqual(a, b);
  await new Promise((r) => setTimeout(r, 15));
  await fcli('clear', 'all');
  assert.notStrictEqual(b, await sig());
});

test('the file stays readable and whole', () => {
  const d = R.read(file);
  assert.strictEqual(d.radar, 1);
  for (const i of d.items) assert.ok(d.slices.some((s) => s.area === i.area && s.name === i.slice), `${i.id} sits in a slice that exists`);
  assert.throws(() => { fs.writeFileSync(path.join(dir, 'x.json'), '{"items":[]}'); R.read(path.join(dir, 'x.json')); }, /not a radar file/);
});
