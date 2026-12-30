// The GPS plugin: a map the user drives by while talking to an agent.
//   views/map.*   the pane: the map (Leaflet), the position, the route, the search
//   views/nav.js  the arithmetic, shared with this file
//   lib/osm.js    the other servers: tiles, geocoding, routes, places (all asked from here, never by the view)
// Here: what the pane and the agents share. The view posts the device's position while it is on screen, and
// the iPhone app sends it through AimerOS also while the screen is locked (`exports.position`); this keeps
// the latest one (in memory only: no track is ever written, and nothing of it is logged), the trip (the
// destination, its route, the pins), and tells the agent of the few things worth saying aloud.
// The camera: when the user turns it on in the pane, an agent that asks to look (`aimeros gps look`) gets one
// picture of what it sees. One file in the plugin's data folder, the latest only: the next one replaces it, it
// is deleted when the camera goes off, and it goes nowhere but to the agent that reads it. No trip is filmed.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const N = require('./views/nav');
const osm = require('./lib/osm');
const { version: VERSION } = require('./plugin.json');

const FRESH = 20 * 1000; // a fix this young is "where the user is now"
const USABLE = 10 * 60 * 1000; // one this old still says roughly where, and the answer says how old it is
const OFF_FIXES = 3; // readings in a row off the line before a new route is asked for
const OFF_MS = Number(process.env.AIMEROS_GPS_OFF_MS) || 5000; // …and for at least this long
const REROUTE_GAP = Number(process.env.AIMEROS_GPS_REROUTE_MS) || 15000; // between two routes asked because of it
const TELL_GAP = process.env.AIMEROS_GPS_TELL_MS != null ? Number(process.env.AIMEROS_GPS_TELL_MS) : 20 * 1000; // between two turns told to the agent
// The position has two sources. A pane posts what its page reads, only while it is on screen. The iPhone app
// reads it itself, also with the screen locked, and AimerOS hands each fix to `exports.position`. While the
// app's are coming, a pane's own are not the position (they are the same phone, or an older place).
const APP_FRESH = Number(process.env.AIMEROS_GPS_APP_FRESH_MS) || 15 * 1000;
const PANE_FRESH = Number(process.env.AIMEROS_GPS_PANE_FRESH_MS) || 5 * 1000; // what a pane said of itself (followed, speaking) holds this long
// How long the app is asked to go on reading behind the screen: this long after the plugin was last used (a
// pane on screen, a verb), and, with a route under way, this long after the user last moved.
const USE_MS = Number(process.env.AIMEROS_GPS_USE_MS) || 20 * 60 * 1000;
const IDLE_MS = Number(process.env.AIMEROS_GPS_IDLE_MS) || 45 * 60 * 1000;
const PINS_MAX = 40;
const LOOK_WAIT = Number(process.env.AIMEROS_GPS_LOOK_MS) || 6000; // how long `look` waits for the pane's picture
const FRAME_KEEP = Number(process.env.AIMEROS_GPS_FRAME_KEEP_MS) || 60 * 1000; // a picture nobody replaced is deleted after this
const FRAME_MAX = 1024 * 1024; // bytes of one picture
const CAM_GRACE = Number(process.env.AIMEROS_GPS_CAM_GRACE_MS) || 10 * 1000; // a pane that went away may come back (a tunnel) before its camera counts as off
const PAUSED_MAX = 10 * 60 * 1000; // a pane hidden for longer than this has left: its camera counts as off

let C = null, O = null;
const S = {
  fix: null, // { lat, lon, accuracy, heading, speed, at, got, source: 'app' | 'pane', pane, follow, voice }: memory only
  pane: null, // { id, follow, voice, at }: the pane that last posted, and what it said of itself
  used: 0, // when a pane on screen or a verb last had use for the position
  moved: null, // { p, at }: where the user last was some way off the place before, and when: memory only
  released: false, // the app was told its fixes are no longer needed
  trip: { dest: null, route: null, pins: [], by: null, arrived: false, error: null },
  rev: 0, routing: null, hint: null, progress: null,
  off: 0, offSince: 0, lastReroute: 0,
  told: { steps: new Set(), last: 0, first: true, rerouted: 0 },
  watchers: new Set(),
  cam: null, // { view, pane, paused, pausedAt, frame: { n, got, taken, width, height, bytes } | null }: the camera the user turned on
  lookers: new Set(), // the `look`s waiting for a picture
};
const fail = (status, message) => Object.assign(new Error(message), { status });
const set = () => C.settings();
const lang = () => (set().lang === 'pt' ? 'pt' : 'en');
const units = () => (set().units === 'imperial' ? 'imperial' : 'metric');
const coord = (v, max) => { const n = Number(v); return Number.isFinite(n) && Math.abs(n) <= max ? n : null; };
const point = (o) => {
  const given = (v) => v != null && v !== '' && typeof v !== 'boolean';
  const lat = o && given(o.lat) ? coord(o.lat, 90) : null, lon = o && given(o.lon) ? coord(o.lon, 180) : null;
  if (lat == null || lon == null) throw fail(400, 'need lat and lon');
  return { lat, lon };
};
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const label = (s, n = 80) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
const fromPane = (req) => { if (!req || !req.headers || !req.headers.origin) throw fail(403, 'only the GPS pane, in a browser, may do that'); };

