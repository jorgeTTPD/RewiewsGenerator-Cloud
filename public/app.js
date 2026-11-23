// Ratings Video Engine — búsqueda → calificar canciones → render
const $ = (s, r = document) => r.querySelector(s);
const fmtScore = s => Number(s).toFixed(1);
const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

let current = null;      // álbum elegido
let trackScores = [];    // number|null por canción
let manualScore = false; // el usuario movió el slider general

// ── Búsqueda ──
$('#search-form').addEventListener('submit', async e => {
  e.preventDefault();
  const q = $('#q').value.trim();
  if (!q) return;
  const box = $('#results');
  box.innerHTML = '<div class="muted">Buscando…</div>';
  try {
    const r = await fetch('/api/search?q=' + encodeURIComponent(q));
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || r.status);
    box.innerHTML = '';
    if (!d.results?.length) { box.innerHTML = '<div class="muted">Sin resultados.</div>'; return; }
    for (const item of d.results) {
      const el = document.createElement('div');
      el.className = 'result';
      const img = item.cover ? `<img src="${item.cover}" alt="" onerror="this.style.opacity=0.3">` : '<img alt="" style="opacity:.25">';
      el.innerHTML = `${img}
        <div><div class="r-name">${escapeHtml(item.name)}</div>
          <div class="r-sub">${escapeHtml(item.artist)}${item.year ? ' · ' + item.year : ''}</div></div>
        <span class="r-kind">${item.kind}</span>`;
      el.onclick = () => loadAlbum(item);
      box.appendChild(el);
    }
  } catch (err) { box.innerHTML = '<div class="error">' + escapeHtml(err.message) + '</div>'; }
});

// ── Detalle del álbum + tracklist ──
async function loadAlbum(item) {
  $('#results').innerHTML = '';
  $('#status').textContent = 'Cargando álbum…';
  try {
    const id = item.mbid || item.spotify_id;
    const r = await fetch('/api/album/' + encodeURIComponent(id));
    const a = await r.json();
    if (!r.ok) throw new Error(a.error || r.status);
    current = a;
    manualScore = false;
    $('#e-auto').checked = true;
    $('#e-album').textContent = a.name;
    $('#e-artist').textContent = a.artist + (a.year ? ' · ' + a.year : '');
    $('#e-cover').src = a.cover || '';
    buildTracks(a.tracks || []);
    $('#editor').classList.remove('hidden');
    $('#editor').scrollIntoView({ behavior: 'smooth' });
    $('#status').textContent = '';
  } catch (err) { $('#status').textContent = 'Error: ' + err.message; }
}

function buildTracks(tracks) {
  trackScores = tracks.map(() => null);
  const box = $('#e-tracks');
  box.innerHTML = '';
  $('#tracks-count').textContent = tracks.length ? `(${tracks.length})` : '';
  tracks.forEach((t, i) => {
    const row = document.createElement('div');
    row.className = 'track-row';
    row.innerHTML = `
      <span class="t-num">${i + 1}</span>
      <span class="t-name" title="${escapeHtml(t.name)}">${escapeHtml(t.name)}</span>
      <input class="t-score" type="range" min="0" max="10" step="0.1" value="7">
      <span class="t-val unrated">—</span>`;
    const slider = row.querySelector('.t-score');
    const val = row.querySelector('.t-val');
    slider.addEventListener('input', () => {
      trackScores[i] = Number(slider.value);
      val.textContent = fmtScore(slider.value);
      val.classList.remove('unrated');
      val.style.color = scoreColor(trackScores[i]);
      updateAverage();
    });
    box.appendChild(row);
  });
  updateAverage();
}

function scoreColor(s) { return `hsl(${Math.round(32 * s)} 100% 62%)`; }

function updateAverage() {
  if (!$('#e-auto').checked) return;
  const rated = trackScores.filter(s => s != null);
  if (!rated.length) return;
  const avg = rated.reduce((a, b) => a + b, 0) / rated.length;
  $('#e-score').value = avg.toFixed(1);
  $('#e-score-val').textContent = fmtScore(avg);
}

$('#e-auto').addEventListener('change', () => { manualScore = !$('#e-auto').checked; updateAverage(); });
$('#e-score').addEventListener('input', () => {
  manualScore = true;
  $('#e-auto').checked = false;
  $('#e-score-val').textContent = fmtScore($('#e-score').value);
});

// ── Render ──
let lastVideoUrl = null;
$('#render-btn').addEventListener('click', async () => {
  if (!current) return;
  const btn = $('#render-btn'); btn.disabled = true;
  $('#status').textContent = 'Renderizando… (headless Chrome + ffmpeg, puede tardar ~30 s)';
  const tracks = (current.tracks || []).map((t, i) => ({ name: t.name, score: trackScores[i] }));
  const cfg = {
    album: current.name, artist: current.artist, cover: current.cover,
    score: $('#e-score').value, take: $('#e-take').value, user: $('#e-user').value,
    aspect: $('#e-aspect').value + ($('#e-quality').value === '2k' ? '@2k' : ''),
    style: $('#e-style').value,
    tracks,
  };
  try {
    const r = await fetch('/api/render', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cfg),
    });
    if (!r.ok) throw new Error((await r.json()).error || ('render ' + r.status));
    const blob = await r.blob();
    if (lastVideoUrl) URL.revokeObjectURL(lastVideoUrl);
    lastVideoUrl = URL.createObjectURL(blob);
    $('#preview').src = lastVideoUrl;
    $('#download-btn').disabled = false;
    $('#status').textContent = 'Listo.';
  } catch (err) { $('#status').textContent = 'Error: ' + err.message; }
  finally { btn.disabled = false; }
});

