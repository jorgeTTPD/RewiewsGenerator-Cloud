import express from 'express';
import { fileURLToPath } from 'node:url';
import { basename, dirname, join } from 'node:path';
import { copyFile, mkdtemp, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright';

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;

// /tmp es tmpfs pequeño: los frames 2K pueden agotarlo (EDQUOT -122). Usar disco.
const RENDERS_ROOT = join(homedir(), '.cache', 'rve-renders');
const MUSIC_DIR = join(homedir(), 'Music');
const DOWNLOADS_DIR = join(homedir(), 'Descargas');
await mkdir(RENDERS_ROOT, { recursive: true });
for (const name of await readdir(RENDERS_ROOT)) {
  if (name.startsWith('job-')) await rm(join(RENDERS_ROOT, name), { recursive: true, force: true }).catch(() => {});
}

app.use(express.json({ limit: '25mb' }));
app.use(express.static(join(__dirname, 'public')));
app.use('/render-tmp', express.static(RENDERS_ROOT));

const UA = 'ratings-video-engine/1.0 (personal project; music metadata via MusicBrainz/CAA)';
const isUuid = s => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

const cache = new Map();
const cacheGet = k => { const v = cache.get(k); if (v && v.exp > Date.now()) return v.val; cache.delete(k); return null; };
const cacheSet = (k, val, ttl = 300000) => cache.set(k, { val, exp: Date.now() + ttl });

function runCmd(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args);
    let err = '';
    p.stderr.on('data', d => { err += d; });
    p.on('error', reject);
    p.on('exit', c => c === 0 ? resolve() : reject(new Error(`${cmd} ${c}: ${err.slice(-300)}`)));
  });
}
async function prepWrappedSlide(item, dir, idx, slideDur, keepAudio = false) {
  const src = String(item.bgVideo || '');
  if (!src) return null;
  const outName = `slide_${idx}.mp4`, out = join(dir, outName);
  if (/^https?:\/\//i.test(src)) {
    const rawBase = join(dir, `raw_${idx}`);
    try {
      const fmt = item.quality === 'best' ? 'best[height<=720][ext=mp4]/best[height<=720]/worst' : 'worst[ext=mp4]/worst';
      await runCmd('yt-dlp', ['--no-warnings', '-f', fmt, '-o', rawBase + '.%(ext)s', src]);
      const raw = (await readdir(dir)).find(f => f.startsWith(`raw_${idx}.`));
      if (!raw) return null;
      await runCmd('ffmpeg', ['-y', '-v', 'error', '-ss', String(Number(item.bgStart) || 0),
        '-t', String(Math.max(2, Math.round(slideDur))), '-i', join(dir, raw),
        '-vf', 'crop=min(iw\\,ih):min(iw\\,ih),scale=540:540',
        ...(keepAudio ? ['-c:a', 'aac', '-b:a', '128k'] : ['-an']),
        '-c:v', 'libx264', '-crf', '28', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart', out]);
      return outName;
    } catch { return null; }
  }
  const name = basename(src);
  for (const p of [src, join(DOWNLOADS_DIR, name), join(MUSIC_DIR, name), join(__dirname, 'assets', name)]) {
    if (await stat(p).then(x => x.isFile()).catch(() => false)) {
      await copyFile(p, out);
      return outName;
    }
  }
  return null;
}

function pickBestRelease(list, groupYear) {
  if (!list || !list.length) return null;
  const scored = list.map(r => {
    let s = 0;
    if (r.status === 'Official') s += 6;
    s += Math.min(12, Number(r['track-count'] || 0) / 8);
    if (r.country === 'US' || r.country === 'GB') s += 1.5;
    if (groupYear && r.date && String(r.date).startsWith(groupYear)) s += 2;
    return { r, s };
  });
  scored.sort((a, b) => b.s - a.s);
  return scored[0].r;
}

const FEAT_RE = /\b(feat\.?|featuring|ft\.?)\b/i;
function withFeats(base, mainArtists, credits) {
  if (!base || FEAT_RE.test(base)) return base;
  const main = new Set((mainArtists || []).map(a => String(a).toLowerCase()));
  const feats = [];
  for (const c of credits || []) {
    const name = (c.artist && c.artist.name) || c.name;
    if (!name || main.has(String(name).toLowerCase())) continue;
    if (!feats.includes(name)) feats.push(name);
  }
  return feats.length ? `${base} (feat. ${feats.join(', ')})` : base;
}

// ── MusicBrainz: serialize requests, >=1.1s apart (their rate limit) ──
let mbLast = 0;
async function mbFetch(url) {
  for (let attempt = 0; ; attempt++) {
    const wait = mbLast + 1100 - Date.now();
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    mbLast = Date.now();
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
    if (r.status === 503 && attempt < 2) { await new Promise(res => setTimeout(res, 1500)); continue; }
    if (!r.ok) throw new Error('musicbrainz ' + r.status);
    return r.json();
  }
}

async function caaCover(mbid) {
  try {
    const r = await fetch(`https://coverartarchive.org/release/${mbid}/`, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
    });
    if (!r.ok) return null;
    const d = await r.json();
    const img = (d.images || []).find(i => i.front) || (d.images || [])[0];
    if (!img) return null;
    return img.thumbnails?.['500'] || img.thumbnails?.large || img.image;
  } catch { return null; }
}

// ── Spotify (optional; only if credentials are set) ──
let spTok = { token: null, exp: 0 };
async function spotifyToken() {
  if (spTok.token && Date.now() < spTok.exp) return spTok.token;
  const cid = process.env.SPOTIFY_CLIENT_ID, sec = process.env.SPOTIFY_CLIENT_SECRET;
  if (!cid || !sec) return null;
  const r = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: 'Basic ' + Buffer.from(cid + ':' + sec).toString('base64'),
    },
    body: 'grant_type=client_credentials',
  });
  if (!r.ok) throw new Error('spotify token ' + r.status);
  const d = await r.json();
  spTok = { token: d.access_token, exp: Date.now() + (d.expires_in - 30) * 1000 };
  return spTok.token;
}

