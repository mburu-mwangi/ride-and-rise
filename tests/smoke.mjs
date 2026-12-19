// Smoke test for Ride & Rise, run by GitHub Actions before each Android build.
// Simulates GPS movement in Chrome and in a mocked Android (Capacitor) shell,
// and fails on any script error.
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.mp4': 'video/mp4', '.webm': 'video/webm', '.css': 'text/css', '.webmanifest': 'application/manifest+json' };
const server = http.createServer(async (req, res) => {
  try {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const f = path.join(root, p === '/' ? 'index.html' : p);
    if (!f.startsWith(root)) throw new Error('bad path');
    res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
    res.end(await readFile(f));
  } catch { res.writeHead(404); res.end(); }
}).listen(0);
const base = `http://localhost:${server.address().port}/index.html`;
await mkdir('shots', { recursive: true });

const errors = [];
const okLog = [];
const gh = t => String(t).replace(/%/g, '%25').replace(/\r/g, '').replace(/\n/g, '%0A');
const fail = m => { console.error('FAIL:', m); console.log('::error title=Test failed::' + gh(m)); process.exitCode = 1; };
const ok = m => { console.log('ok:', m); okLog.push(m); };
const browser = await chromium.launch();

async function newPage(native, realConfig) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, geolocation: { latitude: -1.2921, longitude: 36.8219, accuracy: 8 }, permissions: ['geolocation'] });
  // Keep tests away from the real Firebase project unless a check asks for it.
  // Stand-in for the elevation service: a steady 3% climb going north, so a ride's climb is known.
  await ctx.route('**/api.open-meteo.com/**', r => { const la = new URL(r.request().url()).searchParams.get('latitude').split(',').map(Number);
    r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ elevation: la.map(v => Math.round((1600 + (v + 1.2921) * 111320 * 0.03) * 10) / 10) }) }); });
  if (!realConfig) await ctx.route('**/firebase-config.js', r => r.fulfill({ contentType: 'text/javascript', body: 'window.RR_FIREBASE={apiKey:""};' }));
  if (native) {
    await ctx.addInitScript(() => {
      const watchers = {}; let n = 0;
      window.__emit = (lat, lon, accuracy = 6, time = Date.now()) => Object.values(watchers).forEach(cb => cb({ latitude: lat, longitude: lon, accuracy, time }));
      window.__watchers = () => Object.keys(watchers).length;
      const mocks = {
        BackgroundGeolocation: { addWatcher: async (o, cb) => { watchers[++n] = cb; window.__opts = o; return String(n); }, removeWatcher: async ({ id }) => { delete watchers[id]; }, openSettings: async () => {} },
        LocalNotifications: { checkPermissions: async () => ({ display: 'prompt' }), requestPermissions: async () => ({ display: 'granted' }) },
        App: { addListener: () => ({ remove() {} }), minimizeApp: async () => {} },
        // A pretend watch sharing heart rate over Bluetooth.
        BluetoothLe: { initialize: async () => {}, requestDevice: async () => ({ deviceId: 'AA:BB', name: 'Forerunner 265' }), connect: async () => {}, disconnect: async () => {},
          addListener: async (k, cb) => { (window.__ble ||= {})[k] = cb; return { remove() { delete window.__ble[k]; } }; }, startNotifications: async () => {} },
        // A pretend Health Connect holding two watch workouts and one of the app's own.
        Health: { isAvailable: async () => ({ available: true }), requestAuthorization: async () => ({ readAuthorized: ['workouts', 'heartRate'], writeAuthorized: ['distance', 'calories'] }),
          openHealthConnectSettings: async () => {},
          queryWorkouts: async () => { const h = Date.now() - 3 * 3600e3, d = Date.now() - 26 * 3600e3; return { workouts: [
            { workoutType: 'cycling', duration: 1800, totalDistance: 9000, totalEnergyBurned: 250, startDate: new Date(h).toISOString(), endDate: new Date(h + 1800e3).toISOString(), sourceId: 'com.garmin.android.apps.connectmobile', sourceName: 'Garmin Venu 3', platformId: 'w1' },
            { workoutType: 'strengthTraining', duration: 1200, totalEnergyBurned: 120, startDate: new Date(d).toISOString(), endDate: new Date(d + 1200e3).toISOString(), sourceId: 'com.sec.android.app.shealth', sourceName: 'com.sec.android.app.shealth', platformId: 'w2' },
            { workoutType: 'running', duration: 900, startDate: new Date(d + 5e6).toISOString(), endDate: new Date(d + 5.9e6).toISOString(), sourceId: 'io.github.mburumwangi.rideandrise', platformId: 'w3' }] }; },
          readSamples: async ({ startDate }) => ({ samples: Array.from({ length: 60 }, (_, i) => ({ value: 120 + (i % 10), startDate: new Date(Date.parse(startDate) + i * 30e3).toISOString() })) }),
          saveSample: async o => { (window.__hcSaved ||= []).push(o); } }
      };
      window.__bleHr = b => Object.entries(window.__ble || {}).forEach(([k, cb]) => { if (k.startsWith('notification|')) cb({ value: '00 ' + b.toString(16).padStart(2, '0') }); });
      window.Capacitor = { isNativePlatform: () => true, registerPlugin: name => mocks[name] };
    });
  }
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push((native ? '[native] ' : '[web] ') + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/fonts\.g/.test(m.text())) errors.push((native ? '[native] ' : '[web] ') + m.text()); });
  return { ctx, page };
}
const dist = async page => parseFloat(await page.textContent('#lDist'));

