#!/usr/bin/env node
/**
 * Prova de fum real de l'app d'escriptori (Electron).
 *
 * Aixeca un servidor local que fa d'xbox.com i engega l'app amb XCAT_SMOKE=1. Dins d'Electron, main.mjs fa els
 * fluxos reals: actualitzar les consoles, preparar el catàleg del Núvol i els botons «Torna-ho a provar» i
 * «Torna a l'inici» de la pantalla d'error. No cal internet.
 *
 *   node desktop/test/electron-smoke.mjs     (o npm run test:smoke des de l'arrel)
 */
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(__dirname, '..');

function electronBinary() {
  if (process.env.ELECTRON_BIN) return process.env.ELECTRON_BIN;
  const base = path.join(desktop, 'node_modules', 'electron', 'dist');
  if (process.platform === 'win32') return path.join(base, 'electron.exe');
  if (process.platform === 'darwin') return path.join(base, 'Electron.app', 'Contents', 'MacOS', 'Electron');
  return path.join(base, 'electron');
}

const GAMES = [
  { id: '9NBLGGH4R0GS', slug: 'halo-infinite', title: 'Halo Infinite', art: '' },
  { id: '9NBLGGH5F2LJ', slug: 'forza-horizon-5', title: 'Forza Horizon 5', art: '' },
  { id: '9NBLGGH43GPF', slug: 'sea-of-thieves', title: 'Sea of Thieves', art: '' },
  { id: '9NBLGGH4LWZJ', slug: 'minecraft', title: 'Minecraft', art: '' },
];
const CONSOLES = [{ id: 'FD0011223344556', name: 'Xbox Sala', state: 'On', type: 'XboxSeriesX', seenAt: Date.now() }];

const page = (body) => `<!doctype html><html><head><meta charset="utf-8"></head><body><script>${body}</script></body></html>`;
const saveConsoles = page(`window.XcatDesktop && window.XcatDesktop.saveConsoles(${JSON.stringify(CONSOLES)});`);
// Retard breu: la prova pot veure que la capa pròpia és oberta mentre es llegeix el catàleg
const saveCatalog = page(`setTimeout(function () { window.XcatDesktop && window.XcatDesktop.saveCatalog(${JSON.stringify(GAMES)}); }, 300);`);
// Pàgina de partida simulada: el <video> es fa passar per un vídeo que ja es reprodueix
const videoStub = page(`(() => {
  const v = document.createElement('video');
  Object.defineProperty(v, 'paused', { get: () => false });
  Object.defineProperty(v, 'readyState', { get: () => 4 });
  Object.defineProperty(v, 'videoWidth', { get: () => 1280 });
  document.body.appendChild(v);
})();`);
const redirectConsoles = page(`location.replace('/play/consoles');`);

const hits = {};
const server = http.createServer((req, res) => {
  const p = (req.url || '/').split('?')[0];
  hits[p] = (hits[p] || 0) + 1;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (p === '/play') return res.end(saveCatalog);
  if (p === '/play/consoles') return res.end(saveConsoles);
  // El primer intent de llançament torna a la llista (error); el segon ja reprodueix
  if (p === '/play/consoles/launch/FD0011223344556') {
    return res.end(hits[p] === 1 ? redirectConsoles : videoStub);
  }
  if (p.startsWith('/play/consoles/launch/')) return res.end(redirectConsoles);
  // Un joc: el primer intent falla (torna a la llista de consoles); el segon reprodueix
  if (p.startsWith('/play/launch/')) return res.end(hits[p] === 1 ? redirectConsoles : videoStub);
  res.statusCode = 404;
  res.end(page('document.body.textContent = "404";'));
});

async function main() {
  const bin = electronBinary();
  if (!fs.existsSync(bin)) {
    console.error('[smoke] No s\'ha trobat Electron a ' + bin + ' (executa npm install dins desktop/)');
    process.exit(1);
  }
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'xcat-smoke-'));
  const args = [
    '.',
    '--no-sandbox',
    '--host-resolver-rules=MAP www.xbox.com 127.0.0.1, MAP play.xbox.com 127.0.0.1',
  ];
  if (process.env.XCAT_SMOKE_NO_GPU === '1') args.push('--disable-gpu');
  const child = spawn(bin, args, {
    cwd: desktop,
    env: {
      ...process.env,
      XCAT_SMOKE: '1',
      XCAT_USERDATA: userData,
      XCAT_START_URL: `http://www.xbox.com:${port}/play`,
      XCAT_CONSOLES_URL: `http://www.xbox.com:${port}/play/consoles`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { const s = d.toString(); out += s; process.stdout.write(s); });
  child.stderr.on('data', (d) => { const s = d.toString(); err += s; process.stderr.write(s); });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; child.kill(); }, 90000);
  const code = await new Promise((resolve) => child.on('close', (c) => resolve(c)));
  clearTimeout(timer);
  try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) {}
  server.close();
  const ok = !timedOut && code === 0 && out.includes('[smoke] TOT OK');
  if (!ok) {
    console.error(`[smoke] Ha fallat (codi ${code}${timedOut ? ', temps exhaurit' : ''}).`);
    if (err.trim()) console.error(err.trim().split('\n').slice(-15).join('\n'));
    process.exit(1);
  }
  console.log('[smoke] Prova de fum completada.');
}

main().catch((e) => { console.error('[smoke] Error:', e); server.close(); process.exit(1); });
