// Ratings Video Engine — búsqueda → calificar canciones → render
const $ = (s, r = document) => r.querySelector(s);
const fmtScore = s => Number(s).toFixed(1);
const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

let current = null;      // álbum elegido
let trackScores = [];    // number|null por canción
let manualScore = false; // el usuario movió el slider general

const qualitySuffix = id => { const v = $(id).value; return v === '2k' ? '@2k' : v === '3k' ? '@3k' : v === 'test' ? '@test' : ''; };
(async () => {
  try {
    const d = await (await fetch('/api/audio-list')).json();
    for (const id of ['#s-audio', '#d-audio']) {
      const sel = $(id);
      for (const f of (d.files || [])) {
        const o = document.createElement('option'); o.value = f; o.textContent = f; sel.appendChild(o);
      }
    }
  } catch {}
})();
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
    aspect: $('#e-aspect').value + qualitySuffix('#e-quality'),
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
$('#s-cover').addEventListener('input', () => { localCover = null; });
$('#s-file').addEventListener('change', e => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const rd = new FileReader();
  rd.onload = () => { localCover = rd.result; $('#s-cover').value = '(imagen local: ' + file.name + ')'; };
  rd.readAsDataURL(file);
});

// ── FLAC: extraer metadatos en el navegador ──
function flacTags(buf){
  const bytes=new Uint8Array(buf), dv=new DataView(buf), dec=new TextDecoder();
  if(dec.decode(bytes.slice(0,4))!=='fLaC') throw new Error('No es un archivo FLAC');
  const tags={}; let picture=null, off=4;
  while(off+4<=bytes.length){
    const h=bytes[off++], last=!!(h&0x80), type=h&0x7f;
    const len=(bytes[off]<<16)|(bytes[off+1]<<8)|bytes[off+2]; off+=3;
    if(off+len>bytes.length) break;
    if(type===4){
      let p=off; const vl=dv.getUint32(p,true); p+=4+vl;
      const cnt=dv.getUint32(p,true); p+=4;
      for(let i=0;i<cnt && p+4<=off+len;i++){
        const l=dv.getUint32(p,true); p+=4;
        if(p+l>off+len) break;
        const item=dec.decode(bytes.slice(p,p+l)); p+=l;
        const ix=item.indexOf('=');
        if(ix>0) tags[item.slice(0,ix).toUpperCase()]=item.slice(ix+1);
      }
    } else if(type===6 && !picture){
      let p=off+4;                       // picture type
      const ml=dv.getUint32(p); p+=4;
      const mime=dec.decode(bytes.slice(p,p+ml)); p+=ml;
      const dl=dv.getUint32(p); p+=4; p+=dl;   // description
      p+=16;                             // ancho, alto, profundidad, colores
      const il=dv.getUint32(p); p+=4;
      if(il>0 && p+il<=off+len){
        let bin='', chunk=8192;
        for(let i=p;i<p+il;i+=chunk) bin+=String.fromCharCode.apply(null,bytes.slice(i,Math.min(i+chunk,p+il)));
        picture=`data:${mime||'image/jpeg'};base64,${btoa(bin)}`;
      }
    }
    off+=len;
    if(last) break;
  }
  return {tags,picture};
}
$('#s-flac').addEventListener('change', async e => {
  const file=e.target.files&&e.target.files[0];
  if(!file) return;
  const note=$('#s-meta-note'); note.textContent='Leyendo metadatos…';
  try{
    const buf=await file.slice(0,8*1024*1024).arrayBuffer();
    const {tags,picture}=flacTags(buf);
    $('#s-title').value=tags.TITLE||file.name.replace(/\.flac$/i,'');
    $('#s-artist').value=tags.ARTIST||tags.ALBUMARTIST||'';
    $('#s-album').value=tags.ALBUM||'';
    $('#s-year').value=(tags.DATE||tags.YEAR||'').slice(0,4);
    if(picture){ localCover=picture; $('#s-cover').value='(portada extraída del FLAC)'; }
    note.textContent='Metadatos extraídos de '+file.name+(picture?' (con portada)':'');
  }catch(err){ note.textContent='No se pudieron leer los metadatos: '+err.message; }
});