// ---------- the trip, kept across a restart: the destination and the pins, never the position ----------
const file = () => path.join(C.dataDir, 'trip.json');
function load() {
  try {
    const t = JSON.parse(fs.readFileSync(file(), 'utf8'));
    if (t && typeof t === 'object') Object.assign(S.trip, { dest: t.dest && typeof t.dest === 'object' ? { ...point(t.dest), name: label(t.dest.name, 160) } : null, pins: Array.isArray(t.pins) ? t.pins.filter((p) => p && coord(p.lat, 90) != null && coord(p.lon, 180) != null).slice(0, PINS_MAX) : [], by: typeof t.by === 'string' ? t.by : null });
  } catch {}
}
function save() {
  try { fs.writeFileSync(file(), JSON.stringify({ dest: S.trip.dest, pins: S.trip.pins, by: S.trip.by }), { mode: 0o600 }); } catch (e) { C.log.warn('could not keep the trip:', e.code || 'error'); }
}
// What a pane draws: the route without what is worked out again there.
const tripView = () => ({ rev: S.rev, dest: S.trip.dest, route: S.trip.route ? { ...S.trip.route, cum: undefined } : null, pins: S.trip.pins, arrived: S.trip.arrived, routing: !!S.routing, error: S.trip.error });
const fixView = () => (S.fix ? { lat: S.fix.lat, lon: S.fix.lon, accuracy: S.fix.accuracy, heading: S.fix.heading, speed: S.fix.speed, at: S.fix.at, age: Date.now() - S.fix.got, pane: S.fix.pane, source: S.fix.source } : null);
const push = (msg, but) => { for (const w of S.watchers) if (w.pane !== but && !w.s.closed) w.s.send(msg); };
// The app's fixes are coming: they are the position, and a pane's are not.
const appLive = () => !!S.fix && S.fix.source === 'app' && Date.now() - S.fix.got <= APP_FRESH;
// The turns already said for the route as it is now, by the agent or by a pane's own voice: each side hears
// of the other's, so no turn is said twice when the screen goes off or comes back.
const toldView = () => (S.trip.route && !S.trip.arrived ? [...S.told.steps] : []);
function changed({ focus } = {}) {
  S.rev++;
  save();
  push({ t: 'trip', trip: tripView(), focus: focus || null });
}

// ---------- the camera: one picture, the latest ----------
const frameFile = () => path.join(C.dataDir, 'look.jpg');
let frameTimer = null, goneTimer = null, frames = 0; // `frames` counts the pictures kept: a look takes only one that came after it asked
const answer = (v) => { for (const l of [...S.lookers]) { S.lookers.delete(l); clearTimeout(l.timer); l.ok(v); } };
// The picture is deleted: the camera went off or behind another pane, or nobody replaced it for a while.
function camForget() {
  clearTimeout(frameTimer);
  if (S.cam) S.cam.frame = null;
  for (const f of [frameFile(), frameFile() + '.new']) { try { fs.rmSync(f, { force: true }); } catch {} }
}
function camDrop() {
  clearTimeout(goneTimer);
  camForget();
  S.cam = null;
  answer(false);
}
function keepFrame(buf, { width, height, age }) {
  const file = frameFile(), now = Date.now();
  fs.writeFileSync(file + '.new', buf, { mode: 0o600 });
  fs.renameSync(file + '.new', file); // whoever reads it reads a whole picture
  S.cam.frame = { n: ++frames, got: now, taken: now - age, width, height, bytes: buf.length };
  clearTimeout(frameTimer);
  frameTimer = setTimeout(camForget, FRAME_KEEP);
  frameTimer.unref();
  answer(true);
}
// The pane that holds the camera stopped listening: its page was closed, or the device lost the network for
// a moment. It is given a little time to come back.
function camGone(view) {
  clearTimeout(goneTimer);
  goneTimer = setTimeout(() => { if (S.cam && S.cam.view === view && !S.cam.paused && ![...S.watchers].some((w) => w.view === view)) camDrop(); }, CAM_GRACE);
  goneTimer.unref();
}
const CAM_OFF = 'The camera is off. Only the user turns it on: the camera button on the map, in the GPS pane of the device that moves. Ask them to, if seeing the way would help; you cannot.';
const CAM_HIDDEN = 'The camera is on, but the GPS pane is not on screen on that device, so it sees nothing now. It looks again by itself when the user is back on the map.';
// → the picture an agent asked for: the pane is told to send what the camera sees now, and is waited for.
async function look() {
  let c = S.cam;
  if (c && c.paused && Date.now() - c.pausedAt > PAUSED_MAX) { camDrop(); c = null; }
  if (!c) throw fail(409, CAM_OFF);
  if (c.paused) throw fail(409, CAM_HIDDEN);
  const before = frames;
  const got = new Promise((ok) => { const l = { ok }; l.timer = setTimeout(() => { S.lookers.delete(l); ok(null); }, LOOK_WAIT); S.lookers.add(l); });
  for (const w of S.watchers) if (w.view === c.view && !w.s.closed) w.s.send({ t: 'look' });
  await got;
  if (S.cam !== c) throw fail(409, S.cam && S.cam.paused ? CAM_HIDDEN : `The camera went off before a picture came. ${CAM_OFF}`);
  if (c.paused) throw fail(409, CAM_HIDDEN);
  const f = c.frame;
  if (!f || f.n <= before) throw fail(409, `No picture came from the pane in ${Math.round(LOOK_WAIT / 1000)} s: the device sleeps, its connection is slow, or it is in a call that holds the camera's picture still. ${f ? `The last picture was taken ${ageWords(Date.now() - f.taken)}: too old to answer from.` : 'There is none yet.'} Try again in a moment.`);
  return f;
}

