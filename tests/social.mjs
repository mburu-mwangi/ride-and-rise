// End-to-end test of accounts, sync, route maps, friends and privacy rules.
// Runs inside `firebase emulators:exec` (Auth + Firestore emulators, project demo-rr).
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = http.createServer(async (req, res) => {
  try {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const f = path.join(root, p === '/' ? 'index.html' : p);
    if (!f.startsWith(root)) throw new Error('bad path');
    res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
    res.end(await readFile(f));
  } catch { res.writeHead(404); res.end(); }
}).listen(0);
const base = `http://localhost:${server.address().port}/index.html?emu=1`;
await mkdir('shots', { recursive: true });

const errors = [];
let failed = false;
const okLog = [];
const gh = t => String(t).replace(/%/g, '%25').replace(/\r/g, '').replace(/\n/g, '%0A');
const fail = m => { console.error('FAIL:', m); console.log('::error title=Test failed::' + gh(m)); failed = true; };
const ok = m => { console.log('ok:', m); okLog.push(m); };
const browser = await chromium.launch();

async function open(label, native) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  if (native) {
    await ctx.addInitScript(() => {
      const watchers = {}; let n = 0;
      window.__emit = (lat, lon, time) => Object.values(watchers).forEach(cb => cb({ latitude: lat, longitude: lon, accuracy: 6, time }));
      const mocks = {
        BackgroundGeolocation: { addWatcher: async (o, cb) => { watchers[++n] = cb; return String(n); }, removeWatcher: async ({ id }) => { delete watchers[id]; }, openSettings: async () => {} },
        LocalNotifications: { checkPermissions: async () => ({ display: 'granted' }), requestPermissions: async () => ({ display: 'granted' }) },
        App: { addListener: () => ({ remove() {} }), minimizeApp: async () => {} }
      };
      window.Capacitor = { isNativePlatform: () => true, registerPlugin: name => mocks[name] };
    });
  }
  await ctx.route('**/api.open-meteo.com/**', r => { const n = new URL(r.request().url()).searchParams.get('latitude').split(',').length;
    r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ elevation: Array(n).fill(1650) }) }); });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(`[${label}] ${e.message}`));
  page.on('console', m => { const t = m.text(); if (m.type() === 'error' && !/fonts\.g|tile\.openstreetmap|ERR_|Failed to load resource/.test(t)) errors.push(`[${label}] ${t}`); });
  await page.goto(base + '#friends');
  await page.waitForFunction(() => window.RRT, null, { timeout: 15000 });
  return { ctx, page };
}
async function signUp(page, name, un, email) {
  await page.click('[data-a=auth-mode][data-m=up]');
  await page.fill('#aName', name); await page.fill('#aUser', un); await page.fill('#aEmail', email); await page.fill('#aPass', 'test-pass-123');
  await page.click('#aGo');
  await page.waitForSelector(`#meCard :text("@${un}")`, { timeout: 15000 });
}
const uidOf = page => page.evaluate(() => window.RRT.user().uid);
const tryRead = (page, ...p) => page.evaluate(async p => { const { FB, fb } = window.RRT; try { const s = await FB.getDoc(FB.doc(fb.fs, ...p)); return s.exists() ? 'ok' : 'missing'; } catch (e) { return e.code || String(e); } }, p);

