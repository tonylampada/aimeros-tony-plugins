// The radar's file and its rules, with no AimerOS in it (node --test test/store.test.js).
// A radar is one .json file: areas (each a colour), slices (each in an area), items (each in a slice, on a
// ring). A note is a markdown file beside it. The backend is the only writer of the .json; a note's .md may
// be edited by hand or by an agent. The file also keeps a feed: what an agent did to the radar on its own, one
// sentence each, for the user to read and clear.
const fs = require('fs');
const path = require('path');

const RINGS = ['now', 'today', 'week', 'later', 'waiting', 'watch'];
const EFFORTS = ['2min', '15min', '1h', 'half-day', 'more'];
const NOTE_MAX = 200 * 1024;
const KINDS = ['new', 'up', 'changed', 'closed', 'waiting'];
const FEED_DAYS = 7, FEED_MAX = 200, SAY_MAX = 500;

const fail = (status, message) => Object.assign(new Error(message), { status });
const str = (v, max = 400) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
const slug = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const today = () => { const d = new Date(), p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s));
const isColor = (s) => /^#[0-9a-f]{6}$/i.test(String(s));

// The file's path, checked: a route takes it from anyone who can open the app.
function check(file) {
  const f = String(file || '');
  if (!path.isAbsolute(f) || !/\.json$/i.test(f)) throw fail(400, 'a radar is an absolute path to a .json file');
  return path.normalize(f);
}

function blank() {
  return { radar: 1, areas: [], slices: [], items: [], done: [], dismissed: [], feed: [] };
}

function read(file) {
  const f = check(file);
  let text = '';
  try { text = fs.readFileSync(f, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw fail(500, `cannot read ${f}: ${e.message}`); }
  if (!text.trim()) return blank();
  let d;
  try { d = JSON.parse(text); } catch { throw fail(422, `${f} is not JSON`); }
  if (!d || typeof d !== 'object' || d.radar !== 1 || !Array.isArray(d.items)) throw fail(422, `${f} is not a radar file (no "radar": 1)`);
  // a file from before the feed has none: that is an empty one
  for (const k of ['areas', 'slices', 'items', 'done', 'dismissed', 'feed']) if (!Array.isArray(d[k])) d[k] = [];
  return d;
}

function write(file, data) {
  const f = check(file);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  if (Array.isArray(data.feed)) feedPrune(data);
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1) + '\n');
  fs.renameSync(tmp, f);
}

// ---------- areas and slices ----------
const areaOf = (d, key) => d.areas.find((a) => a.key === key) || null;
const sliceKey = (s) => `${s.area}/${s.name}`;
// "contas", or "personal/contas" when two areas have a slice of that name. `area` breaks a tie.
function sliceOf(d, q, area) {
  const s = String(q || '').trim().toLowerCase();
  if (!s) return null;
  if (s.includes('/')) return d.slices.find((x) => sliceKey(x) === s) || null;
  const all = d.slices.filter((x) => x.name === s);
  if (all.length > 1) {
    const own = all.find((x) => x.area === area);
    if (own) return own;
    throw fail(409, `"${s}" is a slice of ${all.map((x) => x.area).join(' and ')}: say ${all.map(sliceKey).join(' or ')}`);
  }
  return all[0] || null;
}
function needSlice(d, q, area) {
  const s = sliceOf(d, q, area);
  if (!s) throw fail(404, `no slice "${q}". The slices: ${d.slices.map(sliceKey).join(', ') || 'none yet (aimeros radar slice add <area> <emoji> <name>)'}`);
  return s;
}