// ---------- the route ----------
async function plan(from, { reroute = false } = {}) {
  const dest = S.trip.dest;
  if (!dest) return null;
  const mine = S.routing = {};
  S.trip.error = null;
  push({ t: 'routing', on: true });
  try {
    const r = await O.route(from, dest);
    if (S.routing !== mine || S.trip.dest !== dest) return null;
    N.measure(r);
    Object.assign(S.trip, { route: r, arrived: false, error: null });
    Object.assign(S, { hint: null, progress: null, off: 0, offSince: 0 });
    S.told.steps = new Set();
    if (reroute) S.lastReroute = Date.now();
    return r;
  } catch (e) {
    if (S.routing === mine) S.trip.error = e.message;
    return null;
  } finally {
    if (S.routing === mine) { S.routing = null; changed(); }
  }
}
function setDest(dest, by) {
  Object.assign(S.trip, { dest, route: null, arrived: false, error: null, by: by || null });
  Object.assign(S, { routing: null, hint: null, progress: null, off: 0, offSince: 0 });
  S.told = { steps: new Set(), last: 0, first: true, rerouted: 0 };
}
const liveFix = (max = FRESH) => (S.fix && Date.now() - S.fix.got <= max ? S.fix : null);

// ---------- what the agent is told ----------
// One short line, typed into the conversation of the agent that opened the pane the user is following, or else
// of the agent whose verb set this route. Rare by design: a turn about a minute ahead, a new route after the
// user left the old one, the arrival. Never when the user turned it off, and never from a pane nobody follows.
// They are made here, from whichever fix is the position, so they go on while no pane shows: the phone
// in a pocket with its screen off, its app sending the fixes.
const SAY = {
  en: { left: (d, t, e) => `${d} and ${t} to go, ETA ${e}`, off: (n) => `off the route: a new one to ${n}`, next: 'Next', arrived: (n) => `arrived at ${n}`, paused: (n) => `no longer following the way to ${n}: the phone has not moved for a while, so its position is not read behind a locked screen any more. It goes on when the GPS pane is opened on the phone`, hint: ' (A turn cue from the GPS pane: say it to the user in a few words. More: aimeros gps where)' },
  pt: { left: (d, t, e) => `faltam ${d} e ${t}, chegada ${e}`, off: (n) => `fora da rota: nova rota para ${n}`, next: 'A seguir', arrived: (n) => `chegada a ${n}`, paused: (n) => `parei de acompanhar o caminho para ${n}: o celular não se move há um tempo, então a posição não é mais lida com a tela travada. Volta quando o painel GPS for aberto no celular`, hint: ' (Aviso do painel GPS: diga ao usuário em poucas palavras. Mais: aimeros gps where)' },
};
function tell(text) {
  const t = S.trip, pane = S.fix && S.fix.pane;
  const whos = [pane ? { pane } : null, t.by ? { terminal: t.by } : null].filter(Boolean);
  const first = S.told.first;
  S.told.first = false;
  (async () => {
    for (const who of whos) { try { await C.tell(who, `🧭 GPS: ${text}${first ? SAY[lang()].hint : ''}`); return; } catch {} }
  })();
}
const telling = (fix) => set().tell !== 'off' && !!fix.follow;
const leftLine = (p) => SAY[lang()].left(N.fmtDist(p.remaining, units(), lang()), N.fmtDur(p.time, lang()), N.eta(Date.now(), p.time));
function cueTell(p, fix) {
  if (set().tell !== 'turns' || !fix.follow || fix.voice) return;
  const r = S.trip.route, s = r.steps[p.next], now = Date.now();
  if (!s || s.type === 'arrive' || !N.isTurn(s) || S.told.steps.has(p.next)) return;
  if (p.toNext > N.ahead(fix.speed, Number(set().tellAhead) || 1000)) return;
  if (p.toNext < 40) { S.told.steps.add(p.next); return; } // too late to be of use
  if (now - S.told.last < TELL_GAP) return;
  S.told.steps.add(p.next);
  const after = r.steps[p.next + 1];
  if (after && after.at - s.at <= 250) S.told.steps.add(p.next + 1); // said in the same breath ("…, then …")
  S.told.last = now;
  tell(`${N.cue(r, p, { lang: lang(), units: units() })}. ${cap(leftLine(p))}.`);
}