// ── Search: Spotify if configured, else MusicBrainz (no key needed) ──
app.get('/api/search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) return res.json({ results: [] });
  const cached = cacheGet('search:' + q);
  if (cached) return res.json(cached);
  try {
    const tok = await spotifyToken();
    if (tok) {
      const r = await fetch(`https://api.spotify.com/v1/search?q=${encodeURIComponent(q)}&type=album&limit=10`, {
        headers: { Authorization: 'Bearer ' + tok },
      });
      if (!r.ok) throw new Error('spotify search ' + r.status);
      const d = await r.json();
      const response = {
        source: 'spotify',
        results: ((d.albums || {}).items || []).map(a => ({
          kind: 'album', name: a.name,
          artist: (a.artists || []).map(x => x.name).join(', '),
          year: (a.release_date || '').slice(0, 4),
          cover: (a.images || [])[0]?.url || null,
          spotify_id: a.id,
        })),
      };
      cacheSet('search:' + q, response);
      return res.json(response);
    }
    const d = await mbFetch(`https://musicbrainz.org/ws/2/release-group/?query=${encodeURIComponent(q)}&fmt=json&limit=20`);
    const seen = new Set();
    const results = [];
    for (const rg of (d['release-groups'] || [])) {
      if (rg['primary-type'] && !['Album', 'EP'].includes(rg['primary-type'])) continue;
      const artist = (rg['artist-credit'] || []).map(a => a.name || (a.artist && a.artist.name)).join(', ');
      const key = (rg.title + '|' + artist).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      results.push({
        kind: 'album', name: rg.title, artist,
        year: (rg['first-release-date'] || '').slice(0, 4),
        cover: `https://coverartarchive.org/release-group/${rg.id}/front-250`,
        mbid: rg.id, rgid: rg.id, type: rg['primary-type'] || '',
      });
      if (results.length >= 10) break;
    }
    const response = { source: 'musicbrainz', results };
    cacheSet('search:' + q, response);
    res.json(response);
  } catch (e) { res.status(502).json({ error: e.message }); }
});