// 1. Every tab renders.
{
  const { ctx, page } = await newPage(false);
  for (const v of ['today', 'track', 'workouts', 'stretch', 'friends', 'progress']) {
    await page.goto(base + '#' + v); await page.waitForTimeout(400);
    await page.screenshot({ path: `shots/${v}.png`, fullPage: true });
    const w = await page.evaluate(() => document.documentElement.scrollWidth);
    if (w > 390) fail(`${v} is wider than the phone screen (${w}px)`); else ok(`${v} renders, fits 390px`);
  }
  await ctx.close();
}

// 2. Browser GPS: move ~12 m per second and check distance accumulates.
{
  const { ctx, page } = await newPage(false);
  await page.goto(base + '#track'); await page.waitForTimeout(300);
  await page.click('[data-a=start]'); await page.waitForTimeout(1200);
  let lat = -1.2921;
  for (let i = 0; i < 25; i++) { lat += 0.000108; await ctx.setGeolocation({ latitude: lat, longitude: 36.8219, accuracy: 8 }); await page.waitForTimeout(1000); }
  await page.waitForTimeout(500);
  const d = await dist(page), gps = await page.textContent('#gps span');
  await page.screenshot({ path: 'shots/track-web-riding.png' });
  if (await page.isVisible('#liveMap.leaflet-container')) ok('live route map shows in Chrome'); else fail('live route map missing in Chrome');
  if (d >= 0.2 && d <= 0.4) ok(`browser GPS distance ${d} km (expected ~0.29)`); else fail(`browser GPS distance ${d} km, expected ~0.29. GPS line: ${gps}`);
  await page.click('[data-a=finish]'); await page.waitForTimeout(300);
  const v = parseFloat(await page.inputValue('#fKm'));
  if (Math.abs(v - d) < 0.06) ok(`finish sheet pre-filled with ${v} km`); else fail(`finish sheet shows ${v}, live showed ${d}`);
  const rec = +(await page.getAttribute('#fMin', 'data-sec'));
  await page.click('[data-a=f-save]'); await page.waitForTimeout(300);
  const dur = await page.evaluate(() => JSON.parse(localStorage.getItem('rideRise.items.v1') || '[]').find(o => o.kind === 'act')?.dur);
  if (dur === rec && dur % 60 !== 0) ok(`ride saved with exact time ${dur} s`); else fail(`ride time saved as ${dur} s, recorded ${rec} s`);
  // Hills: the route climbs about 8 m (0.28 km at 3%), which adds calories.
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('rideRise.items.v1') || '[]').find(o => o.kind === 'act')?.up != null, null, { timeout: 5000 }).catch(() => {});
  const h = await page.evaluate(() => JSON.parse(localStorage.getItem('rideRise.items.v1') || '[]').find(o => o.kind === 'act'));
  const kc = Math.round(87 * 9.81 * (h.up || 0) / 0.25 / 4184);
  if (h.up >= 5 && h.up <= 12 && h.kc === kc && h.kc > 0 && h.es === 'dem') ok(`ride climb ${h.up} m adds ${h.kc} kcal`); else fail('ride climb wrong: ' + JSON.stringify({ up: h.up, kc: h.kc, es: h.es, kcal: h.kcal }));
  if (/climbing/.test(await page.textContent('#asH'))) ok('saved sheet mentions the climb'); else fail('saved sheet does not mention the climb: ' + await page.textContent('#asH'));
  await page.screenshot({ path: 'shots/saved.png' });
  await page.click('[data-a=sheet-close]');
  await page.goto(base + '#progress'); await page.waitForTimeout(300);
  if ((await page.textContent('#history')).includes('Ride')) ok('ride saved to history'); else fail('ride missing from history');
  await page.click('#history .row.tap'); await page.waitForSelector('.sheet .elev svg', { timeout: 5000 }).catch(() => {});
  const det = await page.textContent('.sheet');
  if (await page.isVisible('.sheet .elev svg') && /m up/.test(det) && /climbed/.test(det)) ok('ride detail shows the height profile and climb'); else fail('ride detail has no height profile');
  await page.screenshot({ path: 'shots/ride-hills.png', fullPage: true });
  await ctx.close();
}

