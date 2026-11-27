# RewiewsGenerator

Generador de **video-cards de reseñas** en el navegador: busca álbumes con metadata real, califica canciones y exporta un MP4 animado con canvas + Playwright + ffmpeg.

Repo: https://github.com/jorgeTTPD/RewiewsGenerator

## Qué hace

- **Modo Álbum**
  - Búsqueda de álbumes mediante **MusicBrainz** (release-groups) y **Cover Art Archive**; usa **Spotify** si hay credenciales.
  - Selecciona automáticamente la edición más completa del álbum y muestra sus canciones con *feats*.
  - Calificas cada canción (0–10). El promedio general se calcula solo.
  - Tracklist paginado: 9 canciones por fotograma, reparto balanceado y opinión opcional (cuenta como 3 unidades).
  - Estilos: `glass`, `vertical` (clásico), `solid`, `album`, `sunset`, `minimal`, `vinyl`.
- **Modo Canción**
  - Tarjeta de un solo frame (1:1 por defecto) con portada, nombre, artista, calificación y opinión opcional.
  - Fondo con la portada real + panel glass con intensidad seleccionable: **Claro / Medio / Oscuro**.
  - Score que sube de **0 → calificación** en los primeros 5 s y fade final.
  - Búsqueda de canciones, subida de imagen local o FLAC (extrae metadatos y portada).
  - Duración elegible: 10–60 s.
- **Modo Canción detallada**
  - Misma estética + 5aspectos: **Identidad/Identity, Letra/Lyrics, Instrumental, Voz/Vocals, Producción/Production**, con selector de idioma **Español / English**.
  - Nota general automática (promedio de aspectos) o manual; calificaciones numéricas `/10` con color/aura.
  - Reveal de los 5 aspectos en 8 s + 12 s de tarjeta completa (20 s) y fade final.
- Render determinista: cada frame es función del tiempo, sin audio real.
- Salida: MP4 H.264, 30 fps (10 fps en Test). Calidad: **Test**, Full HD, **2K** y **3K** en local; **4K** solo en GitHub Actions.
  - 3K: 3240×3240 / 1620×2880 / 2880×1620.
  - 4K: 3840×3840 / 2160×3840 / 3840×2160 (streaming directo a ffmpeg, sin frames en disco).

## Requisitos

- Node.js >= 22
- `ffmpeg` en el PATH
- Chromium para Playwright (`npx playwright install chromium` si hace falta)

## Instalar y arrancar

Forma rápida (instala dependencias si hace falta, arranca el servidor y abre el navegador):

```bash
./start.sh
```

O manualmente:

```bash
npm install
npm start
```

Abre http://localhost:3000

### Variables de entorno (opcionales)

```bash
PORT=3000
SPOTIFY_CLIENT_ID=...
SPOTIFY_CLIENT_SECRET=...
```

Sin credenciales de Spotify se usa MusicBrainz + Cover Art Archive (sin API key).

## Estructura

```
server.js          API (búsqueda, detalle de álbum, render) + servidor estático
public/index.html  interfaz web (modos Álbum / Canción)
public/app.js      lógica de UI, búsqueda, calificación y envío de renders
public/style.css   estilos de la web
public/card.html   motor de dibujo: window.renderAt(t) / window.__animDuration()
```

## API

- `GET /api/search?q=...` → resultados de álbumes (rgid/spotify_id, portada, año).
- `GET /api/album/:id` → detalle con tracklist completa y créditos de *feat*.
- `POST /api/render` → cuerpo con la configuración de la tarjeta; devuelve el MP4.

### Contrato del render

`card.html` expone:

- `window.__ready`
- `window.renderAt(t)`
- `window.__animDuration()`

El servidor toma un screenshot por frame y los codifica con ffmpeg.

## Notas

- La búsqueda y el detalle se cachean 5 minutos para respetar el rate-limit de MusicBrainz.
- Los nombres de canciones conservan/agregan `(feat. Artista)` desde los créditos.
- `node_modules` y artefactos temporales están excluidos por `.gitignore`.

## Receptor de GitHub Actions (sin PC encendida)

Repo espejo: https://github.com/jorgeTTPD/RewiewsGenerator-Cloud