// ── Song search: grabación + álbum/año desde MusicBrainz ──
app.get('/api/song-search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) return res.json({ results: [] });
  const cached = cacheGet('song:' + q);
  if (cached) return res.json(cached);
  try {
    const d = await mbFetch(`https://musicbrainz.org/ws/2/recording/?query=${encodeURIComponent(q)}&fmt=json&limit=25&inc=artist-credits+releases`);
    const seen = new Set(), results = [];
    for (const r of (d.recordings || [])) {
      const artist = (r['artist-credit'] || []).map(a => a.name || (a.artist && a.artist.name)).join(', ');
      const rels = r.releases || [];
      const own = rels.find(x => String(x.title).toLowerCase() === String(r.title).toLowerCase());
      const dated = rels.find(x => x.date && x.status === 'Official');
      const rel = own || dated || rels[0];
      const album = rel ? rel.title : '';
      const year = rel && rel.date ? String(rel.date).slice(0, 4) : (dated && dated.date ? String(dated.date).slice(0, 4) : '');
      const key = (r.title + '|' + artist + '|' + album).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      results.push({
        name: r.title, artist, album, year,
        cover: rel ? `https://coverartarchive.org/release/${rel.id}/front-500` : null,
        recording_id: r.id,
      });
      if (results.length >= 25) break;
    }
    const norm = x => String(x || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const titleMatch = /recording:"([^"]+)"/.exec(q), artistMatch = /artist:"([^"]+)"/.exec(q);
    const wanted = norm(titleMatch ? titleMatch[1] : q), wantedArtist = norm(artistMatch ? artistMatch[1] : '');
    const tokens = wanted.split(/\s+/).filter(Boolean);
    const rank = r => {
      const name = norm(r.name);
      let sc = 0;
      if (name === wanted) sc += 10;
      else if (name.includes(wanted)) sc += 5;
      else if (tokens.every(t => name.includes(t))) sc += 3;
      if (wantedArtist && norm(r.artist).includes(wantedArtist)) sc += 8;
      if (r.year) sc += 2;
      if (r.album && norm(r.album).includes(name)) sc += 1;
      return sc;
    };
    results.sort((a, b) => rank(b) - rank(a));
    const response = { source: 'musicbrainz', results: results.slice(0, 12) };
    cacheSet('song:' + q, response);
    res.json(response);
  } catch (e) { res.status(502).json({ error: e.message }); }
});

// ── Album detail: MBID (UUID) → MusicBrainz + CAA; else Spotify ──
app.get('/api/album/:id', async (req, res) => {
  const id = req.params.id;
  try {
    if (isUuid(id)) {
      const cachedAlbum = cacheGet('album:' + id);
      if (cachedAlbum) return res.json(cachedAlbum);
      let releaseId = id, rgid = null;
      try {
        const rg = await mbFetch(`https://musicbrainz.org/ws/2/release-group/${id}?fmt=json&inc=releases+artist-credits`);
        rgid = rg.id;
        const best = pickBestRelease(rg.releases || [], (rg['first-release-date'] || '').slice(0, 4));
        if (best) releaseId = best.id;
      } catch {}
      const d = await mbFetch(`https://musicbrainz.org/ws/2/release/${releaseId}?fmt=json&inc=artist-credits+recordings+labels`);
      const cover = await caaCover(releaseId);
      const albumArtists = (d['artist-credit'] || []).map(a => a.name);
      const out = {
        name: d.title,
        artist: albumArtists.join(', '),
        year: (d.date || '').slice(0, 4),
        cover,
        mbid: releaseId,
        rgid,
        tracks: ((d.media || []).flatMap(m => m.tracks || [])).map(t => ({
          name: withFeats(t.title, albumArtists, [
            ...(t['artist-credit'] || []),
            ...((t.recording && t.recording['artist-credit']) || []),
          ]),
          length_ms: t.length,
        })),
      };
      cacheSet('album:' + id, out);
      return res.json(out);
    }
    const tok = await spotifyToken();
    if (!tok) return res.status(400).json({ error: 'Spotify credentials not configured and id is not a MusicBrainz UUID' });
    const r = await fetch(`https://api.spotify.com/v1/albums/${id}`, { headers: { Authorization: 'Bearer ' + tok } });
    if (!r.ok) throw new Error('spotify album ' + r.status);
    const a = await r.json();
    const albumArtists = (a.artists || []).map(x => x.name);
    res.json({
      name: a.name,
      artist: albumArtists.join(', '),
      year: (a.release_date || '').slice(0, 4),
      cover: (a.images || [])[0]?.url || null,
      spotify_id: a.id,
      tracks: ((a.tracks || {}).items || []).map(t => ({
        name: withFeats(t.name, albumArtists, t.artists || []),
        length_ms: t.duration_ms,
      })),
    });
  } catch (e) { res.status(502).json({ error: e.message }); }
});