$('#download-btn').addEventListener('click', () => {
  if (!lastVideoUrl) return;
  const a = document.createElement('a');
  a.href = lastVideoUrl;
  a.download = (current?.name || 'video-card').replace(/[^\w.-]+/g, '_') + '.mp4';
  a.click();
});
// ── Portada local (modo canción) ──
let localCover = null;
$('#s-file').addEventListener('change', e => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const rd = new FileReader();
  rd.onload = () => { localCover = rd.result; $('#s-cover').value = '(imagen local: ' + file.name + ')'; };
  rd.readAsDataURL(file);
});

// ── Búsqueda de canciones ──
$('#s-search-btn').addEventListener('click', async () => {
  const title = $('#s-title').value.trim(), artist = $('#s-artist').value.trim(), raw = $('#s-q').value.trim();
  const q = title && artist ? `recording:"${title}" AND artist:"${artist}"`
          : title ? `recording:"${title}"`
          : raw && artist ? `${raw} AND artist:"${artist}"` : raw;
  if (!q) return;
  const box = $('#s-results');
  box.innerHTML = '<div class="muted">Buscando…</div>';
  try {
    const r = await fetch('/api/song-search?q=' + encodeURIComponent(q));
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || r.status);
    box.innerHTML = '';
    if (!d.results?.length) { box.innerHTML = '<div class="muted">Sin resultados.</div>'; return; }
    for (const item of d.results) {
      const el = document.createElement('div');
      el.className = 'result';
      const img = item.cover ? `<img src="${item.cover}" alt="" onerror="this.style.opacity=0.2">` : '<img alt="" style="opacity:.25">';
      const meta = [item.artist, item.album, item.year].filter(Boolean).join(' · ');
      el.innerHTML = `${img}<div><div class="r-name">${escapeHtml(item.name)}</div>
        <div class="r-sub">${escapeHtml(meta)}</div></div><span class="r-kind">SONG</span>`;
      el.onclick = () => {
        $('#s-title').value = item.name;
        $('#s-artist').value = item.artist;
        localCover = null;
        $('#s-cover').value = item.cover || '';
        $('#s-album').value = item.album || '';
        $('#s-year').value = item.year || '';
        box.innerHTML = '<div class="muted">Canción cargada. Ajusta la nota y genera el video.</div>';
      };
      box.appendChild(el);
    }
  } catch (err) { box.innerHTML = '<div class="error">' + escapeHtml(err.message) + '</div>'; }
});

// ── Modo canción (un solo frame) ──
const modeTabs = document.querySelectorAll('.mode-tab');
modeTabs.forEach(btn => btn.addEventListener('click', () => {
  modeTabs.forEach(b => b.classList.toggle('active', b === btn));
  const song = btn.dataset.mode === 'song';
  $('#mode-album').classList.toggle('hidden', song);
  $('#mode-song').classList.toggle('hidden', !song);
  if (!song) $('#editor').classList.add('hidden');
}));
$('#s-score').addEventListener('input', e => { $('#s-score-val').textContent = fmtScore(e.target.value); });

let lastSongUrl = null;
$('#song-render-btn').addEventListener('click', async () => {
  const btn = $('#song-render-btn'); btn.disabled = true;
  $('#song-status').textContent = 'Renderizando…';
  const cfg = {
    mode: 'song', style: 'song',
    title: $('#s-title').value.trim(), artist: $('#s-artist').value.trim(),
    cover: localCover || $('#s-cover').value.trim(), score: $('#s-score').value,
    take: $('#s-take').value.trim(),
    album: $('#s-album').value, year: $('#s-year').value,
    wave: $('#s-wave').value, duration: $('#s-duration').value,
    aspect: $('#s-aspect').value + ($('#s-quality').value === '2k' ? '@2k' : ''), tracks: [],
  };
  try {
    const r = await fetch('/api/render', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cfg),
    });
    if (!r.ok) throw new Error((await r.json()).error || ('render ' + r.status));
    const blob = await r.blob();
    if (lastSongUrl) URL.revokeObjectURL(lastSongUrl);
    lastSongUrl = URL.createObjectURL(blob);
    $('#song-preview').src = lastSongUrl;
    $('#song-download-btn').disabled = false;
    $('#song-status').textContent = 'Listo.';
  } catch (err) { $('#song-status').textContent = 'Error: ' + err.message; }
  finally { btn.disabled = false; }
});
$('#song-download-btn').addEventListener('click', () => {
  if (!lastSongUrl) return;
  const a = document.createElement('a');
  a.href = lastSongUrl;
  a.download = ($('#s-title').value || 'cancion').replace(/[^\w.-]+/g, '_') + '.mp4';
  a.click();
});