function areaAdd(d, key, color, name) {
  const k = slug(key);
  if (!k) throw fail(400, 'aimeros radar area add <key> <#rrggbb> [Name]');
  if (areaOf(d, k)) throw fail(409, `the area "${k}" is already there`);
  if (!isColor(color)) throw fail(400, `a colour is #rrggbb, not "${color}"`);
  const a = { key: k, name: str(name, 40) || k.charAt(0).toUpperCase() + k.slice(1), color: color.toLowerCase() };
  d.areas.push(a);
  return a;
}
function areaSet(d, key, patch) {
  const a = areaOf(d, key);
  if (!a) throw fail(404, `no area "${key}"`);
  if (patch.color != null) { if (!isColor(patch.color)) throw fail(400, `a colour is #rrggbb, not "${patch.color}"`); a.color = patch.color.toLowerCase(); }
  if (patch.name != null && str(patch.name, 40)) a.name = str(patch.name, 40);
  return a;
}
function areaRemove(d, key) {
  const a = areaOf(d, key);
  if (!a) throw fail(404, `no area "${key}"`);
  if (d.slices.some((s) => s.area === a.key)) throw fail(409, `the area "${a.key}" still has slices: remove or move them first`);
  d.areas.splice(d.areas.indexOf(a), 1);
  return a;
}