// ── Audio local: listar archivos de ~/Music ──
app.get('/api/audio-list', async (_req, res) => {
  try {
    const files = (await readdir(MUSIC_DIR)).filter(f => /\.(flac|mp3|wav|m4a|aac|ogg)$/i.test(f)).sort();
    res.json({ files });
  } catch { res.json({ files: [] }); }
});

// ── Render: card.html frames via headless Chromium → ffmpeg MP4 ──
const DIMS = {
  '9:16': [1080, 1920], '1:1': [1080, 1080], '16:9': [1920, 1080],
  '9:16@2k': [1440, 2560], '1:1@2k': [2160, 2160], '16:9@2k': [2560, 1440],
  '9:16@3k': [1620, 2880], '1:1@3k': [3240, 3240], '16:9@3k': [2880, 1620],
  '9:16@4k': [2160, 3840], '1:1@4k': [3840, 3840], '16:9@4k': [3840, 2160],
  '9:16@test': [406, 720], '1:1@test': [540, 540], '16:9@test': [720, 406],
};

app.post('/api/render', async (req, res) => {
  const cfg = req.body || {};
  const [W, H] = DIMS[cfg.aspect] || DIMS['1:1'];
  const isTest = String(cfg.aspect || '').endsWith('@test');
  const is4k = String(cfg.aspect || '').endsWith('@4k');
  if (is4k && process.env.ALLOW_4K !== '1') return res.status(400).json({ error: '4K solo disponible en GitHub Actions' });
  const fps = isTest ? Math.min(20, Number(cfg.fps) || 20)
                     : Math.max(1, Math.min(60, Number(cfg.fps) || 30));
  let dir = null, browser = null, wrappedAudio = null;
  try {
    dir = await mkdtemp(join(RENDERS_ROOT, 'job-'));
    let coverFile = null;
    if (cfg.cover) {
      try {
        const dataMatch = /^data:image\/[^;]+;base64,(.*)$/.exec(cfg.cover);
        if (dataMatch) {
          coverFile = 'cover.img';
          await writeFile(join(dir, coverFile), Buffer.from(dataMatch[1], 'base64'));
        } else {
          const r = await fetch(cfg.cover, { headers: { 'User-Agent': UA } });
          if (r.ok) { coverFile = 'cover.img'; await writeFile(join(dir, coverFile), Buffer.from(await r.arrayBuffer())); }
        }
      } catch {}
    }
    let bgFile = null;
    if (cfg.bgVideo) {
      const name = basename(String(cfg.bgVideo));
      for (const p of [String(cfg.bgVideo), join(DOWNLOADS_DIR, name), join(__dirname, 'assets', name)]) {
        if (await stat(p).then(x => x.isFile()).catch(() => false)) {
          bgFile = 'bg.mp4';
          await copyFile(p, join(dir, bgFile));
          break;
        }
      }
    }
    const jobUrl = '/render-tmp/' + dir.split('/').pop() + '/';
    if (cfg.mode === 'wrapped') {
      const secs = Array.isArray(cfg.sections) && cfg.sections.length
        ? cfg.sections : [{ kind: 'songs', dir: 'lr', duration: cfg.duration, items: cfg.slides || [] }];
      const songClips = [];
      let vi = 0;
      for (const sec of secs) {
        const items = sec.items || [];
        const per = Math.max(1, (Number(sec.duration) || 3) / Math.max(1, items.length));
        for (let i = 0; i < items.length; i++) {
          const item = items[i], idx = vi++;
          const ph = String(item.photo || '');
          const dm = /^data:image\/[^;]+;base64,(.*)$/.exec(ph);
          if (dm) {
            const fn = `photo_${idx}.img`;
            await writeFile(join(dir, fn), Buffer.from(dm[1], 'base64'));
            item.photo = jobUrl + fn;
          } else if (/^https?:\/\//i.test(ph)) {
            try {
              const r = await fetch(ph, { headers: { 'User-Agent': UA } });
              if (r.ok) {
                const fn = `photo_${idx}.img`;
                await writeFile(join(dir, fn), Buffer.from(await r.arrayBuffer()));
                item.photo = jobUrl + fn;
              }
            } catch {}
          }
          const keepAudio = !!item.withAudio && sec.kind === 'songs';
          const f = await prepWrappedSlide(item, dir, idx, per, keepAudio);
          item.bgVideo = f ? jobUrl + f : null;
          if (f && keepAudio) songClips.push(join(dir, f));
        }
      }
      if (songClips.length) {
        try {
          const listFile = join(dir, 'audio_list.txt');
          await writeFile(listFile, songClips.map(f => `file '${f}'`).join('\n'));
          wrappedAudio = join(dir, 'wrapped_audio.wav');
          await runCmd('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', listFile,
            '-af', `apad,atrim=duration=${Math.round((Array.isArray(cfg.sections) ? cfg.sections.reduce((a,s)=>a+(Number(s.duration)||0),0) : Number(cfg.duration)) || 50)}`,
            '-c:a', 'pcm_s16le', wrappedAudio]);
        } catch { wrappedAudio = null; }
      }
    }
    const payload = { ...cfg, cover: coverFile ? jobUrl + coverFile : null,
      bgVideo: bgFile ? jobUrl + bgFile : null, W, H };

    browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    const page = await browser.newPage({ viewport: { width: W, height: H } });
    await page.goto(`http://localhost:${PORT}/card.html?cfg=${encodeURIComponent(JSON.stringify(payload))}`);
    await page.waitForFunction('window.__ready === true', null, { timeout: 20000 });
    const requested = await page.evaluate('window.__animDuration()');
    const duration = Math.max(4, Math.min(cfg.mode === 'wrapped' ? 240 : 60, requested));
    const frames = Math.round(duration * fps);
    const canvas = page.locator('#card');
    const out = join(dir, 'out.mp4');
    let ff4k = null, ff4kDone = null;
    if (is4k) {
      ff4k = spawn('ffmpeg', ['-y', '-f', 'image2pipe', '-framerate', String(fps), '-vcodec', 'mjpeg',
        '-i', '-', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'veryfast',
        '-movflags', '+faststart', out]);
      let err = '';
      ff4k.stderr.on('data', d => { err += d; });
      ff4kDone = new Promise((resolve, reject) => {
        ff4k.on('error', reject);
        ff4k.on('exit', c => c === 0 ? resolve() : reject(new Error('ffmpeg 4K exit ' + c + ': ' + err.slice(-400))));
      });
    }
    for (let i = 0; i < frames; i++) {
      if (i % 60 === 0) console.log(`[render] frame ${i}/${frames}`);
      await page.evaluate(async t => { if (window.seekBg) await window.seekBg(t); window.renderAt(t); }, i / fps);
      if (is4k) {
        const buf = await canvas.screenshot({ type: 'jpeg', quality: 90 });
        if (!ff4k.stdin.write(buf)) await once(ff4k.stdin, 'drain');
      } else {
        await canvas.screenshot({ path: join(dir, `f_${String(i).padStart(4, '0')}.jpg`), type: 'jpeg', quality: 90 });
      }
    }
    browser.close().catch(() => {}); browser = null;
    if (is4k) { ff4k.stdin.end(); await ff4kDone; }
    else await new Promise((resolve, reject) => {
      const preset = isTest ? 'ultrafast' : 'medium';
      const ff = spawn('ffmpeg', ['-y', '-framerate', String(fps), '-i', join(dir, 'f_%04d.jpg'),
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', isTest ? '26' : '18', '-preset', preset,
        '-movflags', '+faststart', out]);
      ff.on('error', reject);
      ff.on('exit', c => c === 0 ? resolve() : reject(new Error('ffmpeg exit ' + c)));
    });
    let finalName = 'out.mp4';
    const aSources = [];
    if (cfg.audio) {
      const audioPath = join(MUSIC_DIR, basename(String(cfg.audio)));
      if (await stat(audioPath).then(x => x.isFile()).catch(() => false))
        aSources.push({ path: audioPath, vol: 1, loop: false, ss: Math.max(0, Number(cfg.audioStart) || 0) });
    }
    if (wrappedAudio) aSources.push({ path: wrappedAudio, vol: 1, loop: false, ss: 0 });
    const bgVol = Math.max(0, Math.min(1, Number(cfg.bgVolume) || 0));
    if (bgFile && bgVol > 0) aSources.push({ path: join(dir, bgFile), vol: bgVol, loop: false, ss: 0 });
    if (aSources.length) {
      console.log('[render] frames done, muxing audio...');
      finalName = 'final.mp4';
      await new Promise((resolve, reject) => {
        const args = ['-y'];
        for (const s of aSources) {
          if (s.loop) args.push('-stream_loop', '-1');
          if (s.ss) args.push('-ss', String(s.ss));
          args.push('-i', s.path);
        }
        args.push('-i', out);
        const vidIdx = aSources.length;
        const parts = aSources.map((s, i) => `[${i}:a]volume=${s.vol}[a${i}]`);
        const fadeOutSec = Math.max(0, Number(cfg.fadeOut) || 0);
        let graph;
        let audioOut = '[aout]';
        if (aSources.length > 1) {
          graph = parts.join(';') + ';' + aSources.map((_, i) => `[a${i}]`).join('') + `amix=inputs=${aSources.length}:duration=shortest[aout]`;
          if (fadeOutSec > 0) {
            graph += `;[aout]afade=t=out:st=${Math.max(0, duration - fadeOutSec)}:d=${fadeOutSec}[aoutf]`;
            audioOut = '[aoutf]';
          }
        } else {
          graph = parts[0].replace('[a0]', '[aout]');
          if (fadeOutSec > 0) {
            graph += `;[aout]afade=t=out:st=${Math.max(0, duration - fadeOutSec)}:d=${fadeOutSec}[aoutf]`;
            audioOut = '[aoutf]';
          }
        }
        args.push('-filter_complex', graph, '-map', `${vidIdx}:v`, '-map', audioOut,
          '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-shortest', join(dir, finalName));
        const ff = spawn('ffmpeg', args);
        ff.on('error', reject);
        ff.on('exit', c => c === 0 ? resolve() : reject(new Error('ffmpeg audio exit ' + c)));
      });
    }
    res.setHeader('Content-Type', 'video/mp4');
    res.sendFile(finalName, { root: dir }, async () => { await rm(dir, { recursive: true, force: true }).catch(() => {}); });
  } catch (e) {
    if (browser) await browser.close().catch(() => {});
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    if (!res.headersSent) res.status(500).json({ error: e.message });
  }
});

app.listen(PORT, () => console.log(`ratings-video-engine → http://localhost:${PORT}`));