// ---------- a fix arrives: from the pane that reads it, or from the phone's app ----------
const num = (v, lo, hi) => { const x = Number(v); return v != null && typeof v !== 'boolean' && v !== '' && Number.isFinite(x) && x >= lo && x <= hi ? x : null; };
const reading = (f) => ({ ...point(f), accuracy: num(f.accuracy, 0, 1e6), heading: num(f.heading, 0, 360), speed: num(f.speed, 0, 200), at: num(f.at, 0, 1e14) || Date.now(), got: Date.now() });
function onFix(fix) {
  S.fix = fix;
  // A pane does not need its own fix back. The app's go to every pane that listens: on another device they
  // are where the phone is, and the pane on the phone has them from its own page already.
  push({ t: 'fix', fix: fixView() }, fix.source === 'pane' ? fix.pane : null);
  const t = S.trip, here = [fix.lat, fix.lon];
  if (!S.moved || N.dist(S.moved.p, here) > Math.max(30, Math.min(fix.accuracy || 0, 100))) S.moved = { p: here, at: fix.got };
  if (t.dest && !t.route && !S.routing && !t.arrived) { plan(here); return; }
  if (!t.route || t.arrived) return;
  const p = S.progress = N.progress(t.route, fix, S.hint);
  S.hint = p.seg;
  if (p.arrived) {
    t.arrived = true;
    changed();
    if (telling(fix)) tell(`${SAY[lang()].arrived(t.dest.name)}.`);
    return;
  }
  if (!N.isOff(p, fix)) { S.off = 0; S.offSince = 0; cueTell(p, fix); return; }
  const now = Date.now();
  S.off++;
  if (!S.offSince) S.offSince = now;
  if (S.off < OFF_FIXES || now - S.offSince < OFF_MS || now - S.lastReroute < REROUTE_GAP || S.routing) return;
  plan(here, { reroute: true }).then((r) => {
    if (!r || !telling(fix) || Date.now() - S.told.rerouted < 60000) return;
    S.told.rerouted = Date.now();
    const q = N.progress(r, fix, null), L = SAY[lang()];
    S.told.steps.add(q.next); S.told.last = Date.now();
    tell(`${L.off(t.dest.name)}, ${leftLine(q)}. ${L.next}: ${N.cue(r, q, { lang: lang(), units: units() }).replace(/^./, (c) => c.toLowerCase())}.`);
  });
}