// 3. Android shell: background GPS plugin feeds positions; also the screen-locked case.
{
  const { ctx, page } = await newPage(true);
  await page.goto(base + '#track'); await page.waitForTimeout(300);
  await page.click('[data-a=start]'); await page.waitForTimeout(800);
  if (await page.evaluate(() => window.__watchers()) === 1) ok('native background watcher started'); else fail('native watcher not started');
  const opts = await page.evaluate(() => window.__opts);
  if (opts && opts.backgroundMessage) ok('watcher has background notification text'); else fail('watcher missing backgroundMessage (would stop when screen locks)');
  let lat = -1.2921;
  for (let i = 0; i < 30; i++) { lat += 0.00009; await page.evaluate(([a]) => window.__emit(a, 36.8219), [lat]); await page.waitForTimeout(650); }
  const d = await dist(page);
  if (d >= 0.25 && d <= 0.36) ok(`native GPS distance ${d} km (expected ~0.30)`); else fail(`native GPS distance ${d}, expected ~0.30`);
  const note = await page.textContent('#trackNote');
  if (/pocket/.test(note)) ok('Android note shown'); else fail('Android note not shown');
  await page.screenshot({ path: 'shots/track-native.png' });
  await page.click('[data-a=finish]'); await page.click('[data-a=f-save]'); await page.waitForTimeout(300);
  if (await page.evaluate(() => window.__watchers()) === 0) ok('native watcher stopped after save'); else fail('native watcher still running after save');
  await page.goto(base + '#progress'); await page.waitForTimeout(300);
  if (await page.isHidden('#getApp')) ok('download card hidden inside the app'); else fail('download card shown inside the app');
  await ctx.close();
}

// 3a. Noisy city GPS: a 1 km straight ride at 18 km/h with phone-like wobble (steady drift from
// buildings plus jitter, one fix a second). Smoothing should keep the distance close to 1 km.
{
  const { ctx, page } = await newPage(true);
  await page.goto(base + '#track'); await page.waitForTimeout(300);
  await page.click('[data-a=start]'); await page.waitForTimeout(800);
  const km = await page.evaluate(() => {
    let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, g = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
    const m = 1 / 111320, t0 = Date.now(); let dx = 0, dy = 0;
    for (let i = 0; i <= 200; i++) { dx = dx * .9 + g() * 3; dy = dy * .9 + g() * 3;
      window.__emit(-1.2921 + (dy + g() * 4) * m, 36.8219 + (i * 5 + dx + g() * 4) * m, 15, t0 + i * 1000); }
    return document.querySelector('#lDist').textContent;
  });
  await page.waitForTimeout(400);
  const d = parseFloat(await page.textContent('#lDist'));
  if (d >= 0.9 && d <= 1.15) ok(`noisy city GPS: ${d} km for a 1 km ride`); else fail(`noisy city GPS measured ${d} km for a 1 km ride`);
  await ctx.close();
}

