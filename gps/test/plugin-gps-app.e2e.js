// The GPS plugin inside the native iPhone app, on AimerOS's own test harness (a scratch herdr-core and server:
// nothing of the user's is touched). There the app reads the position, not the page: it hands each fix to the
// page while the page is alive, and posts it to AimerOS itself, also with the screen locked. So the agent is
// told the turns while no pane shows, and the pane that comes back says none of them again.
//
// The app here is a stand-in: an object in the page that keeps what it is told (window.aimerosShell), and
// this file posting the fixes where the app would. Nothing is real: the town is made up and stands in the
// open sea (test/fixtures/fake-osm.js), and the map servers are that fixture.
//
//   AIMEROS_REPO=~/repos/aimeros node --test --test-concurrency=1 test/plugin-gps-app.e2e.js
//   GPS_SHOTS=<folder>    also saves screenshots there
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const fake = require('./fixtures/fake-osm.js');

const REPO = process.env.AIMEROS_REPO || path.join(os.homedir(), 'repos', 'aimeros');
const { open } = require(path.join(REPO, 'test', 'e2e', 'harness'));
const PLUGIN = path.join(__dirname, '..');
const BIN = path.join(REPO, 'bin', 'aimeros');
const HEARD = path.join(os.tmpdir(), `am-gps-app-e2e-${process.pid}.txt`);
const STANDIN = path.join(REPO, 'test', 'fixtures', 'plugins', 'claude');
const SHOTS = process.env.GPS_SHOTS;
let t, page, agent, osm, S;
const cli = (...args) => new Promise((ok, no) => {
  execFile(process.execPath, [BIN, ...args], { env: { ...t.env, HC_TERMINAL_ID: agent }, cwd: t.folder }, (err, stdout, stderr) => (err ? no(new Error(stderr || err.message)) : ok(stdout.trim())));
});
const FRAME = '#view .pane.on.plugin iframe';
const frame = () => page.frameLocator(FRAME);
const until = async (f, what, ms = 10000) => {
  for (const end = Date.now() + ms; Date.now() < end;) { try { const v = await f(); if (v) return v; } catch {} await new Promise((r) => setTimeout(r, 60)); }
  assert.fail(`never: ${what}`);
};
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const heard = () => { try { return fs.readFileSync(HEARD, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
const st = () => frame().locator('body').evaluate(() => window.__gps.state());
const near = (a, b, tol = 1e-5) => Math.abs(a - b) <= tol;
const backend = async () => (await fetch(`${t.url}/api/plugins/gps/state`)).json();
const settings = (s) => fetch(`${t.url}/api/plugin/settings`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'gps', settings: s }) });
const shot = async (name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
const posted = () => page.evaluate(() => window.posted.splice(0).filter((m) => m.type.startsWith('position')));
// What the app does with a reading: to AimerOS itself, always; to the page, while the page is alive.
let names = [];
async function phone(lat, lon, { speed = null, heading = null, awake = true } = {}) {
  const fix = { lat, lon, accuracy: 8, heading, speed, altitude: null, at: Date.now() };
  const r = await fetch(`${t.url}/api/device/position`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fix, for: names }) });
  assert.strictEqual(r.status, 200);
  if (awake) await page.evaluate((m) => window.aimerosShell.receive(m), { type: 'position', fix });
  return (await r.json()).keep;
}
const lock = () => page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
const unlock = () => page.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); });

test.before(async () => {
  fs.rmSync(HEARD, { force: true });
  osm = await fake.start();
  Object.assign(process.env, { AIMEROS_GPS_PACE_MS: '0', AIMEROS_GPS_OFF_MS: '1', AIMEROS_GPS_REROUTE_MS: '1', AIMEROS_GPS_TELL_MS: '0' });
  t = await open({ spaces: [{ name: '🚲 Ride', tabs: 1, argv: [process.execPath, STANDIN, HEARD] }] });
  page = t.page; S = t.spaces[0].id;
  agent = t.spaces[0].tabs[0].terminal;
  fs.symlinkSync(PLUGIN, path.join(t.pluginsDir, 'gps'));
  await t.api('/api/plugin/enable', { id: 'gps' });
  assert.strictEqual((await settings(osm.settings)).status, 200);
  // The app around the page: it says it reads the position, and keeps what the page tells it. The browser's
  // own geolocation is counted, to see it is never asked.
  await page.addInitScript(() => {
    window.posted = [];
    window.aimerosShell = { position: true, post: (m) => window.posted.push(m) };
    window.__watched = 0;
    if (navigator.geolocation) navigator.geolocation.watchPosition = () => { window.__watched++; return 1; };
  });
  await page.reload();
  await page.waitForSelector('body[data-ready="1"]');
  await page.evaluate((x) => AM.select(x), { conv: agent, mode: 'chat' });
  await until(async () => {
    const fg = ((await t.hc.call('terminal.get', { terminal: agent })) || {}).foreground || {};
    return /(^|[\s/])claude(\s|$)/.test([fg.name, ...(fg.argv || [])].join(' '));
  }, 'hc sees the stand-in agent', 20000);
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
});
test.after(async () => { if (t) await t.stop(); if (osm) await osm.stop(); fs.rmSync(HEARD, { force: true }); });

