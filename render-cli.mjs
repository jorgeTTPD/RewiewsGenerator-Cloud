import { spawn } from 'node:child_process';
import { readFile, writeFile, copyFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { homedir } from 'node:os';

const num = s => (s === undefined || s === '' ? 0 : Number(s));
const scores = String(process.env.SCORES || '').split(',').map(num).filter(n => !Number.isNaN(n));
const labels = (process.env.LANG || 'es') === 'en'
  ? ['Identity', 'Lyrics', 'Instrumental', 'Vocals', 'Production']
  : ['Identidad', 'Letra', 'Instrumental', 'Voz', 'Producción'];
const mode = process.env.MODE || 'song-detail';

let cover = process.env.COVER || '';
if (cover && !/^https?:/i.test(cover)) {
  try {
    const p = resolve(cover);
    const buf = await readFile(p);
    const ext = p.split('.').pop().toLowerCase().replace('jpg', 'jpeg');
    cover = `data:image/${ext};base64,${buf.toString('base64')}`;
  } catch { cover = ''; }
}

let audio = '';
if (process.env.AUDIO) {
  const src = resolve(process.env.AUDIO);
  try {
    const dest = join(homedir(), 'Music', basename(src));
    await copyFile(src, dest);
    audio = basename(src);
  } catch {}
}

const quality = process.env.QUALITY || '2k';
const aspectBase = process.env.ASPECT || '1:1';
const aspect = quality === 'hd' ? aspectBase : `${aspectBase}@${quality}`;
const auto = process.env.AUTO !== 'false';
const score = auto && scores.length ? (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1) : (process.env.SCORE || '7');

const cfg = {
  mode, style: mode === 'song' ? 'song' : 'song',
  title: process.env.TITLE || 'Untitled', artist: process.env.ARTIST || '',
  cover, album: process.env.ALBUM || '', year: process.env.YEAR || '',
  score, auto: mode === 'song' ? undefined : auto,
  aspects: mode === 'song' ? undefined : labels.slice(0, 5).map((label, i) => ({ label, score: scores[i] ?? 7 })),
  take: process.env.OPINION || '', panel: process.env.PANEL || 'dark',
  duration: process.env.DURATION || (mode === 'song' ? '40' : '25'),
  aspect, audio, audioStart: process.env.AUDIO_START || '0', tracks: [],
};

const port = 3200 + Math.floor(Math.random() * 600);
const server = spawn(process.execPath, ['server.js'], {
  cwd: process.cwd(),
  env: { ...process.env, PORT: String(port), ALLOW_4K: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stdout.on('data', d => process.stdout.write(`[server] ${d}`));
server.stderr.on('data', d => process.stderr.write(`[server] ${d}`));

async function waitReady() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`http://localhost:${port}/`); if (r.ok) return; } catch {}
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error('server no arrancó');
}
await waitReady();
const out = process.env.OUT || 'render.mp4';
await writeFile('render-request.json', JSON.stringify(cfg));
const code = await new Promise((resolve, reject) => {
  const c = spawn('curl', ['-s', '-X', 'POST', '-H', 'Content-Type: application/json',
    '--data-binary', '@render-request.json', '-o', out, '-w', '%{http_code}',
    `http://localhost:${port}/api/render`]);
  let txt = '';
  c.stdout.on('data', d => { txt += d; });
  c.on('error', reject);
  c.on('exit', () => resolve(txt.trim()));
});
server.kill();
if (code !== '200') throw new Error('render HTTP ' + code + ': ' + (await readFile(out, 'utf8').catch(() => '')));
console.log('render listo:', out);
