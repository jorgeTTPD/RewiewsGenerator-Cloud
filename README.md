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
  - Fondo **glass**, portada latiendo y score que sube de **0 → calificación** en los primeros 5 s.
  - Efectos de fondo seleccionables: **eco**, **onda**, **barras**, **órbitas** o **sin animación**.
  - Duración elegible: 5 / 8 / 10 / 15 / 30 s.
- Render determinista: cada frame es función del tiempo, sin audio real.
- Salida: MP4 H.264, 30 fps. Calidad seleccionable: Full HD (1080×1080 / 1080×1920 / 1920×1080) o **2K** (2160×2160 / 1440×2560 / 2560×1440).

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