- `sync.yml` (repo principal) copia `main` al repo cloud en cada push mediante una deploy key.
- `render.yml` (repo cloud) se ejecuta con **Actions → Render video → Run workflow**.
- El resultado se deja como **artifact** (`video-<calidad>/render.mp4`).
- Las portadas/audios locales van en `assets/` del repo cloud o se pasan como URL.

---

# Manual de uso: del Test al 4K en GitHub

## Regla de oro

**Nunca se salta el Test y nunca se renderiza 4K en la PC.** El 4K local está bloqueado (`4K solo disponible en GitHub Actions`).

| Repo | Para qué |
|------|----------|
| `jorgeTTPD/RewiewsGenerator` (privado) | Código fuente, `assets/` y los workflows. Aquí se commitea. |
| `jorgeTTPD/RewiewsGenerator-Cloud` (privado) | Espejo. Aquí corre `render.yml`. `sync.yml` lo copia desde el principal. |

## 0. Verificar que ambos `main` estén iguales

```bash
git -C /home/jorge/ratings-video-engine rev-parse origin/main
git ls-remote https://github.com/jorgeTTPD/RewiewsGenerator-Cloud.git refs/heads/main
```

Si difieren, en el repo principal: `git push origin main`, y esperar a que `sync.yml` termine (Actions → Mirror to cloud).

## 1. Test local (obligatorio)

1. Armar un `cfg_test.json` con `"aspect": "1:1@test"` (o `9:16@test` / `16:9@test`), `panel`, `duration`, notas y opinión.
2. Renderizar:

```bash
curl -s -X POST http://localhost:3000/api/render \
  -H 'Content-Type: application/json' -d @cfg_test.json -o test.mp4
```

3. Extraer un frame y revisarlo (distribución, filas, texto sin cortes):

```bash
ffmpeg -v error -y -ss <duración-3> -i test.mp4 -frames:v 1 frame.png
```

4. Repetir hasta aprobación explícita del frame.

El Test es 540×540 / 406×720 / 720×406 (dimensiones pares; x264 rechaza impares).
Si el servidor no responde: `cd /home/jorge/ratings-video-engine && ./start.sh`.

## 2. Preparar los assets para el cloud

Todo lo local debe estar en `assets/` del repo principal (o ser una URL pública). Para no inflar el repo:

```bash
# Fondo de video: 540x540, sin audio si bg_volume=0, ~0.5–2 MB
ffmpeg -i clip_cuadrado.mp4 -vf scale=540:540 -an -c:v libx264 -crf 32 \
  -preset veryfast -pix_fmt yuv420p -movflags +faststart assets/mi-bg.mp4

# Audio: solo el clip necesario, recortado desde el segundo elegido
ffmpeg -ss 173.6 -t 45 -i "~/Music/cancion.flac" -map 0:a:0 -c:a flac \
  -compression_level 5 assets/mi-audio.flac
```

Luego: `git add assets/... && git commit -m "chore(cloud): add assets" && git push origin main`, y esperar el espejo (paso 0).

## 3. Elegir el momento del audio / fondo con Whisper

```python
from faster_whisper import WhisperModel
m = WhisperModel("medium", device="cpu", compute_type="int8")
segs, info = m.transcribe("cancion.flac", language="en",
                          word_timestamps=True, vad_filter=False)
for s in segs: print(f"{s.start:7.2f} | {s.text.strip()}")
```

Regla usada: si la frase empieza en `T`, poner `audio_start = T - 1 o 2` según el caso, y recortar el fondo con `video-square.pipeline(ranges=[[inicio, fin]], aspect=1)` para que imagen y audio arranquen juntos. Guardar el `.mlt` si se quiere editar en Shotcut.

## 4. Inputs de `render.yml`