test('inside the app the pane asks the app for the position, in this plugin\'s name; the browser is never asked', async () => {
  await t.api('/api/pane/open', { space: S, target: 'plugin:gps/map' });
  await page.waitForSelector(FRAME);
  const told = await until(async () => { const p = await posted(); return p.length && p; }, 'the app is told to read the position');
  assert.deepStrictEqual(told, [{ type: 'position.start', high: true, for: ['gps'] }]);
  names = told[0].for;
  assert.strictEqual(await page.evaluate(() => window.__watched), 0);
  await until(async () => (await st()).status === 'Waiting for your position…', 'the pane waits for the app');
});

test('the app\'s fix is the position: the pane draws it and says where it comes from, and where says it too', async () => {
  assert.strictEqual(await phone(0.004, 0.004, { speed: 5, heading: 90 }), true, 'the plugin wants the next one');
  await until(async () => (await st()).geo === 'ok', 'the fix reaches the pane');
  await until(async () => (await st()).src === 'Position: from the app, also with the screen locked', 'the pane says it is the app\'s');
  const s = await st();
  assert.ok(near(s.fix.lat, 0.004) && near(s.fix.lon, 0.004) && !s.remote && s.status === null, JSON.stringify([s.fix, s.status]));
  assert.strictEqual((await backend()).fix.source, 'app');
  assert.match(await cli('gps', 'where'), /^Position: 0\.00400, 0\.00400 \(±8 m\), fix (now|\d+ s ago)\nSource: the phone's app, which goes on with the screen locked\nNear: /);
  const box = await frame().locator('#src').boundingBox(), attr = await frame().locator('#attr').boundingBox();
  assert.ok(box.y + box.height <= attr.y + 1, 'above the map credit, not over it');
  await shot('app-1-source');
});

test('with the screen off the agent is still told the turn, once; the pane that comes back hears of it and does not say it again', async () => {
  assert.match(await cli('gps', 'route', 'Padaria', 'Aurora'), /\nNext: in 900 m, turn left onto Rua Sete\n/);
  await until(async () => (await st()).route, 'the route reaches the pane');
  await lock(); // the page is frozen: the app goes on alone
  await pause(200);
  assert.deepStrictEqual(await posted(), [], 'a locked screen stops nothing');
  assert.strictEqual(await phone(0.004, 0.0048, { speed: 10, heading: 90, awake: false }), true);
  assert.deepStrictEqual(heard().filter((l) => l.startsWith('🧭 GPS: In ')), [], 'too far ahead yet');
  await phone(0.004, 0.0072, { speed: 10, heading: 90, awake: false });
  const line = await until(() => heard().find((l) => l.startsWith('🧭 GPS: In ')), 'the turn is told to the agent');
  assert.match(line, /^🧭 GPS: In 550 m, turn left onto Rua Sete\. 2\.1 km and 3 min to go, ETA \d\d:\d\d\. /);
  assert.ok(!(await st()).spoke.includes(1), 'the pane knew nothing of it');
  // The user takes the phone out: the page is told to start again, and the pane posts what it hears.
  await unlock();
  assert.deepStrictEqual(await until(async () => { const p = await posted(); return p.length && p; }, 'the app is asked again'), [{ type: 'position.start', high: true, for: ['gps'] }]);
  await phone(0.004, 0.0075, { speed: 10, heading: 90 });
  await until(async () => (await st()).spoke.includes(1), 'the pane hears which turn was told');
  assert.strictEqual((await st()).banner.text, 'Turn left onto Rua Sete');
  await phone(0.004, 0.008, { speed: 10, heading: 90 });
  await pause(1300);
  assert.strictEqual(heard().filter((l) => l.includes('turn left onto Rua Sete')).length, 1, 'a turn is told once');
  await shot('app-2-turn');
});

test('behind another pane the app goes on, and so does the agent: the arrival is told', async () => {
  await t.api('/api/pane/open', { space: S, target: 'plugin:gps/map' }); // still the one in front
  await page.evaluate((x) => AM.select(x), { conv: agent, mode: 'chat' });
  await phone(0.012, 0.0179, { speed: 3, heading: 90 });
  await phone(0.012, 0.018, { speed: 0 });
  await until(() => heard().find((l) => l.startsWith('🧭 GPS: arrived at Padaria Aurora')), 'the arrival is told');
  assert.strictEqual((await backend()).trip.arrived, true);
});

test('the pane closed: the app is told to stop, and the console stayed clean', async () => {
  await posted();
  const id = await page.locator('#view .pane.plugin').first().getAttribute('data-pane');
  await t.api('/api/pane/close', { space: S, pane: id });
  await until(async () => { const p = await posted(); return p.length && p; }, 'the app is told').then((p) => assert.deepStrictEqual(p, [{ type: 'position.stop' }]));
  assert.strictEqual(await page.evaluate(() => window.__watched), 0);
  assert.deepStrictEqual(t.errors, []);
});
