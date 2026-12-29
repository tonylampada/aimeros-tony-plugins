// Radar for AimerOS: a round map of what must not drop, kept in one .json file (lib/store.js has its rules).
// This backend is the only writer of that file: the pane posts here, the agent runs `aimeros radar …`, and
// both go through the same checks. It also carries the agent's hand to the pane (focus, select, lens, scope
// travel down a stream) and the user's words to the agent (a suggestion sent from an item is typed into the
// conversation by ctx.tell). The feed is written here too, and only by the agent's commands (notify, --say,
// add --new): what the user does in the pane clears notifications and never makes one.
const fs = require('fs');
const path = require('path');
const R = require('./lib/store');

const LENSES = ['today', 'week', 'later', 'waiting', 'new', 'all'];
const BOOL = new Set(['new', 'stale', 'done', 'dismissed', 'clear', 'kept', 'all']);
const SAYS = ['add', 'set', 'move', 'done'];
const isUrl = (s) => /^https?:\/\//i.test(String(s || ''));
const FIELDS = ['slice', 'ring', 'icon', 'next', 'sub', 'due', 'weight', 'effort', 'people', 'source', 'ref', 'when', 'stale', 'new'];
const PENDING_MS = 10 * 60 * 1000;

// --key value, --key=value, a bare --flag for the yes/no ones; the rest are words. --action repeats.
function parse(args) {
  const flags = {}, words = [];
  for (let i = 0; i < args.length; i++) {
    const m = /^--([a-z][a-z-]*)(?:=([\s\S]*))?$/.exec(args[i]);
    if (!m) { words.push(args[i]); continue; }
    const k = m[1];
    let v = m[2];
    if (v == null) {
      if (BOOL.has(k)) v = /^(yes|no|true|false|1|0)$/i.test(args[i + 1] || '') ? args[++i] : 'yes';
      else if (i + 1 < args.length) v = args[++i];
      else throw R.fail(400, `--${k} needs a value`);
    }
    if (k === 'action') (flags.action = flags.action || []).push(v); else flags[k] = v;
  }
  return { flags, words };
}
const yes = (v) => /^(yes|true|1)$/i.test(String(v));

let made = null;
exports.dispose = () => { if (made) made.api.stop(); made = null; };