// ---------- routes ----------
exports.routes = (router, ctx) => {
  C = ctx;
  O = osm.create(ctx, { version: VERSION, pace: process.env.AIMEROS_GPS_PACE_MS != null ? Number(process.env.AIMEROS_GPS_PACE_MS) : 1100 });
  load();
  camForget(); // a picture left by a server that stopped with the camera on

  // A map tile, by way of this server: the view never asks a tile server itself.
  router.get('/tile/:z/:x/:y', async ({ params, res }) => {
    const t = await O.tile(params.z, params.x, String(params.y).replace(/\.\w+$/, ''));
    res.writeHead(200, { 'content-type': t.type, 'content-length': t.body.length, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" });
    res.end(t.body);
  });

  router.get('/state', () => ({ trip: tripView(), fix: fixView() }));
  // What changes while a pane looks on: the trip (a route an agent set, a pin), and the position another
  // device posted.
  router.post('/watch', ({ body, req, res }) => {
    fromPane(req);
    const w = { s: ctx.stream(res), pane: typeof body.pane === 'string' ? body.pane : null, view: label(body.view, 40) || null };
    S.watchers.add(w);
    w.s.onClose(() => { S.watchers.delete(w); if (S.cam && w.view && S.cam.view === w.view) camGone(w.view); });
    w.s.send({ t: 'trip', trip: tripView(), focus: null });
    if (S.fix && S.fix.pane !== w.pane) w.s.send({ t: 'fix', fix: fixView() });
    if (S.lookers.size && S.cam && S.cam.view === w.view) w.s.send({ t: 'look' }); // it came back while an agent waits for a picture
  });

  // The camera, as the pane that has it says: on (the user's tap), behind another pane (`paused`: the app
  // closed it, and opens it again when the pane shows), or off. `view` is one open page of the pane: the same
  // pane on another device is another page, and cannot turn this one's camera off.
  router.post('/camera', ({ body, req }) => {
    fromPane(req);
    const view = label(body.view, 40);
    if (!view) throw fail(400, 'need view');
    if (body.on !== true) { if (S.cam && S.cam.view === view) camDrop(); return { on: false }; }
    if (!S.cam || S.cam.view !== view) { camDrop(); S.cam = { view, pane: label(body.pane, 80) || null, paused: false, pausedAt: 0, frame: null }; }
    const paused = body.paused === true;
    if (paused && !S.cam.paused) { S.cam.pausedAt = Date.now(); camForget(); answer(false); }
    S.cam.paused = paused;
    return { on: true, paused };
  });
  // One picture from that camera, sent when an agent asked to look. It replaces the one before.
  router.post('/frame', ({ body, req }) => {
    fromPane(req);
    if (!S.cam || S.cam.view !== body.view || S.cam.paused) throw fail(409, 'the camera is not on');
    const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+=*)$/.exec(typeof body.jpeg === 'string' ? body.jpeg : '');
    const buf = m ? Buffer.from(m[1], 'base64') : null, n = (v, lo, hi) => { const x = Number(v); return Number.isFinite(x) && x >= lo && x <= hi ? Math.round(x) : null; };
    const width = n(body.width, 1, 10000), height = n(body.height, 1, 10000);
    if (!buf || buf.length < 100 || buf.length > FRAME_MAX || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff || !width || !height) throw fail(400, 'need a JPEG (a data: address), with its width and height');
    keepFrame(buf, { width, height, age: n(body.age, 0, 60000) || 0 });
    return { ok: true };
  });

  S.used = Date.now();

  // The device's position, from the pane that reads it. Kept in memory, the latest only. With it the pane
  // says whether its map follows the user and whether it speaks the turns itself, and which turns it spoke.
  // While the phone's app sends the position this one is not taken: what the pane said of itself still is.
  router.post('/fix', ({ body, req }) => {
    fromPane(req);
    const fix = reading(body.fix || {}), pane = typeof body.pane === 'string' ? body.pane.slice(0, 80) : null;
    const me = S.pane = { id: pane, follow: body.follow === true, voice: body.voice === true, at: fix.got };
    S.used = fix.got;
    if (body.rev === S.rev && Array.isArray(body.spoke) && S.trip.route) for (const i of body.spoke.slice(0, 200)) if (Number.isInteger(i) && i >= 0 && i < S.trip.route.steps.length) S.told.steps.add(i);
    if (!appLive()) onFix({ ...fix, source: 'pane', pane, follow: me.follow, voice: me.voice });
    return { rev: S.rev, source: S.fix.source, told: toldView() };
  });

  router.get('/search', async ({ query }) => {
    const near = query.lat && query.lon ? [point(query).lat, point(query).lon] : liveFix(USABLE) ? [S.fix.lat, S.fix.lon] : null;
    const ll = N.parseLatLon(query.q);
    if (ll) return { places: [{ lat: ll[0], lon: ll[1], name: N.fmtLatLon(ll[0], ll[1]) }] };
    return { places: await O.search(query.q, { near }) };
  });
  router.get('/reverse', async ({ query }) => { const p = point(query); return { name: await O.reverse(p.lat, p.lon).catch(() => null) }; });

  // The pane sets the destination: a search result, a pin, a place held under a finger.
  router.post('/route', async ({ body }) => {
    const p = point(body);
    setDest({ ...p, name: label(body.name, 160) || N.fmtLatLon(p.lat, p.lon) }, null);
    const from = Array.isArray(body.from) && coord(body.from[0], 90) != null && coord(body.from[1], 180) != null ? [Number(body.from[0]), Number(body.from[1])] : liveFix(USABLE) ? [S.fix.lat, S.fix.lon] : null;
    if (from) await plan(from); else changed();
    return tripView();
  });
  router.post('/clear', ({ body }) => { clear(body.what); return tripView(); });
  router.post('/pin', ({ body }) => { pin(point(body), body.label); return tripView(); });
  router.post('/unpin', ({ body }) => { S.trip.pins = S.trip.pins.filter((x) => x.id !== body.id); changed(); return tripView(); });
};

function clear(what) {
  if (what !== 'pins') setDest(null, null);
  if (what !== 'route') S.trip.pins = [];
  changed();
}
function pin(p, text, kind = 'pin') {
  const made = { id: crypto.randomBytes(3).toString('hex'), lat: p.lat, lon: p.lon, label: label(text) || N.fmtLatLon(p.lat, p.lon), kind };
  S.trip.pins = [...S.trip.pins, made].slice(-PINS_MAX);
  return made;
}

// ---------- the verbs ----------
const NO_FIX = 'No position yet. The GPS pane must be open on the device that moves (aimeros gps open), and the user must have allowed its location. In a browser the pane must also be on screen; in the iPhone app it goes on with the screen locked.';
const SOURCE = { app: "the phone's app, which goes on with the screen locked", pane: 'the GPS pane, only while it is on screen' };
const STOPPED = { app: 'the phone stopped sending, and starts again when the GPS pane is opened in its app', pane: 'the pane is hidden or the device sleeps' };
const ageWords = (ms) => (ms < 1500 ? 'now' : ms < 90000 ? `${Math.round(ms / 1000)} s ago` : ms < 5400000 ? `${Math.round(ms / 60000)} min ago` : `${Math.round(ms / 3600000)} h ago`);
const quick = (p, ms) => Promise.race([p, new Promise((ok) => { const t = setTimeout(() => ok(null), ms); t.unref(); })]).catch(() => null);
function routeLines(r, p) {
  const L = lang(), U = units(), out = [];
  const left = p ? p.remaining : r.length, time = p ? p.time : r.duration;
  out.push(`Route: to ${r.dest.name} · ${N.fmtDist(left, U, L)}, ${N.fmtDur(time, L)} left · ETA ${N.eta(Date.now(), time)} · by ${r.profile}`);
  const q = p || { next: Math.min(1, r.steps.length - 1), toNext: r.steps[1] ? r.steps[1].at : 0 };
  const s = r.steps[q.next];
  if (s) out.push(`Next: in ${N.fmtDist(q.toNext, U, L)}, ${N.phrase(s, L, r.dest.name)}`);
  const after = r.steps[q.next + 1];
  if (s && after && s.type !== 'arrive') out.push(`Then: in ${N.fmtDist(q.toNext + (after.at - s.at), U, L)}, ${N.phrase(after, L, r.dest.name)}`);
  return out;
}
async function where() {
  const f = S.fix, t = S.trip, out = [];
  if (!f) out.push(NO_FIX);
  else {
    const age = Date.now() - f.got;
    out.push(`Position: ${N.fmtLatLon(f.lat, f.lon)}${f.accuracy != null ? ` (±${Math.round(f.accuracy)} m)` : ''}, fix ${ageWords(age)}${age > FRESH ? ` (${STOPPED[f.source]}: this is where it last was)` : ''}`);
    out.push(`Source: ${SOURCE[f.source]}`);
    const name = await quick(O.reverse(f.lat, f.lon), 6000);
    if (name) out.push(`Near: ${name}`);
    out.push(f.speed != null && f.speed > 0.7 ? `Moving: ${N.fmtSpeed(f.speed, units())}${f.heading != null ? `, heading ${N.compass(f.heading, 'en')} (${Math.round(f.heading)}°)` : ''}` : 'Moving: no (standing still, or the device gives no speed)');
  }
  if (t.arrived && t.dest) out.push(`Route: arrived at ${t.dest.name}`);
  else if (t.route) out.push(...routeLines(t.route, f && Date.now() - f.got <= USABLE ? N.progress(t.route, f, S.hint) : null));
  else if (t.dest) out.push(S.routing ? `Route: to ${t.dest.name}, being worked out` : t.error ? `Route: to ${t.dest.name}, not found: ${t.error}` : `Route: to ${t.dest.name}, waiting for the position`);
  else out.push('Route: none');
  if (S.cam && !S.cam.paused) out.push('Camera: on (aimeros gps look gives a picture of what it sees)');
  if (t.pins.length) out.push(`Pins: ${t.pins.map((p, i) => `${i + 1}) ${p.label} (${N.fmtLatLon(p.lat, p.lon)})${f ? ` ${N.fmtDist(N.dist([f.lat, f.lon], [p.lat, p.lon]), units(), lang())} away` : ''}`).join('; ')}`);
  return out;
}