// 3e. Auto-pause: ride, stop at a junction for 14 s, ride on. The stop is left off the clock and the
// GPS wobble while standing isn't counted.
{
  const { ctx, page } = await newPage(false);
  await page.goto(base + '#track'); await page.waitForTimeout(300);
  await page.click('[data-a=start]'); await page.waitForTimeout(1000);
  let lat = -1.2921, lon = 36.8219; const t0 = Date.now();
  for (let i = 0; i < 8; i++) { lat += 0.000108; await ctx.setGeolocation({ latitude: lat, longitude: lon, accuracy: 8 }); await page.waitForTimeout(1000); }
  let paused = '';
  for (let i = 0; i < 14; i++) { await ctx.setGeolocation({ latitude: lat + (i % 2 ? 0.00002 : -0.00002), longitude: lon + (i % 3 - 1) * 0.00002, accuracy: 8 }); await page.waitForTimeout(1000); if (!paused && /Auto-paused/.test(await page.textContent('#lState'))) paused = await page.textContent('#lTime'); }
  const still = await dist(page);
  for (let i = 0; i < 6; i++) { lat += 0.000108; await ctx.setGeolocation({ latitude: lat, longitude: lon, accuracy: 8 }); await page.waitForTimeout(1000); }
  await page.waitForTimeout(300);
  const wall = (Date.now() - t0) / 1000, [mm, ss] = (await page.textContent('#lTime')).split(':').map(Number), sec = mm * 60 + ss, d = await dist(page), state = await page.textContent('#lState');
  if (paused) ok(`auto-paused at a stop (clock held at ${paused})`); else fail('did not auto-pause while standing still');
  if (sec >= 13 && sec <= 22 && wall - sec >= 8) ok(`moving time ${sec} s of ${Math.round(wall)} s`); else fail(`auto-pause time: clock ${sec} s, wall ${Math.round(wall)} s`);
  if (still <= 0.12 && d >= 0.13 && d <= 0.2 && /in progress/.test(state)) ok(`resumed by itself, ${d} km`); else fail(`auto-pause distance: ${still} km while stopped, ${d} km at the end, state "${state}"`);
  // Switched off, a stop keeps the clock running.
  await page.uncheck('#apOn'); await page.waitForTimeout(200);
  for (let i = 0; i < 10; i++) { await ctx.setGeolocation({ latitude: lat, longitude: lon + (i % 2) * 0.00002, accuracy: 8 }); await page.waitForTimeout(1000); }
  if (!/Auto-paused/.test(await page.textContent('#lState'))) ok('auto-pause can be switched off'); else fail('auto-paused although switched off');
  await ctx.close();
}