try {
  // Two people sign up.
  const A = await open('alice', true), B = await open('bob', false);
  await signUp(A.page, 'Alice', 'alice', 'alice@example.com'); ok('Alice signed up');
  await signUp(B.page, 'Bob', 'bob', 'bob@example.com'); ok('Bob signed up');
  await B.page.waitForSelector('#people :text("@alice")', { timeout: 10000 }); ok('Find people lists Alice for Bob');
  if (await B.page.locator('#people :text("@bob")').count() === 0) ok('Find people leaves out yourself'); else fail('Find people lists yourself');

  // Alice sends a request; Bob accepts.
  await A.page.fill('#fUser', '@Bob'); await A.page.click('#addF button[type=submit]');
  await A.page.waitForSelector('#reqs :text("Waiting for them to accept")', { timeout: 10000 }); ok('request shows as sent for Alice');
  await B.page.waitForSelector('[data-a=fr-accept]', { timeout: 10000 });
  await B.page.screenshot({ path: 'shots/friend-request.png', fullPage: true });
  await B.page.click('[data-a=fr-accept]');
  await B.page.waitForSelector('#flist :text("Alice")', { timeout: 10000 });
  await A.page.waitForSelector('#flist :text("Bob")', { timeout: 10000 }); ok('friend request accepted on both sides');

  // Alice records a 1.8 km ride through the Android background GPS service (20 m every 4 s = 18 km/h).
  await A.page.click('nav.tabs a[data-tab=track]');
  await A.page.click('[data-a=start]'); await A.page.waitForTimeout(500);
  let lat = -1.2500, lon = 36.8800; const t0 = Date.now();
  for (let i = 0; i <= 90; i++) { await A.page.evaluate(([a, b, t]) => window.__emit(a, b, t), [lat, lon, t0 + i * 4000]); lat += 0.00018; lon += (i % 20 < 10 ? 0.00004 : -0.00004); await A.page.waitForTimeout(15); }
  await A.page.waitForTimeout(400);
  const liveKm = parseFloat(await A.page.textContent('#lDist'));
  if (liveKm > 1.7 && liveKm < 1.95) ok(`live distance ${liveKm} km (expected ~1.82)`); else fail(`live distance ${liveKm}, expected ~1.82`);
  if (await A.page.isVisible('#liveMap.leaflet-container')) ok('live route map shows while recording'); else fail('live route map not shown');
  await A.page.screenshot({ path: 'shots/live-map.png', fullPage: true });
  await A.page.click('[data-a=finish]'); await A.page.click('[data-a=f-save]');
  await A.page.click('.sheet [data-a=sheet-close]');
  await A.page.waitForTimeout(1500);

  // Alice opens the ride: full route, GPS point count, splits.
  await A.page.click('nav.tabs a[data-tab=progress]');
  await A.page.click('#history .row.tap');
  await A.page.waitForSelector('#actMap .leaflet-overlay-pane path', { timeout: 10000 });
  const own = await A.page.textContent('.sheet');
  if (/GPS points recorded/.test(own)) ok('ride detail shows GPS points'); else fail('no GPS point summary');
  const splitRows = await A.page.locator('.sheet table.split tbody tr').count();
  if (splitRows === 1) ok('1 km split listed'); else fail(`expected 1 split row, got ${splitRows}`);
  if (/Start and finish hidden/.test(own)) fail('owner should see the full route'); else ok('owner sees full route');
  await A.page.screenshot({ path: 'shots/ride-detail.png', fullPage: true });
  await A.page.click('.sheet [data-a=sheet-close]');
  const aUid = await uidOf(A.page), bUid = await uidOf(B.page);
  const actId = await A.page.evaluate(() => [...window.RRT.items().values()].find(o => o.kind === 'act').id);

  // Bob sees it in the feed, route trimmed.
  await B.page.waitForSelector('#ffeed .row.tap', { timeout: 15000 });
  const feedTxt = await B.page.textContent('#ffeed');
  if (/Alice: Ride/.test(feedTxt) && /Route map/.test(feedTxt)) ok('Bob sees Alice’s ride with a route'); else fail('feed missing ride: ' + feedTxt);
  await B.page.click('#ffeed .row.tap');
  await B.page.waitForSelector('#actMap .leaflet-overlay-pane path', { timeout: 10000 });
  if (/Start and finish hidden/.test(await B.page.textContent('.sheet'))) ok('friend view hides start and finish'); else fail('friend view not marked as trimmed');
  await B.page.screenshot({ path: 'shots/friend-ride.png', fullPage: true });
  await B.page.click('.sheet [data-a=sheet-close]');
  const board = await B.page.textContent('#board');
  if (/Alice/.test(board) && /Bob \(you\)/.test(board)) ok('weekly leaderboard lists both'); else fail('leaderboard: ' + board);
  const trimmed = await B.page.evaluate(([u, id]) => { const { FB, fb } = window.RRT; return FB.getDoc(FB.doc(fb.fs, 'users', u, 'feed', id)).then(s => s.data().route.length); }, [aUid, actId]);
  const full = await A.page.evaluate(([u, id]) => { const { FB, fb } = window.RRT; return FB.getDoc(FB.doc(fb.fs, 'users', u, 'routes', id)).then(s => s.data().p.length); }, [aUid, actId]);
  if (trimmed < full) ok(`shared route is shorter than the private one (${trimmed} < ${full} chars)`); else fail('shared route not trimmed');

  // Privacy rules.
  const r1 = await tryRead(B.page, 'users', aUid, 'items', actId), r2 = await tryRead(B.page, 'users', aUid, 'routes', actId), r3 = await tryRead(B.page, 'users', aUid, 'items', 'profile');
  if (r1 === 'permission-denied' && r2 === 'permission-denied' && r3 === 'permission-denied') ok('friend cannot read private items, full routes or weight'); else fail(`friend private reads: ${r1} ${r2} ${r3}`);
  const C = await open('carol', false); await signUp(C.page, 'Carol', 'carol', 'carol@example.com');
  const r4 = await tryRead(C.page, 'users', aUid, 'feed', actId);
  if (r4 === 'permission-denied') ok('non-friend cannot read the feed'); else fail('non-friend feed read: ' + r4);
  const r5 = await C.page.evaluate(async ([a, b]) => { const { FB, fb } = window.RRT; const pid = a < b ? a + '_' + b : b + '_' + a; try { await FB.updateDoc(FB.doc(fb.fs, 'friendships', pid), { status: 'accepted' }); return 'ok'; } catch (e) { return e.code; } }, [aUid, bUid]);
  if (r5 !== 'ok') ok('stranger cannot change someone else’s friendship'); else fail('stranger changed a friendship');
  const r6 = await C.page.evaluate(async () => { const { FB, fb } = window.RRT; try { await FB.setDoc(FB.doc(fb.fs, 'usernames', 'alice'), { uid: window.RRT.user().uid }); return 'ok'; } catch (e) { return e.code; } });
  if (r6 === 'permission-denied') ok('usernames cannot be stolen'); else fail('username overwrite: ' + r6);

  // Find people: Carol adds Alice from the list, then hides herself from it.
  await C.page.waitForSelector('#people [data-a=pp-add][data-u=alice]', { timeout: 10000 });
  await C.page.click('#people [data-a=pp-add][data-u=alice]');
  await C.page.waitForSelector('#people :text("Requested")', { timeout: 10000 });
  await A.page.click('nav.tabs a[data-tab=friends]');
  await A.page.waitForSelector('#reqs :text("Carol")', { timeout: 10000 }); ok('friend request sent from Find people');
  await C.page.uncheck('#listMe'); await C.page.waitForTimeout(800);
  const listed = await B.page.evaluate(async () => { const { FB, fb } = window.RRT; const s = await FB.getDocs(FB.query(FB.collection(fb.fs, 'profiles'), FB.where('listed', '==', true))); return s.docs.map(d => d.data().username).sort().join(','); });
  if (listed === 'alice,bob') ok('someone who hides from Find people is not listed'); else fail('listed profiles: ' + listed);
  const all = await B.page.evaluate(async () => { const { FB, fb } = window.RRT; try { await FB.getDocs(FB.collection(fb.fs, 'profiles')); return 'ok'; } catch (e) { return e.code; } });
  if (all === 'permission-denied') ok('nobody can list every profile'); else fail('unfiltered profile list: ' + all);

  // Sync: Alice signs in on the web on another device.
  const A2 = await open('alice-web', false);
  await A2.page.fill('#aEmail', 'alice@example.com'); await A2.page.fill('#aPass', 'test-pass-123'); await A2.page.click('#aGo');
  await A2.page.waitForSelector('#meCard :text("@alice")', { timeout: 15000 });
  await A2.page.click('nav.tabs a[data-tab=progress]');
  await A2.page.waitForSelector('#history .row.tap', { timeout: 15000 }); ok('ride synced to Alice’s second device');
  await A2.page.click('#history .row.tap');
  await A2.page.waitForSelector('#actMap .leaflet-overlay-pane path', { timeout: 15000 }); ok('full route loads from the cloud on the second device');
  await A2.page.click('.sheet [data-a=sheet-close]');

  // Unfriend: Bob loses access.
  await B.page.click('[data-a=fr-remove]'); await B.page.click('.sheet [data-a=fr-del]');
  await B.page.waitForSelector('#flist :text("No friends yet")', { timeout: 10000 });
  const r7 = await tryRead(B.page, 'users', aUid, 'feed', actId);
  if (r7 === 'permission-denied') ok('after unfriending, the feed is closed'); else fail('after unfriend read: ' + r7);

  // Sign out clears the device copy.
  await A2.page.click('nav.tabs a[data-tab=friends]'); await A2.page.click('#meCard [data-a=signout]'); await A2.page.click('[data-a=signout-yes]');
  await A2.page.waitForSelector('#authF', { timeout: 10000 });
  const left = await A2.page.evaluate(() => [...window.RRT.items().values()].length);
  if (left === 0) ok('sign out removes the device copy'); else fail(`${left} items left after sign out`);
} catch (e) {
  fail('test stopped: ' + (e && e.message));
}

await browser.close(); server.close();
if (errors.length) fail('script errors:\n  ' + errors.join('\n  '));
console.log('::notice title=Passed checks::' + gh(okLog.join('\n') || 'none'));
console.log(failed ? 'SOCIAL TEST FAILED' : 'SOCIAL TEST PASSED');
process.exit(failed ? 1 : 0);