// Two branches of the same shop: the service orders them as it likes, the driver means the near one. Only places with
// the first match's own name and kind compete, so a street named after a town never beats the town.
function nearestTwin(found, here) {
  const own = (p) => p.name.split(',')[0].toLowerCase(), away = (p) => N.dist(here, [p.lat, p.lon]), first = found[0];
  return found.filter((p) => own(p) === own(first) && p.kind === first.kind).reduce((a, p) => (away(p) < away(a) ? p : a), first);
}
const FAR = 30000; // metres: a place found by its words this far away is worth a question
exports.cli = async (verb, { args, who }, ctx) => {
  C = ctx;
  S.used = Date.now();
  const open = { view: 'map' }, words = args.join(' ').trim();
  switch (verb) {
    case 'open': return { open, out: S.fix ? `Position: ${N.fmtLatLon(S.fix.lat, S.fix.lon)}, fix ${ageWords(Date.now() - S.fix.got)}` : 'The map opens; the position comes once the user allows it on that device.' };
    case 'where': return { out: await where() };
    case 'look': {
      const f = await look();
      return { out: [
        `Picture: ${frameFile()} (${f.width}×${f.height}, taken ${ageWords(Date.now() - f.taken)} by the camera of the device the map is on)`,
        'Read that file to see it. It is the latest picture only: the next look replaces it, and it is deleted when the camera goes off.',
        ...(await where()).filter((l) => !l.startsWith('Camera: ')),
      ] };
    }
    case 'route': {
      if (!words) throw ctx.fail(400, 'aimeros gps route <destination | lat,lon>\n  e.g. aimeros gps route "Rua das Flores 100, Vila Aurora"   or   aimeros gps route -0.0123,0.0456');
      const f = liveFix(USABLE), ll = N.parseLatLon(words), out = [];
      let dest, others = [];
      if (ll) dest = { lat: ll[0], lon: ll[1], name: (await quick(O.reverse(ll[0], ll[1]), 6000)) || N.fmtLatLon(ll[0], ll[1]) };
      else {
        const found = await O.search(words, { near: f ? [f.lat, f.lon] : null });
        if (!found.length) throw ctx.fail(404, `nothing found for "${words}". Try other words, or coordinates: aimeros gps route <lat,lon>`);
        const best = f ? nearestTwin(found, [f.lat, f.lon]) : found[0];
        dest = { lat: best.lat, lon: best.lon, name: best.name };
        others = found.filter((o) => o !== best).slice(0, 3);
      }
      setDest(dest, who && who.terminal);
      if (f) {
        const r = await plan([f.lat, f.lon]);
        if (!r) throw ctx.fail(502, `no route to ${dest.name}: ${S.trip.error || 'the routing server gave none'}`);
        out.push(`Destination: ${dest.name} (${N.fmtLatLon(dest.lat, dest.lon)})`, ...routeLines(r, null));
      } else {
        changed();
        out.push(`Destination: ${dest.name} (${N.fmtLatLon(dest.lat, dest.lon)})`, `Route: waiting for the position. ${NO_FIX}`);
      }
      if (f && !ll && N.dist([f.lat, f.lon], [dest.lat, dest.lon]) > FAR) out.push('Far away: unless the user named that town, this is probably the wrong place. Try another spelling, or add their town, before you announce it.');
      if (others.length) out.push(`Other matches: ${others.map((o) => `${o.name} (${N.fmtLatLon(o.lat, o.lon)})`).join('; ')}`);
      return { open, out };
    }
    case 'near': {
      if (!words) throw ctx.fail(400, 'aimeros gps near "<what>"\n  e.g. aimeros gps near fuel   or   aimeros gps near "padaria"');
      const f = liveFix(USABLE);
      if (!f) throw ctx.fail(409, NO_FIX);
      const t = S.trip, here = [f.lat, f.lon], along = t.route && !t.arrived ? N.progress(t.route, f, S.hint) : null;
      let line = null;
      if (along) { line = [here]; for (let i = along.seg + 1; i < t.route.line.length && t.route.cum[i] - along.along < 30000; i++) line.push(t.route.line[i]); }
      const got = await O.near(words, line && line.length > 1 ? { at: here, line, radius: 400 } : { at: here, radius: 3000 });
      let list = got.places.map((p) => {
        const q = along ? N.progress(t.route, p, null) : null;
        return { ...p, away: N.dist(here, [p.lat, p.lon]), ahead: q ? q.along - along.along : null, off: q ? q.off : null };
      });
      if (along) list = list.filter((p) => p.ahead > -50 && p.off < 600).sort((a, b) => a.ahead - b.ahead); else list.sort((a, b) => a.away - b.away);
      list = list.slice(0, 8);
      S.trip.pins = S.trip.pins.filter((p) => p.kind !== 'poi');
      for (const p of list) pin(p, p.name, 'poi');
      changed({ focus: list.length ? 'pins' : null });
      if (!list.length) return { open, out: `Nothing found for "${words}" ${along ? 'along the next 30 km of the route' : 'within 3 km'}.` };
      const U = units(), L = lang();
      return { open, out: [
        `${list.length} found for "${words}" ${along ? 'along the route' : 'near the position'}, shown as pins:`,
        ...list.map((p, i) => `${i + 1}) ${p.name}: ${along ? `${N.fmtDist(Math.max(0, p.ahead), U, L)} ahead, ${N.fmtDist(p.off, U, L)} off the route` : `${N.fmtDist(p.away, U, L)} away`} (${N.fmtLatLon(p.lat, p.lon)})`),
        'To go to one: aimeros gps route <lat,lon>',
      ] };
    }
    case 'pin': {
      const ll = N.parseLatLon(args[0]);
      if (!ll) throw ctx.fail(400, 'aimeros gps pin <lat,lon> "<label>"\n  e.g. aimeros gps pin -0.0123,0.0456 "Meet here"');
      const made = pin({ lat: ll[0], lon: ll[1] }, args.slice(1).join(' '));
      changed({ focus: made.id });
      return { open, out: `Pinned: ${made.label} (${N.fmtLatLon(made.lat, made.lon)})` };
    }
    case 'clear': {
      if (words && !['route', 'pins'].includes(words)) throw ctx.fail(400, 'aimeros gps clear [route | pins]');
      clear(words || 'all');
      return { out: words === 'pins' ? 'The pins are gone.' : words === 'route' ? 'The route is gone.' : 'The route and the pins are gone.' };
    }
    default: return null;
  }
};