// 4. Watch heart rate in Chrome (Web Bluetooth): live bpm, and calories from it once birth year and sex are set.
{
  const { ctx, page } = await newPage(false);
  await page.addInitScript(() => {
    const ch = { _cb: null, set oncharacteristicvaluechanged(f) { this._cb = f; }, startNotifications: async () => {} };
    window.__hr = b => ch._cb && ch._cb({ target: { value: new DataView(new Uint8Array([0, b]).buffer) } });
    navigator.bluetooth = { requestDevice: async () => ({ name: 'Polar H10', gatt: { connected: true, connect: async () => ({ getPrimaryService: async () => ({ getCharacteristic: async () => ch }) }), disconnect() {} } }) };
  });
  await page.goto(base + '#progress'); await page.waitForTimeout(300);
  await page.fill('#pBy', '1990'); await page.selectOption('#pSex', 'm'); await page.click('#prof button[type=submit]'); await page.waitForTimeout(200);
  await page.goto(base + '#track'); await page.waitForTimeout(300);
  await page.click('#hrBtn'); await page.waitForTimeout(300);
  await page.evaluate(() => setInterval(() => window.__hr(140), 400));
  await page.click('[data-a=start]'); await page.waitForTimeout(1000);
  let lat = -1.2921;
  for (let i = 0; i < 10; i++) { lat += 0.000108; await ctx.setGeolocation({ latitude: lat, longitude: 36.8219, accuracy: 8 }); await page.waitForTimeout(1000); }
  const shown = await page.isVisible('#hrLine') && (await page.textContent('#lHr')) === '140';
  if (shown) ok('live heart rate shows on the Track tab'); else fail('live heart rate not shown');
  await page.screenshot({ path: 'shots/track-hr.png' });
  await page.click('[data-a=finish]'); await page.waitForTimeout(200); await page.click('[data-a=f-save]'); await page.waitForTimeout(1500);
  const o = await page.evaluate(() => JSON.parse(localStorage.getItem('rideRise.items.v1') || '[]').find(o => o.kind === 'act'));
  const want = Math.round((-55.0969 + 0.6309 * 140 + 0.1988 * 75 + 0.2017 * (new Date().getFullYear() - 1990)) / 4.184 * o.dur / 60);
  if (o.kb === 'hr' && o.hr === 140 && o.kcal === want && !o.kc) ok(`ride calories from heart rate: ${o.kcal} kcal at 140 bpm`); else fail('heart-rate calories wrong: ' + JSON.stringify({ kb: o.kb, hr: o.hr, kcal: o.kcal, want, kc: o.kc }));
  await ctx.close();
}