function state(ctx) {
  if (made && made.ctx === ctx) return made.api;
  const book = path.join(ctx.dataDir, 'state.json');
  const load = () => { try { const v = JSON.parse(fs.readFileSync(book, 'utf8')); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
  const save = (v) => fs.writeFileSync(book, JSON.stringify(v, null, 1));
  const watchers = new Set();   // { s, file, pane }
  const logs = new Map();       // file -> { seq, cmds: [{ n, cmd, at, seen }] }: what the agent asked the pane to show
  const polled = new Map();     // file -> when a pane last asked (a pane whose stream cannot open asks instead)
  const seen = new Map();       // file -> { state, pane, at }: what the pane shows
  const tells = new Map();      // n -> { state, error, agent, promise }
  let tellN = 0;

  const api = {
    stop() { for (const w of watchers) { clearInterval(w.timer); try { w.s.close(); } catch {} } watchers.clear(); },
    agentName: () => String(ctx.settings().agent || 'the agent'),
    space(who) { try { return who ? ctx.spaceFor(who) : null; } catch { return null; } },
    folderOf(space) { const s = space ? api.space({ space: String(space) }) : null; return s && s.folder ? s.folder : null; },

    // Which radar a command is about: --file, else the one this space opened last, else <space>/radar/radar.json.
    fileFor(flags, cwd, who) {
      if (flags.file) return R.check(path.resolve(cwd || '/', flags.file));
      const sp = api.space(who), st = load();
      if (sp && st.spaces && st.spaces[sp.id]) return R.check(st.spaces[sp.id]);
      if (sp && sp.folder) return R.check(path.join(sp.folder, 'radar', 'radar.json'));
      throw R.fail(400, 'which radar? Run this in a terminal of a space, or add --file <radar.json>');
    },
    isDefault(file, who) {
      const sp = api.space(who), st = load();
      return !!(sp && ((st.spaces && st.spaces[sp.id] === file) || (!(st.spaces && st.spaces[sp.id]) && sp.folder && path.join(sp.folder, 'radar', 'radar.json') === file)));
    },
    adopt(file, who) {
      const sp = api.space(who);
      if (!sp) return;
      const st = load();
      st.spaces = st.spaces || {};
      if (st.spaces[sp.id] === file) return;
      st.spaces[sp.id] = file;
      save(st);
    },
    // The agent that last ran a radar command on this file: who is told when nobody is on screen beside the pane.
    remember(file, who, cwd) {
      if (!who || !who.terminal) return;
      const st = load();
      st.agents = st.agents || {};
      st.agents[file] = { terminal: who.terminal, cwd: cwd || null, at: Date.now() };
      const keys = Object.keys(st.agents).sort((a, b) => st.agents[b].at - st.agents[a].at);
      for (const k of keys.slice(50)) delete st.agents[k];
      save(st);
    },
    known: (file) => (load().agents || {})[file] || null,

    // Who a message from the pane goes to: the conversation on screen beside it, else the agent that last
    // worked on this radar, else the one whose command opened the pane.
    async target(file, pane, terminal) {
      const tries = [];
      if (terminal) tries.push({ terminal: String(terminal) });
      const rec = api.known(file);
      if (rec && rec.terminal && rec.terminal !== terminal) tries.push({ terminal: rec.terminal });
      if (pane) tries.push({ pane: String(pane) });
      for (const who of tries) {
        let a = null;
        try { a = await ctx.agent(who); } catch { a = null; }
        if (a) return { who, agent: a };
      }
      return null;
    },

    async view(file, q = {}) {
      const d = R.read(file), folder = api.folderOf(q.space);
      const to = q.pane || q.terminal ? await api.target(file, q.pane, q.terminal) : null;
      return {
        file, name: path.basename(file).replace(/\.json$/i, ''), today: R.today(), agent: api.agentName(),
        to: to ? { name: to.agent.name, title: to.agent.title, status: to.agent.status } : null,
        areas: d.areas, slices: d.slices,
        items: d.items.map((i) => ({ ...i, body: R.noteRead(file, i, folder) })),
        // what is not cleared, newest first; an item that left the radar is still named (`was`)
        feed: R.feedList(d).map((e) => {
          const gone = e.item && !R.itemOf(d, e.item) ? R.anyItem(d, e.item) : null;
          return gone ? { ...e, was: { icon: gone.icon, title: gone.title, area: gone.area, slice: gone.slice } } : e;
        }),
        done: d.done.length, dismissed: d.dismissed.length,
      };
    },

    // The agent's hand on the pane. Each command has a number: a pane hears it down its stream, or, where a
    // stream cannot open (a phone over plain HTTP has few connections), asks for what came after the last it saw.
    log(file) { let l = logs.get(file); if (!l) { l = { seq: 0, cmds: [] }; logs.set(file, l); } return l; },
    push(file, cmd) {
      const l = api.log(file), e = { n: ++l.seq, cmd, at: Date.now(), seen: false };
      l.cmds = l.cmds.concat(e).slice(-12);
      for (const w of watchers) if (w.file === file && !w.s.closed) { w.s.send({ t: 'cmd', cmd, n: e.n }); e.seen = true; }
      return e.n;
    },
    // What a pane has not heard: after `since`, or on its first ask what nobody has seen in the last minutes.
    after(file, since) {
      const l = api.log(file), now = Date.now();
      const out = l.cmds.filter((e) => (since >= 0 ? e.n > since : !e.seen && now - e.at < PENDING_MS));
      for (const e of out) e.seen = true;
      return { seq: l.seq, cmds: out.map((e) => ({ cmd: e.cmd, n: e.n })) };
    },
    poll(file, since) {
      polled.set(file, Date.now());
      return { ...api.after(file, Number.isFinite(since) ? since : -1), sig: api.sig(file) };
    },
    watch(file, pane, since, res) {
      const w = { s: ctx.stream(res), file, pane };
      watchers.add(w);
      const a = api.after(file, Number.isFinite(since) ? since : -1);
      w.s.send({ t: 'hello', seq: a.seq });
      for (const c of a.cmds) w.s.send({ t: 'cmd', cmd: c.cmd, n: c.n });
      // A note is a file of its own, and an agent may edit it by hand: say so when it changes.
      let last = api.sig(file);
      w.timer = setInterval(() => {
        if (w.s.closed) return;
        const now = api.sig(file);
        if (now !== last) { last = now; w.s.send({ t: 'changed' }); }
      }, 1500);
      w.s.onClose(() => { clearInterval(w.timer); watchers.delete(w); });
    },
    sig(file) {
      const st = (p) => { try { const s = fs.statSync(p); return `${s.mtimeMs}:${s.size}`; } catch { return '-'; } };
      let out = st(file);
      try { for (const i of R.read(file).items) if (i.note) out += '|' + st(path.resolve(path.dirname(file), i.note)); } catch {}
      return out;
    },
    watching: (file) => [...watchers].filter((w) => w.file === file && !w.s.closed).length + (Date.now() - (polled.get(file) || 0) < 8000 ? 1 : 0),
    saw(file, pane, st) { seen.set(file, { state: st && typeof st === 'object' ? st : {}, pane: pane || null, at: Date.now() }); },
    where(file) {
      const s = seen.get(file), on = api.watching(file);
      if (!s) return [on ? 'The radar is open in a pane; it has not said what it shows yet.' : 'No radar pane is open. `aimeros radar open` opens it.'];
      const d = R.read(file), v = s.state, it = v.sel ? R.itemOf(d, v.sel) : null, age = Math.round((Date.now() - s.at) / 1000);
      const out = [`Scope: ${v.scope || 'all'}   Slice: ${v.slice || 'none open'}   Lens: ${v.lens || 'today'}`];
      out.push(it ? `Open item: ${it.id}  ${it.icon} ${it.title}` : 'Open item: none');
      if (Array.isArray(v.top) && v.top.length) out.push(`Top of the list: ${v.top.join(', ')}`);
      out.push(on ? `(the pane is on screen; it last changed ${age < 90 ? age + ' s' : Math.round(age / 60) + ' min'} ago)` : `(no pane is on screen now; this is what it showed ${age < 90 ? age + ' s' : Math.round(age / 60) + ' min'} ago)`);
      return out;
    },

    // The user's words about an item, typed into the agent's conversation. In the background: the pane must
    // not wait for a person's unfinished draft in that terminal.
    async tell(file, body) {
      const d = R.read(file), item = body.id ? R.need(d, body.id) : null;
      const text = String(body.text || '').replace(/\s+/g, ' ').trim().slice(0, 3000);
      if (!text) throw ctx.fail(400, 'nothing to send');
      const t = await api.target(file, body.pane, body.terminal);
      if (!t) throw ctx.fail(409, 'there is no agent to tell: open a conversation with an agent beside the radar');
      const flag = api.isDefault(file, t.who.terminal ? { terminal: t.who.terminal } : null) ? '' : ` --file ${file}`;
      const line = item
        ? `📡 Radar · ${item.icon} ${item.title} [${item.id}]: ${text}   (the item: aimeros radar show ${item.id}${flag})`
        : `📡 Radar: ${text}`;
      const n = ++tellN, entry = { state: 'sending', error: null, agent: t.agent.name };
      entry.promise = ctx.tell(t.who, line).then(
        () => { entry.state = 'sent'; },
        (e) => { entry.state = 'failed'; entry.error = e.message; ctx.log.warn(`could not tell the agent: ${e.message}`); },
      );
      tells.set(n, entry);
      for (const k of tells.keys()) if (k < n - 40) tells.delete(k);
      return { n, agent: entry.agent };
    },
    async told(n) {
      const t = tells.get(Number(n));
      if (!t) return { state: 'failed', error: 'that message is not known any more' };
      await t.promise;
      return { state: t.state, error: t.error, agent: t.agent };
    },

    // A file shown as the app shows any file: a pane of the space. A plugin's own calls open only its views
    // (ctx.openPane), so the backend runs the app's command, `aimeros pane open <path>`, on the server it is
    // part of. → the pane's id.
    async show(p, space) {
      const host = process.env.AIMEROS_HOST || '127.0.0.1', port = +process.env.AIMEROS_PORT || 7330;
      const at = /^(localhost|0\.0\.0\.0|::1?)$/.test(host) ? '127.0.0.1' : host.includes(':') ? `[${host}]` : host;
      const bin = path.join(path.dirname((require.main || {}).filename || ''), 'bin', 'aimeros'), own = fs.existsSync(bin);
      let r;
      try { r = await ctx.exec(own ? process.execPath : 'aimeros', [...(own ? [bin] : []), 'pane', 'open', p, '--space', space], { timeout: 15000, env: { AIMEROS_URL: `http://${at}:${port}` } }); }
      catch (e) { throw ctx.fail(502, `could not open ${path.basename(p)}: ${e.message}`); }
      if (r.code !== 0) throw ctx.fail(502, `could not open ${path.basename(p)}: ${String(r.stderr || r.stdout).trim().split('\n')[0] || `aimeros pane open said ${r.code}`}`);
      return String(r.stdout).trim().split('\n').pop();
    },

    // One change, from the pane or from a command. Returns what to say about it.
    apply(file, d, op, folder) {
      switch (op.op) {
        case 'add': { const f = { ...(op.fields || {}) }; const note = f.note, acts = f.actions; delete f.note; delete f.actions;
          const i = R.add(d, f);
          for (const a of acts || []) R.actionAdd(d, i.id, a.label, a.prompt);
          if (note) R.noteWrite(file, d, i.id, note, folder);
          return i; }
        case 'set': return R.set(d, op.id, op.patch || {});
        case 'keep': return R.set(d, op.id, { new: false });
        case 'done': return R.done(d, op.id);
        case 'dismiss': return R.dismiss(d, op.id);
        case 'restore': return R.restore(d, op.id);
        case 'remove': { const i = R.need(d, op.id); d.items.splice(d.items.indexOf(i), 1); return i; }
        case 'note': R.noteWrite(file, d, op.id, op.text, folder); return R.need(d, op.id);
        case 'clear': return R.feedClear(d, op.n)[0] || { id: op.n };
        case 'unclear': return R.feedUnclear(d, op.n);
        default: throw R.fail(400, `unknown change "${op.op}"`);
      }
    },
  };
  made = { ctx, api };
  return api;
}

const wrap = (ctx, f) => async (x) => {
  try { return await f(x); }
  catch (e) { throw e && e.status ? ctx.fail(e.status, e.message) : e; }
};

exports.routes = (router, ctx) => {
  const S = state(ctx);
  const q = (o) => ({ space: o.space, pane: o.pane, terminal: o.terminal });

  // The radar as the pane draws it. Nothing is changed here.
  router.get('/radar', wrap(ctx, async ({ query }) => S.view(R.check(query.file), q(query))));

  // A picture in an item's note (`![…](path beside the note)`), for the pane's <img>.
  router.get('/pic', wrap(ctx, async ({ query, res }) => {
    const file = R.check(query.file), d = R.read(file);
    const item = d.items.concat(d.done || [], d.dismissed || []).find((i) => i.id === String(query.id));
    if (!item) throw ctx.fail(404, 'no such item');
    const pic = R.picFile(file, item, query.src, S.folderOf(query.space));
    const body = fs.readFileSync(pic.path);
    res.writeHead(200, { 'content-type': pic.type, 'content-length': body.length, 'content-disposition': 'inline', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox", 'cache-control': 'private, max-age=60' });
    res.end(body);
  }));

  // A file an item's note attaches (`[…](path beside the note)`), opened in a pane beside the radar:
  // { file, space, id, href }, the link as the note writes it. The path is worked out and checked here.
  router.post('/open', wrap(ctx, async ({ body }) => {
    const file = R.check(body.file), d = R.read(file);
    const item = d.items.concat(d.done || [], d.dismissed || []).find((i) => i.id === String(body.id));
    if (!item) throw ctx.fail(404, 'no such item');
    const sp = body.space ? S.space({ space: String(body.space) }) : null;
    if (!sp) throw ctx.fail(409, 'the radar is not in a space: there is no pane to open the file in');
    const p = R.attFile(file, item, body.href, sp.folder || null);
    return { path: p, pane: await S.show(p, sp.id) };
  }));

  // Changes from the pane: { file, ops: [{ op, id, … }] }, all or none.
  router.post('/op', wrap(ctx, async ({ body }) => {
    const file = R.check(body.file), d = R.read(file), folder = S.folderOf(body.space);
    const ids = [];
    for (const op of Array.isArray(body.ops) ? body.ops.slice(0, 200) : []) ids.push(S.apply(file, d, op, folder).id);
    R.write(file, d);
    return { ...(await S.view(file, q(body))), ids };
  }));

  // What the agent asks the pane to show, and word that a note changed on disk.
  router.post('/live', wrap(ctx, ({ body, res }) => { S.watch(R.check(body.file), body.pane, Number(body.since), res); }));
  // The same for a pane whose stream does not open: it asks every few seconds.
  router.get('/poll', wrap(ctx, ({ query }) => S.poll(R.check(query.file), Number(query.since))));
  // What the pane shows now, for `aimeros radar where`.
  router.post('/seen', wrap(ctx, ({ body }) => { S.saw(R.check(body.file), body.pane, body.state); return { ok: true }; }));

  router.post('/tell', wrap(ctx, async ({ body }) => S.tell(R.check(body.file), body)));
  router.get('/told', wrap(ctx, async ({ query }) => S.told(query.n)));
};

exports.cli = async (verb, { args, cwd, who }, ctx) => {
  const S = state(ctx);
  try { return await run(verb, args || [], cwd, who || {}, ctx, S); }
  catch (e) { throw e && e.status ? ctx.fail(e.status, e.message) : e; }
};

async function run(verb, args, cwd, who, ctx, S) {
  const { flags, words } = parse(args);
  const usage = (u) => R.fail(400, u);
  const folder = (S.space(who) || {}).folder || null;

  if (verb === 'open') {
    if (words.length > 1) throw usage('aimeros radar open [file.json]');
    const file = words[0] ? R.check(path.resolve(cwd || '/', /\.json$/i.test(words[0]) ? words[0] : `${words[0]}.json`)) : S.fileFor(flags, cwd, who);
    const d = R.read(file);
    S.adopt(file, who); S.remember(file, who, cwd);
    const out = [`Radar: ${file}`];
    if (!d.slices.length) out.push('It is empty. Give it areas and slices, then items:', '  aimeros radar area add work "#2c5fc7" Work', '  aimeros radar slice add work 🤖 devbot', '  aimeros radar add "The thing that must not drop" --slice devbot --ring today');
    else out.push(`${d.items.length} item${d.items.length === 1 ? '' : 's'} in ${d.slices.length} slices (${d.areas.map((a) => a.key).join(', ')}); ${d.items.filter((i) => i.new).length} new; ${R.feedList(d).length} in the feed`);
    return { open: { view: 'scope', params: { file }, title: 'Radar' }, out };
  }

  const file = S.fileFor(flags, cwd, who);
  S.remember(file, who, cwd);
  const d = R.read(file);
  const commit = () => R.write(file, d);
  const fields = () => { const f = {}; for (const k of FIELDS) if (flags[k] != null) f[k] = flags[k]; if (flags.kept != null) f.new = !yes(flags.kept); return f; };
  // --say "<what happened>": the change and its notification in one call. → the line that says so.
  if (flags.say != null && !SAYS.includes(verb)) throw usage(`--say goes with ${SAYS.join(', ')}. For anything else: aimeros radar notify <id | -> "<what happened>"`);
  const say = (item, kind, text) => {
    const e = R.notify(d, { item: item.id, kind: flags.kind || kind, text: text == null ? flags.say : text, ref: isUrl(flags.ref) ? flags.ref : '' });
    return `notified  ${e.id}  ${e.kind}`;
  };

  switch (verb) {
    case 'list': {
      let list = flags.done ? d.done : flags.dismissed ? d.dismissed : R.sorted(d.items);
      if (flags.slice) { const s = R.needSlice(d, flags.slice); list = list.filter((i) => i.area === s.area && i.slice === s.name); }
      if (flags.ring) { if (!R.RINGS.includes(flags.ring)) throw usage(`a ring is one of ${R.RINGS.join(', ')}`); list = list.filter((i) => i.ring === flags.ring); }
      if (flags.new != null) list = list.filter((i) => !!i.new === yes(flags.new));
      return { out: list.length ? list.map(R.line) : ['nothing'] };
    }
    case 'show': {
      if (words.length !== 1) throw usage('aimeros radar show <id>');
      return { out: R.show(file, R.need(d, words[0]), folder) };
    }
    case 'where': return { out: S.where(file) };

    case 'add': {
      if (words.length !== 1) throw usage('aimeros radar add "<title>" --slice <slice> [--ring today] [--icon 💧] [--next "…"] [--due YYYY-MM-DD] [--weight 1-5] [--new]\n  one title, in quotes');
      const f = { title: words[0], ...fields() };
      if (flags.id) f.id = flags.id;
      const i = R.add(d, f);
      for (const a of flags.action || []) { const n = a.indexOf('::'); if (n < 1) throw usage('--action "<label>::<the message it sends>"'); R.actionAdd(d, i.id, a.slice(0, n), a.slice(n + 2)); }
      if (flags.note) R.noteWrite(file, d, i.id, flags.note.replace(/\\n/g, '\n'), folder);
      // what an agent brings is never silent: with no --say, a new item is announced in its own words
      const told = flags.say != null ? say(i, 'new') : i.new ? say(i, 'new', R.fallbackText(i)) : null;
      commit();
      return { out: [`added  ${R.line(i)}`, ...(told ? [told] : [])] };
    }
    case 'set': {
      if (words.length !== 1) throw usage('aimeros radar set <id> [--name "<new title>"] [--slice …] [--ring …] [--due …] [--weight …] …');
      const patch = fields();
      if (flags.name != null) patch.title = flags.name;
      if (!Object.keys(patch).length) throw usage('nothing to change: aimeros radar set <id> --ring week, --due 2031-01-05, --name "…" …');
      const was = R.need(d, words[0]).ring, i = R.set(d, words[0], patch);
      const told = flags.say != null ? say(i, R.kindOf('set', was, i.ring)) : null;
      commit();
      return { out: [R.line(i), ...(told ? [told] : [])] };
    }
    case 'move': {
      if (words.length < 2) throw usage('aimeros radar move <id> <ring | slice> [--say "<what happened>"]');
      const was = R.need(d, words[0]).ring, i = R.move(d, words[0], words.slice(1).join(' '));
      const told = flags.say != null ? say(i, R.kindOf('move', was, i.ring)) : null;
      commit();
      return { out: [R.line(i), ...(told ? [told] : [])] };
    }
    case 'done': case 'dismiss': case 'restore': case 'keep': {
      if (words.length !== 1) throw usage(`aimeros radar ${verb} <id>`);
      const i = verb === 'done' ? R.done(d, words[0]) : verb === 'dismiss' ? R.dismiss(d, words[0]) : verb === 'restore' ? R.restore(d, words[0]) : R.set(d, words[0], { new: false });
      const told = flags.say != null ? say(i, 'closed') : null;
      commit();
      return { out: [`${{ done: 'done', dismiss: 'dismissed', restore: 'back on the radar', keep: 'kept' }[verb]}  ${i.icon} ${i.title}`, ...(told ? [told] : [])] };
    }

    // The feed: what you did on your own, said in a sentence the user reads in the pane's New tab.
    case 'notify': {
      const u = 'aimeros radar notify <id | -> "<what happened>" [--kind new|up|changed|closed|waiting] [--ref <url>]\n  "-" is a notification about no item';
      if (words.length < 2) throw usage(u);
      const e = R.notify(d, { item: words[0], kind: flags.kind, text: words.slice(1).join(' '), ref: flags.ref });
      commit();
      return { out: [`notified  ${R.feedLine(e)}`] };
    }
    case 'feed': {
      if (words.length) throw usage('aimeros radar feed [--all]');
      const list = R.feedList(d, flags.all != null && yes(flags.all));
      return { out: list.length ? list.map(R.feedLine) : [flags.all ? 'no notifications' : 'no uncleared notifications'] };
    }
    case 'clear': {
      if (words.length !== 1) throw usage('aimeros radar clear <notification id | all>   (the ids: aimeros radar feed)');
      const n = R.feedClear(d, words[0]);
      commit();
      return { out: [words[0] === 'all' ? (n.length ? `cleared ${n.length} notification${n.length === 1 ? '' : 's'}` : 'nothing to clear') : `cleared ${n[0].id}`] };
    }
    case 'note': {
      if (!words.length) throw usage('aimeros radar note <id> ["<markdown>" | --from <file.md> | --clear]');
      const i = R.need(d, words[0]);
      if (flags.from) { const p = R.notePoint(file, d, i.id, flags.from, folder, cwd); commit(); return { out: [`the note of ${i.id} is ${p}`] }; }
      if (flags.clear) { if (i.note) R.noteWrite(file, d, i.id, '', folder); commit(); return { out: [`the note of ${i.id} is empty`] }; }
      const text = words.slice(1).join(' ');
      if (!text) {
        // The file to edit by hand: made when it is not there, so that a Write lands in the right place.
        if (!i.note || !fs.existsSync(R.noteFile(file, i, folder))) { R.noteWrite(file, d, i.id, R.noteRead(file, i, folder), folder); commit(); }
        return { out: [R.noteFile(file, i, folder), 'Edit that file: the pane shows it as it changes.'] };
      }
      const p = R.noteWrite(file, d, i.id, text.replace(/\\n/g, '\n'), folder); commit();
      return { out: [`wrote ${p}`] };
    }
    case 'action': {
      const [id, what, label, ...rest] = words;
      if (what === 'clear' && id) { R.actionClear(d, id); commit(); return { out: [`${id} has no suggestions now`] }; }
      if (what !== 'add' || !id) throw usage('aimeros radar action <id> add "<label>" "<the message it sends you>"   |   aimeros radar action <id> clear');
      const i = R.actionAdd(d, id, label, rest.join(' ')); commit();
      return { out: i.actions.map((a) => `${a.label} → ${a.prompt}`) };
    }
    case 'slice': {
      const [what, ...w] = words;
      if (what === 'list' || !what) return { out: d.slices.length ? d.slices.map((s) => `${R.sliceKey(s)}  ${s.emoji}  ${d.items.filter((i) => i.area === s.area && i.slice === s.name).length} items`) : ['no slices yet'] };
      if (what === 'add') {
        if (w.length < 3) throw usage('aimeros radar slice add <area> <emoji> <name>');
        const s = R.sliceAdd(d, w[0], w[1], w.slice(2).join(' ')); commit();
        return { out: [`added the slice ${R.sliceKey(s)} ${s.emoji}`] };
      }
      if (what === 'rename') {
        if (w.length < 2) throw usage('aimeros radar slice rename <slice> <new name> [emoji]');
        const s = R.sliceRename(d, w[0], w[1], w[2]); commit();
        return { out: [`it is ${R.sliceKey(s)} ${s.emoji} now`] };
      }
      if (what === 'remove') {
        if (!w[0] || (w[1] && (w[1] !== 'into' || !w[2]))) throw usage('aimeros radar slice remove <slice> [into <other>]');
        const r = R.sliceRemove(d, w[0], w[2]); commit();
        return { out: [`removed ${R.sliceKey(r.removed)}${r.moved ? `; its ${r.moved} item${r.moved === 1 ? '' : 's'} went to ${R.sliceKey(r.into)}` : ''}`] };
      }
      throw usage('aimeros radar slice add | rename | remove | list');
    }
    case 'area': {
      const [what, ...w] = words;
      if (what === 'list' || !what) return { out: d.areas.length ? d.areas.map((a) => `${a.key}  ${a.color}  ${a.name}  ${d.slices.filter((s) => s.area === a.key).length} slices`) : ['no areas yet'] };
      if (what === 'add') { const a = R.areaAdd(d, w[0], w[1], w.slice(2).join(' ')); commit(); return { out: [`added the area ${a.key} (${a.name}, ${a.color})`] }; }
      if (what === 'set') { const a = R.areaSet(d, w[0], { color: flags.color, name: flags.name }); commit(); return { out: [`${a.key}  ${a.color}  ${a.name}`] }; }
      if (what === 'remove') { const a = R.areaRemove(d, w[0]); commit(); return { out: [`removed the area ${a.key}`] }; }
      throw usage('aimeros radar area add <key> <#rrggbb> [Name]   |   area set <key> [--color #rrggbb] [--name Name]   |   area remove <key>   |   area list');
    }

    // The agent's hand on the pane: the pane comes to the front and shows it.
    case 'focus': case 'select': case 'lens': case 'scope': {
      const a = words.join(' ').trim();
      let cmd, said;
      if (verb === 'focus') {
        if (!a) throw usage('aimeros radar focus <slice | none>');
        if (a === 'none') { cmd = 'focus none'; said = 'no slice is open now'; }
        else { const s = R.needSlice(d, a); cmd = `focus ${R.sliceKey(s)}`; said = `the pane opens ${R.sliceKey(s)} ${s.emoji}`; }
      } else if (verb === 'select') {
        if (!a) throw usage('aimeros radar select <id | none>');
        if (a === 'none') { cmd = 'select none'; said = 'no item is open now'; }
        else { const i = R.need(d, a); cmd = `select ${i.id}`; said = `the pane opens ${i.icon} ${i.title}`; }
      } else if (verb === 'lens') {
        if (!LENSES.includes(a)) throw usage(`aimeros radar lens <${LENSES.join('|')}>`);
        cmd = `lens ${a}`; said = `the pane shows the ${a} lens`;
      } else {
        if (a !== 'all' && !R.areaOf(d, a)) throw usage(`aimeros radar scope <all | ${d.areas.map((x) => x.key).join(' | ') || 'area'}>`);
        cmd = `scope ${a}`; said = `the pane shows ${a === 'all' ? 'everything' : a}`;
      }
      S.push(file, cmd);
      return { open: { view: 'scope', params: { file }, title: 'Radar' }, out: [said] };
    }
    default: throw usage(`aimeros radar has no "${verb}". aimeros plugins skill radar lists the commands.`);
  }
}

exports.status = () => ({ ok: true, text: 'Ready' });