exports.status = () => {
  const s = set();
  try { osm.server(s.geocodeServer, 'Geocoding server'); osm.server(s.routeServer, 'Routing server'); } catch (e) { return { ok: false, text: e.message }; }
  if (!/\{z\}.*\{x\}.*\{y\}|\{z\}.*\{y\}.*\{x\}/.test(String(s.tileServer))) return { ok: false, text: 'Tile server: an address with {z}, {x} and {y}' };
  return { ok: true, text: S.fix ? `Ready · position ${ageWords(Date.now() - S.fix.got)}, from ${S.fix.source === 'app' ? "the phone's app" : 'the pane'}` : 'Ready · no position yet', detail: `The position is read by the pane while it is on screen, or by the iPhone app, which goes on with the screen locked while the plugin has use for it. Only the latest is kept, in memory. The camera is off until you turn it on in the pane${S.cam ? ' (it is on now)' : ''}: one picture at a time, when an agent asks to look, deleted when the camera goes off.` };
};

// ---------- the position from the phone's app ----------
// AimerOS calls this with each fix the iPhone app sends, because the GPS pane asked for the position on that
// phone (docs/plugins.md, "The position behind the screen"). It is the position while it comes, whether or
// not a pane shows: the turns are told from it as from a pane's. A pane on screen still says whether its map
// follows the user and whether it speaks; with none on screen the user is being guided, and nobody speaks
// but the agent. The answer is whether the next fix is wanted: false lets the phone stop reading behind a
// locked screen, and nothing but the user opening the app starts it again.
exports.position = (f, ctx) => {
  C = ctx;
  let fix;
  try { fix = reading(f || {}); } catch { return wanted(Date.now()); }
  const me = S.pane && fix.got - S.pane.at <= PANE_FRESH ? S.pane : null;
  onFix({ ...fix, source: 'app', pane: S.pane ? S.pane.id : null, follow: me ? me.follow : true, voice: me ? me.voice : false });
  return wanted(fix.got);
};
function wanted(now) {
  const t = S.trip, under = !!(t.dest && !t.arrived);
  const keep = now - S.used <= USE_MS || (under && !!S.moved && now - S.moved.at <= IDLE_MS);
  if (keep) S.released = false;
  else if (!S.released) {
    S.released = true;
    if (under && set().tell !== 'off') tell(`${SAY[lang()].paused(t.dest.name)}.`);
  }
  return keep;
}

exports.dispose = () => {
  for (const w of [...S.watchers]) w.s.close();
  S.watchers.clear();
  Object.assign(S, { fix: null, pane: null, moved: null, used: 0, released: false });
  if (C) camDrop();
};

// For the tests: what is held.
exports._state = S;