// 4a. Watch files: a GPX run, a TCX ride and a FIT walk (with a ZIP around it, as Garmin exports).
{
  const { ctx, page } = await newPage(false);
  await page.goto(base + '#progress'); await page.waitForTimeout(300);
  const day = Date.now() - 2 * 86400e3, iso = t => new Date(t).toISOString(), m = 1 / 111320;
  const pts = (t0, n, step) => Array.from({ length: n }, (_, i) => ({ t: t0 + i * 1000, lat: -1.30 + i * step * m, lon: 36.80, ele: 1650 + i * 0.05, hr: 130 }));
  const gpx = `<?xml version="1.0"?><gpx version="1.1" creator="Watch" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1"><trk><name>Morning Run</name><type>running</type><trkseg>${pts(day, 300, 3).map(p => `<trkpt lat="${p.lat}" lon="${p.lon}"><ele>${p.ele}</ele><time>${iso(p.t)}</time><extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>${p.hr}</gpxtpx:hr></gpxtpx:TrackPointExtension></extensions></trkpt>`).join('')}</trkseg></trk></gpx>`;
  const t2 = day + 3600e3;
  const tcx = `<?xml version="1.0"?><TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities><Activity Sport="Biking"><Id>${iso(t2)}</Id><Lap StartTime="${iso(t2)}"><TotalTimeSeconds>600</TotalTimeSeconds><DistanceMeters>3000</DistanceMeters><Calories>99</Calories><Track>${pts(t2, 600, 5).map(p => `<Trackpoint><Time>${iso(p.t)}</Time><Position><LatitudeDegrees>${p.lat}</LatitudeDegrees><LongitudeDegrees>${p.lon}</LongitudeDegrees></Position><AltitudeMeters>${p.ele}</AltitudeMeters></Trackpoint>`).join('')}</Track></Lap></Activity></Activities></TrainingCenterDatabase>`;
  // FIT: record messages (time, position, heart rate) and a session (walking, 400 s, 500 m, 55 kcal).
  const t3 = day + 7200e3, fitT = t => Math.round((t - 631065600000) / 1000), by = [];
  const u8 = v => by.push(v & 255), u16 = v => { u8(v); u8(v >> 8); }, u32 = v => { u16(v & 65535); u16(v >>> 16); };
  u8(0x40); u8(0); u8(0); u16(20); u8(4); [[253, 4, 0x86], [0, 4, 0x85], [1, 4, 0x85], [3, 1, 2]].forEach(f => f.forEach(u8));
  for (let i = 0; i < 400; i += 2) { u8(0); u32(fitT(t3 + i * 1000)); u32(Math.round((-1.25 + i * 1.25 * m) * 2147483648 / 180)); u32(Math.round(36.85 * 2147483648 / 180)); u8(110); }
  u8(0x41); u8(0); u8(0); u16(18); u8(4); [[5, 1, 0], [8, 4, 0x86], [9, 4, 0x86], [11, 2, 0x84]].forEach(f => f.forEach(u8));
  u8(1); u8(11); u32(400000); u32(50000); u16(55);
  const body = Buffer.from(by), hdr = Buffer.alloc(12); hdr[0] = 12; hdr[1] = 16; hdr.writeUInt16LE(2100, 2); hdr.writeUInt32LE(body.length, 4); hdr.write('.FIT', 8);
  const fit = Buffer.concat([hdr, body, Buffer.alloc(2)]);
  const zl = await import('node:zlib'), comp = zl.deflateRawSync(fit), nm = Buffer.from('12345.fit'), lh = Buffer.alloc(30);
  lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(fit.length, 22); lh.writeUInt16LE(nm.length, 26);
  const zip = Buffer.concat([lh, nm, comp]);
  await page.setInputFiles('#impAct', [{ name: 'run.gpx', mimeType: 'application/gpx+xml', buffer: Buffer.from(gpx) }, { name: 'ride.tcx', mimeType: 'application/xml', buffer: Buffer.from(tcx) }, { name: 'walk.zip', mimeType: 'application/zip', buffer: zip }]);
  await page.waitForSelector('[data-a=imp-go]', { timeout: 5000 }).catch(() => {});
  const rows = await page.locator('.sheet .imp').count();
  await page.screenshot({ path: 'shots/import.png' });
  await page.click('[data-a=imp-go]'); await page.waitForTimeout(1500);
  const acts = await page.evaluate(() => JSON.parse(localStorage.getItem('rideRise.items.v1') || '[]').filter(o => o.kind === 'act' && o.src === 'file').sort((a, b) => a.start - b.start));
  const g = acts.map(o => `${o.type} ${o.km.toFixed(2)}km ${o.dur}s ${o.kcal}kcal ${o.kb || '-'} hr${o.hr || 0} rt${o.rt || 0}`).join(' | ');
  if (rows === 3 && acts.length === 3) ok('3 watch files read (GPX, TCX, FIT in a ZIP)'); else fail(`watch files: ${rows} listed, ${acts.length} imported: ${g}`);
  const [r1, r2, r3] = acts;
  if (r1 && r1.type === 'run' && Math.abs(r1.km - 0.9) < 0.05 && r1.hr === 130 && r1.rt) ok('GPX run: distance, heart rate and route'); else fail('GPX import: ' + g);
  if (r2 && r2.type === 'ride' && Math.abs(r2.km - 3) < 0.01 && r2.dur === 600 && r2.kcal === 99 && r2.kb === 'watch') ok('TCX ride: the watch’s distance, time and calories'); else fail('TCX import: ' + g);
  if (r3 && r3.type === 'walk' && Math.abs(r3.km - 0.5) < 0.01 && r3.dur === 400 && r3.kcal === 55 && r3.hr === 110) ok('FIT walk from a ZIP: sport, totals and heart rate'); else fail('FIT import: ' + g);
  await page.setInputFiles('#impAct', [{ name: 'run.gpx', mimeType: 'application/gpx+xml', buffer: Buffer.from(gpx) }]); await page.waitForTimeout(500);
  if (/Already in your log/.test(await page.textContent('.sheet'))) ok('importing the same file again is flagged'); else fail('duplicate import not flagged');
  await ctx.close();
}