// ── Búsqueda de canciones ──
$('#s-search-btn').addEventListener('click', async () => {
  const raw = $('#s-q').value.trim(), rawArtist = $('#s-q-artist').value.trim();
  const title = raw || $('#s-title').value.trim(), artist = rawArtist || $('#s-artist').value.trim();
  const q = title && artist ? `recording:"${title}" AND artist:"${artist}"`
          : title ? `recording:"${title}"` : artist ? `artist:"${artist}"` : raw;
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
        if(!localCover) $('#s-cover').value = item.cover || '';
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
  const mode = btn.dataset.mode;
  $('#mode-album').classList.toggle('hidden', mode !== 'album');
  $('#mode-song').classList.toggle('hidden', mode !== 'song');
  $('#mode-song-detail').classList.toggle('hidden', mode !== 'song-detail');
  $('#mode-wrapped').classList.toggle('hidden', mode !== 'wrapped');
  if (mode !== 'album') $('#editor').classList.add('hidden');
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
    audio: $('#s-audio').value, audioStart: $('#s-audio-start').value,
    panel: $('#s-panel').value, duration: $('#s-duration').value,
    aspect: $('#s-aspect').value + qualitySuffix('#s-quality'), tracks: [],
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

// ── Modo canción detallada ──
let detailCover = null;
$('#d-cover').addEventListener('input', () => { detailCover = null; });
const DETAIL_LABELS_ES = ['Identidad','Letra','Instrumental','Voz','Producción'];
const DETAIL_LABELS_EN = ['Identity','Lyrics','Instrumental','Vocals','Production'];
const detailLabels = () => $('#d-lang').value === 'en' ? DETAIL_LABELS_EN : DETAIL_LABELS_ES;
function detailAspects(){
  return detailLabels().map((label,i)=>({label, score:Number($('#d-a'+i).value)}));
}
function applyDetailLanguage(){
  const labels = detailLabels();
  labels.forEach((l,i)=>{ $('#d-l'+i).textContent = l; });
  $('#d-aspects-title').firstChild.textContent = 'Aspectos (' + labels.join(' · ') + ')';
}
$('#d-lang').addEventListener('change', applyDetailLanguage);
applyDetailLanguage();
function updateDetailAverage(){
  $('#d-auto').checked && (() => {
    const arr = detailAspects().map(a=>a.score);
    const avg = arr.reduce((a,b)=>a+b,0)/arr.length;
    $('#d-score').value = avg.toFixed(1);
    $('#d-score-val').textContent = fmtScore(avg);
  })();
}
[0,1,2,3,4].forEach(i=>{
  $('#d-a'+i).addEventListener('input', e => {
    $('#d-a'+i+'v').textContent = fmtScore(e.target.value);
    updateDetailAverage();
  });
});
$('#d-auto').addEventListener('change', updateDetailAverage);
$('#d-score').addEventListener('input', e => {
  $('#d-auto').checked = false;
  $('#d-score-val').textContent = fmtScore(e.target.value);
});

$('#d-file').addEventListener('change', e => {
  const file = e.target.files && e.target.files[0]; if(!file) return;
  const rd = new FileReader();
  rd.onload = () => { detailCover = rd.result; $('#d-cover').value = '(imagen local: ' + file.name + ')'; };
  rd.readAsDataURL(file);
});
$('#d-flac').addEventListener('change', async e => {
  const file = e.target.files && e.target.files[0]; if(!file) return;
  const note = $('#d-meta-note'); note.textContent = 'Leyendo metadatos…';
  try {
    const buf = await file.slice(0,8*1024*1024).arrayBuffer();
    const {tags,picture} = flacTags(buf);
    $('#d-title').value = tags.TITLE || file.name.replace(/\.flac$/i,'');
    $('#d-artist').value = tags.ARTIST || tags.ALBUMARTIST || '';
    $('#d-album').value = tags.ALBUM || '';
    $('#d-year').value = (tags.DATE || tags.YEAR || '').slice(0,4);
    if(picture){ detailCover = picture; $('#d-cover').value = '(portada extraída del FLAC)'; }
    note.textContent = 'Metadatos extraídos de ' + file.name + (picture ? ' (con portada)' : '');
  } catch(err) { note.textContent = 'No se pudieron leer los metadatos: ' + err.message; }
});

$('#d-search-btn').addEventListener('click', async () => {
  const raw = $('#d-q').value.trim(), rawArtist = $('#d-q-artist').value.trim();
  const title = raw || $('#d-title').value.trim(), artist = rawArtist || $('#d-artist').value.trim();
  const q = title && artist ? `recording:"${title}" AND artist:"${artist}"`
          : title ? `recording:"${title}"` : artist ? `artist:"${artist}"` : raw;
  if(!q) return;
  const box = $('#d-results'); box.innerHTML = '<div class="muted">Buscando…</div>';
  try {
    const r = await fetch('/api/song-search?q=' + encodeURIComponent(q));
    const d = await r.json();
    if(!r.ok) throw new Error(d.error || r.status);
    box.innerHTML = '';
    if(!d.results?.length){ box.innerHTML = '<div class="muted">Sin resultados.</div>'; return; }
    for(const item of d.results){
      const el = document.createElement('div'); el.className = 'result';
      const img = item.cover ? `<img src="${item.cover}" alt="" onerror="this.style.opacity=0.2">` : '<img alt="" style="opacity:.25">';
      const meta = [item.artist,item.album,item.year].filter(Boolean).join(' · ');
      el.innerHTML = `${img}<div><div class="r-name">${escapeHtml(item.name)}</div>
        <div class="r-sub">${escapeHtml(meta)}</div></div><span class="r-kind">SONG</span>`;
      el.onclick = () => {
        $('#d-title').value = item.name; $('#d-artist').value = item.artist;
        if(!detailCover) $('#d-cover').value = item.cover || ''; $('#d-album').value = item.album || '';
        $('#d-year').value = item.year || '';
        box.innerHTML = '<div class="muted">Canción cargada. Ajusta los 5 aspectos y genera.</div>';
      };
      box.appendChild(el);
    }
  } catch(err){ box.innerHTML = '<div class="error">' + escapeHtml(err.message) + '</div>'; }
});

let lastDetailUrl = null;
$('#d-render-btn').addEventListener('click', async () => {
  const btn = $('#d-render-btn'); btn.disabled = true;
  $('#d-status').textContent = 'Renderizando… (8 s de aspectos + tiempo final)';
  const cfg = {
    mode: 'song-detail', style: 'song',
    title: $('#d-title').value.trim(), artist: $('#d-artist').value.trim(),
    cover: detailCover || $('#d-cover').value.trim(),
    album: $('#d-album').value, year: $('#d-year').value,
    score: $('#d-score').value, auto: $('#d-auto').checked,
    aspects: detailAspects(), take: $('#d-take').value.trim(),
    audio: $('#d-audio').value, audioStart: $('#d-audio-start').value,
    panel: $('#d-panel').value, duration: $('#d-duration').value,
    aspect: $('#d-aspect').value + qualitySuffix('#d-quality'), tracks: [],
  };
  try {
    const r = await fetch('/api/render', {
      method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(cfg),
    });
    if(!r.ok) throw new Error((await r.json()).error || ('render ' + r.status));
    const blob = await r.blob();
    if(lastDetailUrl) URL.revokeObjectURL(lastDetailUrl);
    lastDetailUrl = URL.createObjectURL(blob);
    $('#d-preview').src = lastDetailUrl;
    $('#d-download-btn').disabled = false;
    $('#d-status').textContent = 'Listo.';
  } catch(err){ $('#d-status').textContent = 'Error: ' + err.message; }
  finally { btn.disabled = false; }
});
$('#d-download-btn').addEventListener('click', () => {
  if(!lastDetailUrl) return;
  const a = document.createElement('a'); a.href = lastDetailUrl;
  a.download = ($('#d-title').value || 'cancion-detallada').replace(/[^\w.-]+/g,'_') + '.mp4'; a.click();
});
updateDetailAverage();

// ── Modo Wrapped: carrusel navegable con clips ──
const fileToDataURL = file => new Promise((res, rej) => {
  const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file);
});
let wrappedIntro = null;
let wrappedSlides = [];

$('#w-intro').addEventListener('change', async e => {
  const f = e.target.files[0];
  if (!f) return;
  wrappedIntro = await fileToDataURL(f);
  $('#w-intro-note').textContent = f.name;
});

function slideHTML(s, i) {
  return `<div class="panel wrapped-slide" data-i="${i}">
    <div class="section-title"><h3>Artista ${i + 1}</h3><button class="btn small w-remove" type="button" data-i="${i}">Quitar</button></div>
    <div class="form-grid">
      <div class="field"><label>Artista</label><input class="w-artist" type="text" value="${escapeHtml(s.artist || '')}" placeholder="Taylor Swift"></div>
      <div class="field"><label>Canción destacada</label><input class="w-song" type="text" value="${escapeHtml(s.title || '')}" placeholder="Anti-Hero"></div>
      <div class="field span-2"><label>Foto del artista (URL)</label><input class="w-photo" type="text" value="${escapeHtml(s.photo || '')}" placeholder="https://…"></div>
      <div class="field span-2"><label>O subir foto</label><input class="w-photo-file" type="file" accept="image/*"></div>
      <div class="field span-2"><label>Video de YouTube (link)</label><input class="w-video" type="text" value="${escapeHtml(s.video || '')}" placeholder="https://youtu.be/…"></div>
      <div class="field"><label>Inicio del clip (s)</label><input class="w-start" type="number" min="0" step="0.5" value="${s.start || 0}"></div>
    </div>
  </div>`;
}
function renderSlides() { $('#w-slides').innerHTML = wrappedSlides.map(slideHTML).join(''); }
function syncSlideInputs() {
  document.querySelectorAll('.wrapped-slide').forEach(el => {
    const i = Number(el.dataset.i), s = wrappedSlides[i];
    if (!s) return;
    s.artist = $('.w-artist', el).value;
    s.title = $('.w-song', el).value;
    s.photo = $('.w-photo', el).value || s.photo;
    s.video = $('.w-video', el).value;
    s.start = Number($('.w-start', el).value) || 0;
  });
}
$('#w-slides').addEventListener('input', syncSlideInputs);
$('#w-slides').addEventListener('change', async e => {
  if (!e.target.classList.contains('w-photo-file')) return;
  const f = e.target.files[0]; if (!f) return;
  const el = e.target.closest('.wrapped-slide');
  const i = Number(el.dataset.i);
  wrappedSlides[i].photo = await fileToDataURL(f);
  $('.w-photo', el).value = '';
});
$('#w-slides').addEventListener('click', e => {
  if (!e.target.classList.contains('w-remove')) return;
  syncSlideInputs();
  wrappedSlides.splice(Number(e.target.dataset.i), 1);
  renderSlides();
});
$('#w-add').addEventListener('click', () => {
  syncSlideInputs();
  wrappedSlides.push({ artist: '', title: '', photo: '', video: '', start: 0 });
  renderSlides();
});
renderSlides();

let lastWrappedUrl = null;
$('#w-render-btn').addEventListener('click', async () => {
  syncSlideInputs();
  const btn = $('#w-render-btn'); btn.disabled = true;
  $('#w-status').textContent = 'Preparando clips y renderizando…';
  const cfg = {
    mode: 'wrapped', style: 'song', scoreStyle: 'solid',
    title: $('#w-title').value.trim(), panel: $('#w-panel').value,
    cover: wrappedIntro || (wrappedSlides[0] && wrappedSlides[0].photo) || null,
    introDuration: Number($('#w-intro-dur').value) || 0,
    fps: Number($('#w-fps').value) || 30,
    duration: $('#w-duration').value,
    aspect: $('#w-aspect').value + qualitySuffix('#w-quality'),
    slides: wrappedSlides.filter(s => s.artist || s.title).map(s => ({
      artist: s.artist, title: s.title, photo: s.photo,
      bgVideo: s.video, bgStart: s.start
    })),
    tracks: []
  };
  try {
    const r = await fetch('/api/render', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cfg),
    });
    if (!r.ok) throw new Error((await r.json()).error || ('render ' + r.status));
    const blob = await r.blob();
    if (lastWrappedUrl) URL.revokeObjectURL(lastWrappedUrl);
    lastWrappedUrl = URL.createObjectURL(blob);
    $('#w-preview').src = lastWrappedUrl;
    $('#w-download-btn').disabled = false;
    $('#w-status').textContent = 'Listo.';
  } catch (err) { $('#w-status').textContent = 'Error: ' + err.message; }
  finally { btn.disabled = false; }
});
$('#w-download-btn').addEventListener('click', () => {
  if (!lastWrappedUrl) return;
  const a = document.createElement('a'); a.href = lastWrappedUrl;
  a.download = 'wrapped.mp4'; a.click();
});