| Input | Default | Uso |
|-------|---------|-----|
| `mode` | `song-detail` | `song`, `song-detail` o `album` |
| `title`, `artist` | — | Texto de la tarjeta |
| `cover` | — | URL pública o `assets/archivo.jpg` |
| `album`, `year` | — | Línea debajo del artista |
| `scores` | — | 5 notas separadas por coma; el promedio se calcula solo |
| `opinion` | — | Opinión (entre comillas si lleva comas) |
| `duration` | `25` | Segundos (10–60) |
| `lang` | `es` | `es` o `en` (etiquetas de los 5 aspectos) |
| `aspect` | `1:1` | `1:1`, `9:16`, `16:9` |
| `quality` | `2k` | `test`, `hd`, `2k`, `3k`, `4k` |
| `panel` | `dark` | `light`, `medium`, `dark` |
| `audio` | — | `assets/archivo.flac`; **si se omite, usar `bg_volume=1`** para el audio del video |
| `audio_start` | `0` | Segundo de inicio del audio |
| `bg_video` | — | `assets/archivo.mp4` (fondo en vez de portada difuminada) |
| `bg_start` | `0` | Segundo de inicio del fondo |
| `bg_volume` | `0` | `0` = fondo silenciado; `1` = usar el audio del video |
| `bg_zoom` | `1` | `1` = sin zoom (default); `1.6` = look ampliado clásico |
| `bg_loop` | `false` | `true` = repetir el fondo en ciclo (útil para clips cortos) |
| `score_style` | `solid` | `solid` (crema plano + barrita) o `neon` (glow rosa) |

## 5. Lanzar el 4K

```bash
gh workflow run render.yml --repo jorgeTTPD/RewiewsGenerator-Cloud \
  -f mode=song-detail -f title='Hollywood' -f artist='Peso Pluma' \
  -f cover='assets/hollywood-cover.jpg' -f album='' -f year=2025 \
  -f scores='9.8,9.7,9.6,9.7,9.7' -f opinion='Una obra de arte' \
  -f duration=38 -f lang=en -f aspect=1:1 -f quality=4k -f panel=dark \
  -f audio='assets/hollywood-audio.flac' -f audio_start=0 \
  -f bg_video='assets/hollywood-bg.mp4' -f bg_start=0 -f bg_volume=0 \
  -f bg_zoom=1 -f score_style=solid

gh run watch <id> --repo jorgeTTPD/RewiewsGenerator-Cloud --exit-status
gh run download <id> --repo jorgeTTPD/RewiewsGenerator-Cloud -D out
ffprobe -v error -show_entries stream=width,height,codec_type \
  -show_entries format=duration -of default=nw=1 out/video-4k/render.mp4
cp -n out/video-4k/render.mp4 ~/Descargas/<nombre>_4K.mp4
```

Verificar siempre que el artifact tenga **3840×3840** y un stream `audio` si se esperaba sonido. Los renders con fondo tardan ~11–19 min.

## 6. Problemas comunes

- **Sin audio en el 4K**: el runner no tenía `~/Music`; ya está corregido en `render-cli.mjs` (crea el directorio antes de copiar). Revisar que `audio` o `bg_volume=1` estén seteados.
- **`4K solo disponible en GitHub Actions`**: normal en local.
- **El fondo sale ampliado**: `bg_zoom=1.6` (o antes, el bug del factor 1.6). Para el tamaño real del clip, `bg_zoom=1`.
- **El espejo no actualiza**: hacer `git push origin main` en el principal y esperar `sync.yml`.
- **YouTube**: `yt-dlp -f 'worst[ext=mp4]/worst'` y `video-square.pipeline` para recortar/cuadrificar.

## Wrapped (modo carrusel)

Nueva pestaña **Wrapped** en la web (`http://localhost:3000`):

1. Subes la imagen del Wrapped (intro) y pones título, duración, intro, formato y FPS.
2. Añades un slide por artista: nombre, canción destacada, foto (URL o archivo) y link de YouTube del clip.
3. **Generar Wrapped** → Test local (20 fps, baja calidad) y vista previa.
4. El render definitivo se manda a la nube con `mode=wrapped`, `fps=60` y un JSON en `assets/` con los slides:

```bash
gh workflow run render.yml --repo jorgeTTPD/RewiewsGenerator-Cloud \
  -f mode=wrapped -f title='Mi Wrapped' -f cover='assets/wrapped-intro.jpg' \
  -f duration=50 -f intro_duration=4 -f fps=60 -f aspect=9:16 \
  -f quality=4k -f panel=dark -f wrapped_config='assets/wrapped.json'
```

El JSON de `wrapped_config` tiene la forma:

```json
{ "title": "Mi Wrapped", "introDuration": 4,
  "slides": [
    { "artist": "Taylor Swift", "title": "Anti-Hero",
      "photo": "assets/taylor.jpg", "bgVideo": "assets/hollywood-bg.mp4", "bgStart": 0 }
  ] }
```

Regla de render: **local = Test 20 fps y baja calidad; definitivo = nube 4K 60 fps**.