// 4b. Android app: heart rate from a watch over Bluetooth, and Health Connect in both directions.
{
  const { ctx, page } = await newPage(true);
  await page.goto(base + '#progress'); await page.waitForTimeout(300);
  await page.click('#devHr [data-a=hr-on]'); await page.waitForTimeout(300);
  await page.evaluate(() => window.__bleHr(152)); await page.waitForTimeout(100);
  if (/Forerunner 265/.test(await page.textContent('#devHr')) && /152/.test(await page.textContent('#devHr'))) ok('Android: watch heart rate over Bluetooth'); else fail('Android Bluetooth heart rate: ' + await page.textContent('#devHr'));
  await page.click('#devHc [data-a=hc-on]'); await page.waitForTimeout(1200);
  const it = await page.evaluate(() => JSON.parse(localStorage.getItem('rideRise.items.v1') || '[]'));
  const ride = it.find(o => o.hc === 'w1'), wo = it.find(o => o.hc === 'w2'), own = it.find(o => o.hc === 'w3');
  if (ride && ride.type === 'ride' && ride.km === 9 && ride.kcal === 250 && ride.dev === 'Garmin Venu 3' && ride.hr === 125 && wo && wo.kind === 'wo' && wo.name === 'Strength Training' && !own) ok('Health Connect brings in a watch ride and a strength workout, skips its own'); else fail('Health Connect import: ' + JSON.stringify({ ride, wo, own }));
  await page.check('#hcw'); await page.waitForTimeout(200);
  await page.screenshot({ path: 'shots/devices-native.png', fullPage: true });
  await page.goto(base + '#track'); await page.waitForTimeout(300);
  await page.click('[data-a=start]'); await page.waitForTimeout(500);
  let lat = -1.2921; for (let i = 0; i < 16; i++) { lat += 0.00005; await page.evaluate(([a]) => window.__emit(a, 36.8219), [lat]); await page.waitForTimeout(500); }
  await page.click('[data-a=finish]'); await page.waitForTimeout(200); await page.click('[data-a=f-save]'); await page.waitForTimeout(1500);
  const saved = await page.evaluate(() => window.__hcSaved || []);
  if (saved.some(x => x.dataType === 'distance' && x.unit === 'meter' && x.value > 50) && saved.some(x => x.dataType === 'calories' && x.value > 0)) ok('ride sent to Health Connect (distance and calories)'); else fail('Health Connect write: ' + JSON.stringify(saved));
  await ctx.close();
}

// 3c. Before a ride: the Track tab warms up GPS and says when it's precise.
{
  const { ctx, page } = await newPage(false);
  await ctx.setGeolocation({ latitude: -1.2921, longitude: 36.8219, accuracy: 40 });
  await page.goto(base + '#track'); await page.waitForTimeout(1500);
  const rough = await page.textContent('#gps span');
  await ctx.setGeolocation({ latitude: -1.2921, longitude: 36.8219, accuracy: 6 }); await page.waitForTimeout(1500);
  const good = await page.textContent('#gps span'), green = await page.getAttribute('#gps', 'class');
  if (/Finding precise GPS/.test(rough) && /GPS ready/.test(good) && /\bon\b/.test(green)) ok('GPS ready signal before a ride'); else fail(`GPS warm-up messages: "${rough}" then "${good}" (${green})`);
  await ctx.close();
}

// 3d. Rough first fixes (40 m) are left out of the route and distance until GPS is precise.
{
  const { ctx, page } = await newPage(true);
  await page.goto(base + '#track'); await page.waitForTimeout(300);
  await page.click('[data-a=start]'); await page.waitForTimeout(800);
  const msg = await page.evaluate(() => { const m = 1 / 111320, t0 = Date.now();
    for (let i = 0; i < 20; i++) window.__emit(-1.2921, 36.8219 + i * 5 * m, 40, t0 + i * 1000);
    return document.querySelector('#gps span').textContent; });
  await page.waitForTimeout(400);
  const d0 = parseFloat(await page.textContent('#lDist'));
  await page.evaluate(() => { const m = 1 / 111320, t0 = Date.now() + 20000;
    for (let i = 0; i <= 40; i++) window.__emit(-1.2921, 36.8219 + (100 + i * 5) * m, 6, t0 + i * 1000); });
  await page.waitForTimeout(400);
  const d1 = parseFloat(await page.textContent('#lDist'));
  if (d0 === 0 && d1 >= 0.15 && d1 <= 0.25) ok(`rough start fixes skipped, then ${d1} km counted`); else fail(`start lock: ${d0} km during rough fixes, then ${d1} km (expected ~0.2)`);
  await ctx.close();
}