function sliceAdd(d, area, emoji, name) {
  if (!areaOf(d, area)) throw fail(404, `no area "${area}". The areas: ${d.areas.map((a) => a.key).join(', ') || 'none yet (aimeros radar area add <key> <#rrggbb> [Name])'}`);
  const n = str(name, 30).toLowerCase().replace(/\//g, '-');
  if (!n) throw fail(400, 'aimeros radar slice add <area> <emoji> <name>');
  if (d.slices.some((s) => s.area === area && s.name === n)) throw fail(409, `${area}/${n} is already there`);
  const s = { area, name: n, emoji: str(emoji, 8) };
  d.slices.push(s);
  return s;
}
function sliceRename(d, q, name, emoji) {
  const s = needSlice(d, q), n = str(name, 30).toLowerCase().replace(/\//g, '-');
  if (!n) throw fail(400, 'aimeros radar slice rename <slice> <new name> [emoji]');
  if (n !== s.name && d.slices.some((x) => x.area === s.area && x.name === n)) throw fail(409, `${s.area}/${n} is already there`);
  for (const i of d.items.concat(d.done)) if (i.area === s.area && i.slice === s.name) i.slice = n;
  s.name = n;
  if (emoji) s.emoji = str(emoji, 8);
  return s;
}
// The items of a removed slice go `into` another; a slice with items is not removed without one.
function sliceRemove(d, q, into) {
  const s = needSlice(d, q), its = d.items.filter((i) => i.area === s.area && i.slice === s.name);
  let to = null;
  if (into) { to = needSlice(d, into, s.area); if (to === s) throw fail(400, 'into another slice'); }
  if (its.length && !to) throw fail(409, `${sliceKey(s)} has ${its.length} item${its.length === 1 ? '' : 's'}: aimeros radar slice remove ${s.name} into <slice>`);
  for (const i of its) { i.area = to.area; i.slice = to.name; }
  d.slices.splice(d.slices.indexOf(s), 1);
  return { removed: s, moved: its.length, into: to };
}

// ---------- items ----------
function itemOf(d, id) { return d.items.find((i) => i.id === id) || null; }
function need(d, id) {
  const i = itemOf(d, String(id || ''));
  if (!i) throw fail(404, `no item "${id}" on the radar (aimeros radar list)`);
  return i;
}
function freshId(d, title, want) {
  const base = slug(want || title) || 'item', taken = new Set(d.items.concat(d.done, d.dismissed).map((i) => i.id));
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

// One field of an item, from a word the CLI or the page sent. Unknown fields are refused, so a typo is heard.
function apply(d, item, key, value) {
  const v = value;
  switch (key) {
    case 'title': { const t = str(v, 200); if (!t) throw fail(400, 'a title cannot be empty'); item.title = t; break; }
    case 'icon': item.icon = str(v, 8) || '📌'; break;
    case 'sub': item.sub = str(v, 1200); break;
    case 'next': item.next = str(v, 400); break;
    case 'ring': if (!RINGS.includes(v)) throw fail(400, `a ring is one of ${RINGS.join(', ')}, not "${v}"`); item.ring = v; break;
    case 'due': if (v && !isDate(v)) throw fail(400, `a date is YYYY-MM-DD, not "${v}"`); item.due = v || null; break;
    case 'slice': { const s = needSlice(d, v, item.area); item.area = s.area; item.slice = s.name; break; }
    case 'weight': { const n = Number(v); if (!(n >= 1 && n <= 5) || n !== Math.round(n)) throw fail(400, 'a weight is 1 to 5'); item.weight = n; break; }
    case 'effort': if (v && !EFFORTS.includes(v)) throw fail(400, `an effort is one of ${EFFORTS.join(', ')}`); item.effort = v || ''; break;
    case 'people': item.people = (Array.isArray(v) ? v : String(v || '').split(',')).map((x) => str(x, 40)).filter(Boolean).slice(0, 12); break;
    case 'new': item.new = v === true || v === 'true' || v === '1' || v === 'yes'; break;
    case 'stale': item.stale = v === true || v === 'true' || v === '1' || v === 'yes'; break;
    case 'source': item.source = { ...(item.source || {}), type: str(v, 24).toLowerCase() || 'you' }; break;
    case 'ref': item.source = { ...(item.source || { type: 'you' }), ref: str(v, 600) }; break;
    case 'when': if (v && !isDate(v)) throw fail(400, `a date is YYYY-MM-DD, not "${v}"`); item.source = { ...(item.source || { type: 'you' }), when: v || today() }; break;
    default: throw fail(400, `"${key}" is not a field. The fields: title, icon, sub, next, ring, due, slice, weight, effort, people, new, stale, source, ref, when`);
  }
}

function add(d, fields) {
  const f = { ...fields };
  if (!str(f.title)) throw fail(400, 'aimeros radar add "<title>" --slice <slice> [--ring today] [--icon 💧] [--next "…"] …');
  if (!d.slices.length) throw fail(409, 'the radar has no slice yet: aimeros radar area add <key> <#rrggbb> [Name], then aimeros radar slice add <area> <emoji> <name>');
  const item = { id: freshId(d, f.title, f.id), icon: '📌', title: '', sub: '', next: '', ring: 'today', due: null, area: '', slice: '', people: [], source: { type: 'you', ref: '', when: today() }, weight: 3, effort: '', new: false, stale: false, note: '', actions: [], added: today(), updated: today() };
  delete f.id;
  if (f.slice == null || f.slice === '') throw fail(400, `which slice? --slice <${d.slices.map(sliceKey).join(' | ')}>`);
  apply(d, item, 'slice', f.slice); delete f.slice;
  for (const k of Object.keys(f)) if (f[k] != null) apply(d, item, k, f[k]);
  d.items.push(item);
  return item;
}

function set(d, id, patch) {
  const item = need(d, id);
  for (const k of Object.keys(patch)) apply(d, item, k, patch[k]);
  item.updated = today();
  return item;
}

// move <id> <ring | slice>: one word, whichever it names.
function move(d, id, where) {
  return set(d, id, RINGS.includes(where) ? { ring: where } : { slice: where });
}

function done(d, id) {
  const item = need(d, id);
  d.items.splice(d.items.indexOf(item), 1);
  item.doneAt = today();
  d.done.unshift(item);
  d.done.length = Math.min(d.done.length, 300);
  return item;
}
// Not for the radar: it goes, and its source is remembered so that whoever sweeps does not bring it back.
function dismiss(d, id) {
  const item = need(d, id);
  d.items.splice(d.items.indexOf(item), 1);
  item.dismissedAt = today();
  d.dismissed.unshift(item);
  d.dismissed.length = Math.min(d.dismissed.length, 500);
  return item;
}
function restore(d, id) {
  for (const list of [d.done, d.dismissed]) {
    const n = list.findIndex((i) => i.id === id);
    if (n < 0) continue;
    const [item] = list.splice(n, 1);
    delete item.doneAt; delete item.dismissedAt;
    if (!d.slices.some((s) => s.area === item.area && s.name === item.slice)) {
      if (!d.slices.length) throw fail(409, 'there is no slice to put it back in');
      item.area = d.slices[0].area; item.slice = d.slices[0].name;
    }
    d.items.push(item);
    return item;
  }
  throw fail(404, `"${id}" is not among the done or dismissed items`);
}

function actionAdd(d, id, label, prompt) {
  const item = need(d, id), l = str(label, 60), p = str(prompt, 600);
  if (!l || !p) throw fail(400, 'aimeros radar action <id> add "<label>" "<the message it sends>"');
  item.actions = (item.actions || []).filter((a) => a.label !== l).concat({ label: l, prompt: p }).slice(-6);
  return item;
}
function actionClear(d, id) { const item = need(d, id); item.actions = []; return item; }

// ---------- the feed ----------
// A notification is an event: { id, at, kind, text, item, ref, ring, cleared }. `item` is the id of the item it
// is about, or null; `ring` is where that item sat then (what "moved to Today" reads). Only an agent's command
// writes one. The noise is held here: one uncleared notification per item per kind (a second one takes the
// place of the first), and none older than FEED_DAYS.
const NEAR = { now: 0, today: 1, week: 2, later: 3, waiting: 4, watch: 4 };   // as the dial draws them, from the core out
const nearer = (to, from) => NEAR[to] < NEAR[from];
const anyItem = (d, id) => d.items.concat(d.done, d.dismissed).find((i) => i.id === id) || null;
function sentence(text) {
  const t = str(text, SAY_MAX + 1);
  if (!t) throw fail(400, 'a notification says what happened, in one sentence');
  if (t.length > SAY_MAX) throw fail(400, `a notification is one sentence: ${SAY_MAX} characters at most`);
  return t;
}
function notify(d, n) {
  const kind = n.kind == null || n.kind === '' ? 'changed' : String(n.kind);
  if (!KINDS.includes(kind)) throw fail(400, `a kind is one of ${KINDS.join(', ')}, not "${n.kind}"`);
  const text = sentence(n.text);
  let item = null;
  if (n.item != null && n.item !== '' && n.item !== '-') {
    item = anyItem(d, String(n.item));
    if (!item) throw fail(404, `no item "${n.item}" on the radar (aimeros radar list); "-" is a notification about no item`);
  }
  const ref = str(n.ref, 600);
  if (ref && !/^https?:\/\//i.test(ref)) throw fail(400, `the link of a notification is an http(s) address, not "${ref}"`);
  const at = new Date(n.at || Date.now()).toISOString();
  const ring = item && d.items.includes(item) ? item.ring : '';
  let e = item ? d.feed.find((x) => !x.cleared && x.item === item.id && x.kind === kind) : null;
  if (e) Object.assign(e, { at, text, ref, ring });
  else {
    d.feedSeq = Math.max(Number(d.feedSeq) || 0, ...d.feed.map((x) => Number(String(x.id).slice(1)) || 0)) + 1;
    e = { id: `n${d.feedSeq}`, at, kind, text, item: item ? item.id : null, ref, ring, cleared: false };
    d.feed.push(e);
  }
  return e;
}
// The kind a change has by its nature, for --say: an item added is new, one moved to a nearer ring went up, one
// done closed itself, anything else changed.
const kindOf = (verb, before, after) => (verb === 'add' ? 'new' : verb === 'done' ? 'closed' : before && after && nearer(after, before) ? 'up' : 'changed');
// What stands for the sentence when an agent adds a new item and says nothing: what the item says about itself.
function fallbackText(item) {
  const t = str(item.sub || item.next || item.title, 1200);
  return t.length > SAY_MAX ? t.slice(0, SAY_MAX - 1).replace(/\s+$/, '') + '…' : t;
}
function feedNeed(d, id) {
  const e = d.feed.find((x) => x.id === String(id || ''));
  if (!e) throw fail(404, `no notification "${id}" (aimeros radar feed --all)`);
  return e;
}
// Cleared is read: the notification leaves the pane's list. The item it is about is not touched.
function feedClear(d, id) {
  if (id === 'all') { const open = d.feed.filter((x) => !x.cleared); for (const e of open) e.cleared = true; return open; }
  const e = feedNeed(d, id);
  e.cleared = true;
  return [e];
}
function feedUnclear(d, id) { const e = feedNeed(d, id); e.cleared = false; return e; }
function feedPrune(d, now = Date.now()) {
  const min = now - FEED_DAYS * 864e5;
  let kept = d.feed.filter((e) => Date.parse(e.at) >= min);
  if (kept.length > FEED_MAX) { const newest = new Set(feedList({ feed: kept }, true).slice(0, FEED_MAX)); kept = kept.filter((e) => newest.has(e)); }
  d.feed = kept;
  return d.feed;
}
// Newest first; the uncleared ones, or all of them.
function feedList(d, all) {
  return d.feed.filter((e) => all || !e.cleared).sort((a, b) => String(b.at).localeCompare(String(a.at)) || Number(String(b.id).slice(1)) - Number(String(a.id).slice(1)));
}
function feedLine(e) {
  const t = new Date(e.at), p = (n) => String(n).padStart(2, '0');
  const when = `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}`;
  return `${e.id}  ${when}  ${e.kind}  ${e.item || '-'}  ${e.text}${e.ref ? `  ${e.ref}` : ''}${e.cleared ? '  (cleared)' : ''}`;
}

// ---------- notes ----------
// A note is a .md under the radar's own folder, or under the space's folder when the radar is in it.
function roots(file, spaceFolder) {
  const r = [path.dirname(check(file))];
  if (spaceFolder && path.isAbsolute(spaceFolder) && !path.relative(spaceFolder, file).startsWith('..')) r.push(path.normalize(spaceFolder));
  return r;
}
const inside = (file, p, spaceFolder) => roots(file, spaceFolder).some((r) => { const x = path.relative(r, p); return x && !x.startsWith('..') && !path.isAbsolute(x); });
function notePath(file, rel, spaceFolder) {
  const p = path.resolve(path.dirname(check(file)), String(rel || ''));
  if (!/\.md$/i.test(p)) throw fail(400, 'a note is a .md file');
  if (!inside(file, p, spaceFolder)) throw fail(403, 'a note stays in the radar\'s folder or in the space\'s');
  return p;
}
// A path a note writes (a picture it shows, a file it attaches) is written as an address is: no space in it,
// %20 where the file's name has one.
const unpct = (s) => { const t = String(s == null ? '' : s); try { return decodeURIComponent(t); } catch { return t; } };
// A picture a note shows: `![the board](../clinica/board.jpeg)`, read from beside the note. It stays where a
// note may live (the radar's folder, the space's folder) and is a picture by its name.
const PICS = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
function picFile(file, item, src, spaceFolder) {
  if (!item.note) throw fail(404, 'the item has no note');
  const rel = unpct(src), p = path.resolve(path.dirname(noteFile(file, item, spaceFolder)), rel);
  const type = PICS[path.extname(p).toLowerCase()];
  if (!type) throw fail(400, 'a picture is a .png, .jpg, .gif or .webp file');
  if (!inside(file, p, spaceFolder)) throw fail(403, 'a picture stays in the radar\'s folder or in the space\'s folder');
  let st; try { st = fs.statSync(p); } catch { throw fail(404, `${rel} is not there`); }
  if (!st.isFile()) throw fail(404, `${rel} is not a file`);
  if (st.size > 12 * 1024 * 1024) throw fail(413, 'the picture is too large (12 MB at most)');
  return { path: p, type };
}
// A file a note attaches: `[the request](../pedidos/Pedido%20de%20exame.pdf)`, a link to a path beside the note.
// It is a file of any kind, where a note may live (the radar's folder, the space's folder), and never an address.
function attFile(file, item, href, spaceFolder) {
  if (!item.note) throw fail(404, 'the item has no note');
  const rel = unpct(href);
  if (!rel || rel.includes('\0') || /^[a-z][a-z0-9+.-]*:|^\/\//i.test(String(href))) throw fail(400, 'an attached file is a path beside the note, not an address');
  const p = path.resolve(path.dirname(noteFile(file, item, spaceFolder)), rel);
  if (!inside(file, p, spaceFolder)) throw fail(403, `${rel} is outside: an attached file stays in the radar's folder or in the space's folder`);
  let st; try { st = fs.statSync(p); } catch { throw fail(404, `${rel} is not there`); }
  if (!st.isFile()) throw fail(404, `${rel} is not a file`);
  return p;
}
function noteFile(file, item, spaceFolder) {
  return notePath(file, item.note || path.join('notes', `${item.id}.md`), spaceFolder);
}
function noteRead(file, item, spaceFolder) {
  if (!item.note) return '';
  try {
    const p = noteFile(file, item, spaceFolder), st = fs.statSync(p);
    if (st.size > NOTE_MAX) return `(${path.basename(p)} is too long to show here: ${Math.round(st.size / 1024)} KB)`;
    return fs.readFileSync(p, 'utf8');
  } catch { return ''; }
}
// Writes the text into the item's note, making notes/<id>.md when it has none. Empty text empties the file.
function noteWrite(file, d, id, text, spaceFolder) {
  const item = need(d, id), t = String(text == null ? '' : text).replace(/\r/g, '');
  if (Buffer.byteLength(t) > NOTE_MAX) throw fail(413, 'a note is at most 200 KB');
  if (!item.note) item.note = path.posix.join('notes', `${item.id}.md`);
  const p = noteFile(file, item, spaceFolder);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, t.replace(/\s+$/, '') + (t.trim() ? '\n' : ''));
  item.updated = today();
  return p;
}
// Points the item at a .md that is already there (an EOD draft a schedule writes).
function notePoint(file, d, id, target, spaceFolder, cwd) {
  const item = need(d, id), abs = path.resolve(cwd || path.dirname(file), String(target || ''));
  const rel = path.relative(path.dirname(file), abs).split(path.sep).join('/');
  notePath(file, rel, spaceFolder);
  if (!fs.existsSync(abs)) throw fail(404, `${abs} is not there`);
  item.note = rel;
  item.updated = today();
  return abs;
}

// ---------- what the page and the CLI read ----------
const ORDER = { now: 0, today: 1, week: 2, waiting: 3, watch: 3, later: 4 };
function sorted(items) {
  return items.slice().sort((a, b) => ORDER[a.ring] - ORDER[b.ring] || b.weight - a.weight || String(a.due || '9').localeCompare(String(b.due || '9')) || a.title.localeCompare(b.title));
}
function line(i) {
  return `${i.id}  ${i.ring}${i.due ? ' ' + i.due : ''}  ${i.area}/${i.slice}  w${i.weight}${i.new ? '  new' : ''}  ${i.icon} ${i.title}`;
}
function show(file, i, spaceFolder) {
  const out = [`${i.icon} ${i.title}`, `id: ${i.id}`, `ring: ${i.ring}${i.due ? `   due: ${i.due}` : ''}   slice: ${i.area}/${i.slice}   weight: ${i.weight}${i.effort ? `   effort: ${i.effort}` : ''}${i.new ? '   new (not kept yet)' : ''}${i.stale ? '   stale' : ''}`];
  if (i.next) out.push(`next: ${i.next}`);
  if (i.sub) out.push(`about: ${i.sub}`);
  if (i.people && i.people.length) out.push(`with: ${i.people.join(', ')}`);
  if (i.source) out.push(`from: ${i.source.type}${i.source.ref ? ' ' + i.source.ref : ''}${i.source.when ? ' (' + i.source.when + ')' : ''}`);
  for (const a of i.actions || []) out.push(`action: ${a.label} → ${a.prompt}`);
  if (i.note) {
    out.push(`note: ${noteFile(file, i, spaceFolder)}`);
    const t = noteRead(file, i, spaceFolder).trim();
    if (t) out.push('', t);
  } else out.push('note: none (aimeros radar note ' + i.id + ' "<markdown>")');
  return out;
}

module.exports = {
  RINGS, EFFORTS, fail, check, blank, read, write, today, slug,
  areaOf, areaAdd, areaSet, areaRemove, sliceOf, sliceKey, needSlice, sliceAdd, sliceRename, sliceRemove,
  itemOf, need, add, set, move, done, dismiss, restore, actionAdd, actionClear,
  notePath, noteFile, noteRead, noteWrite, notePoint, picFile, attFile, sorted, line, show,
  KINDS, FEED_DAYS, notify, kindOf, fallbackText, anyItem, feedClear, feedUnclear, feedPrune, feedList, feedLine,
};