// 3b. Without a Firebase config, Friends explains it isn't switched on and nothing breaks.
{
  const { ctx, page } = await newPage(false);
  await page.goto(base + '#friends'); await page.waitForTimeout(300);
  if (/switched on yet/.test(await page.textContent('#friendsBody'))) ok('Friends tab handles missing config'); else fail('Friends tab without config looks wrong');
  await ctx.close();
}
{
  const { ctx, page } = await newPage(false, true);
  await page.goto(base + '#friends'); await page.waitForTimeout(1500);
  if (await page.isVisible('#authF')) ok('with the real config, Friends shows the sign-in form'); else fail('real config: no sign-in form: ' + (await page.textContent('#friendsBody')).slice(0, 120));
  await page.screenshot({ path: 'shots/friends-signin.png', fullPage: true });
  await ctx.close();
}

// 4. Guided workout and stretches.
{
  const { ctx, page } = await newPage(false);
  await page.goto(base + '#workouts'); await page.waitForTimeout(300);
  // Arms starts with arm circles, which uses the stick-figure demo.
  await page.click('[data-a=plan][data-id=arms]'); await page.waitForTimeout(500);
  await page.screenshot({ path: 'shots/workout-ready.png' });
  const demoA = await page.innerHTML('#plDemo'); await page.waitForTimeout(400);
  if ((await page.locator('#plDemo svg path').count()) > 0 && demoA !== await page.innerHTML('#plDemo')) ok('exercise demo animates'); else fail('exercise demo missing or not moving');
  for (let i = 0; i < 4; i++) { await page.locator('#player [data-a=pl-skip], #player [data-a=pl-next]').first().click(); await page.waitForTimeout(250); }
  await page.screenshot({ path: 'shots/workout-step.png' });
  await page.click('[data-a=pl-quit]'); await page.click('[data-a=pl-endno]');
  // Full body starts with jumping jacks, which has a real video clip.
  await page.click('[data-a=plan][data-id=full]'); await page.waitForTimeout(1500);
  const vid = await page.evaluate(() => { const v = document.querySelector('#plDemo video'); return v ? { ok: v.readyState >= 2 && !v.error, credit: !!document.querySelector('.pl-cred a') } : null; });
  if (vid && vid.ok && vid.credit) ok('exercise video plays, with credit'); else fail('exercise video did not play: ' + JSON.stringify(vid));
  await page.click('[data-a=pl-quit]'); await page.click('[data-a=pl-endno]');
  if (await page.isHidden('#player')) ok('workout player opens, steps and closes'); else fail('workout player did not close');
  await page.goto(base + '#stretch'); await page.waitForTimeout(300);
  await page.click('[data-a=rout][data-id=ride]'); await page.waitForTimeout(400);
  await page.screenshot({ path: 'shots/stretch.png' });
  if (await page.isVisible('#player')) ok('post-ride stretches start'); else fail('stretches did not start');
  if ((await page.locator('#plDemo svg path').count()) > 0) ok('stretch demo shows'); else fail('stretch demo missing');
  await ctx.close();
}

await browser.close(); server.close();
if (errors.length) { fail('script errors:\n  ' + errors.join('\n  ')); }
console.log('::notice title=Passed checks::' + gh(okLog.join('\n') || 'none'));
console.log(process.exitCode ? 'SMOKE TEST FAILED' : 'SMOKE TEST PASSED');
