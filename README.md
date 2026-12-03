# Quala — analista verificable de ventas y documentos

Aplicación funcional para responder preguntas en lenguaje natural sobre cualquier dataset de ventas y sus documentos comerciales. El LLM redacta; **los cálculos, las cifras y la decisión de publicar los hace el código**.

**Modalidad de demostración:** ejecución local desde el computador (API en `localhost:8787`, interfaz en `localhost:4321`). No hay URL pública ni despliegue remoto.

**Video de demostración (2 min 38 s):** [`docs/video/demo_quala.mp4`](docs/video/demo_quala.mp4). Muestra dos preguntas verificadas del enunciado respondidas en vivo con Gemini, el resumen de las 28 consultas comprobadas y la vista de Estadísticas. Cierra con un grupo de `ejemplos/`: datos sintéticos generados a propósito para hacer fallar el diseño (grafías duplicadas, cifras falsas en el reporte, texto invisible e instrucciones inyectadas). Con ellos se hacen tres preguntas nuevas, fuera del set de prueba: el canal con peor resultado, una región escrita de dos formas y lo que dicen consumidores y tiendas.

## Qué hace

- Carga un CSV de ventas de 9 columnas y documentos PDF, DOCX, Markdown o TXT, solos o en la misma vista.
- Deriva marcas, regiones, canales y presentaciones de las filas del dataset activo. No hay marca por defecto: sin filtro se analiza el universo completo.
- Compara períodos consecutivos del mismo largo (mes, trimestre, semestre o año); el corte lo propone el sistema y el analista puede cambiarlo. Admite dos cortes y dos métricas (COP y unidades) en una misma pregunta.
- Contrasta cifras calculadas con afirmaciones de los documentos, distingue hechos, hipótesis, contradicciones y evidencia insuficiente, y se abstiene cuando no puede demostrar la respuesta.
- Reporta la versión del prompt (`system_v10`, constante en `apps/api/src/prompts/system.ts`) en la traza de cada consulta.

El dataset incluido en `data/raw/` es el caso Brío del enunciado. `ejemplos/` añade cuatro grupos sintéticos independientes (marcas, regiones y períodos distintos) con 20 preguntas y respuestas esperadas para probar que el sistema es general: [`ejemplos/README.md`](ejemplos/README.md).

## Arquitectura

```
data/raw/                         CSV, PDF, DOCX, Markdown del caso incluido + documents.json
scripts/prepare_data.py           CSV -> sales.json + manifest.json (solo biblioteca estándar)
apps/api/scripts/build_corpus.ts  PDF/DOCX/MD -> evidence.json + documents.json (mismo extractor que la carga por API)
apps/api/                         Hono Worker (D1, LLM, analítica, documentos, verificación)
apps/web/                         Astro estático (consulta, traza y estadísticas)
docs/                             metodología, contrato de datos y evidencia
ejemplos/                         grupos sintéticos de prueba y respuestas esperadas
```

Flujo de una pregunta:

1. **Datos:** 9 columnas exactas, BOM, SHA-256 y reglas de calidad A1–A11; las dimensiones se derivan del CSV activo.
2. **Períodos:** meses normalizados, corte entre dos períodos consecutivos del mismo largo; nombres legibles compartidos por API y web.
3. **Intención:** el LLM devuelve JSON con un esquema construido con esas dimensiones; un léxico de señales corrige clases sin señal.
4. **Analítica determinista:** `computeFacts()` produce KPIs con `calc_id`; un segundo `Facts` si la pregunta pide otro corte.
5. **Evidencia:** BM25 sobre los documentos seleccionados (precargados o cargados por el analista); fragmentos con inyección quedan bloqueados.
6. **Hallazgos:** el código escribe la conclusión y los hallazgos `F1…Fn` con cifras y fórmulas; contrasta afirmaciones (soportada / refutada / no verificable), evalúa causalidad o triangula fuentes.
7. **Redacción:** el LLM sintetiza citando `[F#]` y propone hipótesis con IDs de evidencia; la gramática solo admite IDs mostrados.
8. **Verificación por oración:** se descarta cada oración con cifra ajena, causalidad afirmada, región contradictoria o atribución falsa, y se registra el motivo; si la estructura falla, `abstain`.
9. **Traza:** datasets, documentos, intención (LLM y final), proveedor, modelo, `calc_ids`, `evidence_ids`, descartes, versión del prompt y decisión.

Metodología y referencias: [`docs/metodologia_y_referencias.md`](docs/metodologia_y_referencias.md). Contrato de datos y salidas: [`DATA_CONTRACT.md`](DATA_CONTRACT.md). Historial de cambios: [`CHANGELOG.md`](CHANGELOG.md).

## Requisitos

- Node.js >= 22.12 y npm (versión fijada en `.tool-versions`; con mise: `mise install`).
- Python 3 (solo biblioteca estándar).
- `make` y `curl`.
- Un LLM para responder: una clave de Gemini, una clave de NVIDIA **o** llama.cpp con el modelo local. Sin ninguno la app arranca, pero `/api/ask` responde `503` en lugar de inventar una respuesta.

## Puesta en marcha desde cero

```bash
make setup   # instala dependencias, prepara datos, migra D1, crea .dev.vars y el usuario de login
make dev     # API en localhost:8787 + interfaz en localhost:4321
```

Abrir `http://localhost:4321` (no `127.0.0.1`: la interfaz llama a la API en `localhost:8787` y el navegador trata los dos nombres como sitios distintos, así que la API rechaza las preguntas con 403). No hay que copiar ni pegar claves en el repositorio: `make setup` genera `apps/api/.dev.vars` a partir del ejemplo, solo si todavía no existe.

**Usuario de login.** La primera vez, `make setup` (o `make user`) crea el usuario `demo` con una contraseña aleatoria en `apps/api/.dev.vars` y **la muestra una sola vez** en la terminal: guárdala. La app pide ese usuario en `http://localhost:4321/login`. Si ya existe, no la cambia; para generar otra, borra la línea `DEMO_PASSWORD` de `.dev.vars`, ejecuta `make user` y reinicia `make dev`. Sin `DEMO_USER`/`DEMO_PASSWORD` la app funciona sin login.

`make setup` agrupa cinco pasos que también se pueden ejecutar por separado: `make install` (npm), `make data` (CSV → `sales.json`/`manifest.json` + corpus de documentos), `make db` (migraciones D1 locales), `make env` (crear `.dev.vars`) y `make user` (crear el usuario de login). Es seguro repetirlo. Con `make help` se lista cada atajo.

La vista **Archivos** acepta CSV y documentos juntos, por arrastre o selección. Cada CSV se valida antes de guardarse (columnas, meses, solape con otros datasets, marcas y corte del período); el analista elige el mes de corte y ve avisos sin bloquear la carga. Los documentos admiten PDF, DOCX, MD y TXT; el tipo de fuente (`reporte`, `consumidor`, `canales`, `otro`) se sugiere por el nombre y se puede cambiar. Con `PRELOAD_DOCUMENTS=true` en `apps/api/.dev.vars` se precarga el corpus de `data/raw/` al arrancar.

La interfaz tiene dos vistas: **Conversación** (cada respuesta separa la síntesis redactada por la IA y verificada, las cifras calculadas por el sistema y los detalles: afirmaciones contrastadas, criterios de causalidad, triangulación, hipótesis, límites y oraciones descartadas) y **Estadísticas** (indicadores, puente entre períodos, variación porcentual y serie mensual por región, canal o presentación, en ventas o unidades).

### Configurar el LLM

Con `LLM_PROVIDER=auto` (valor por defecto), la API prueba Gemini y NVIDIA si encuentra sus claves, y llama.cpp como respaldo; sin claves, usa solo el modelo local. El selector «Proveedor IA» de la barra superior permite elegir uno por consulta.

**Opción A — Gemini gratuito (recomendada para la demo).** Editá `apps/api/.dev.vars` y completá `GOOGLE_API_KEY=tu_clave` (modelo `gemini-3.5-flash-lite`). Reiniciá `make dev` con Ctrl-C y vuelta. No se contrata ningún servicio pago; `.dev.vars` está ignorado por git, así que la clave nunca se versiona ni se comparte.

**Opción NVIDIA.** En `apps/api/.dev.vars` completá `NVIDIA_API_KEY=nvapi-…` (clave de build.nvidia.com). El modelo por defecto es `minimaxai/minimax-m3.1-flash` (`NVIDIA_MODEL_ID` para cambiarlo).

**Opción B — modelo local, sin red.** En otra terminal:

```bash
mkdir -p ~/.cache/quala/models
curl -L -o ~/.cache/quala/models/qwen2.5-3b-instruct-q4_k_m.gguf \
  https://huggingface.co/Qwen/Qwen2.5-3B-Instruct-GGUF/resolve/main/qwen2.5-3b-instruct-q4_k_m.gguf
sha256sum ~/.cache/quala/models/qwen2.5-3b-instruct-q4_k_m.gguf
# debe dar: 626b4a6678b86442240e33df819e00132d3ba7dddfe1cdc4fbb18e0a9615c62d
make llm
```

`make llm` arranca `llama-server` en `127.0.0.1:8080`; necesita tener llama.cpp compilado en `~/.cache/quala/llama.cpp/`. Las rutas se pueden cambiar: `make llm LLAMA_BIN=/ruta/llama-server MODEL=/ruta/modelo.gguf`. En CPU cada consulta tarda 1–2,5 min. `make api` y `make web` permiten levantar cada proceso por separado.

## Comandos

Todo se puede hacer con `make` (cada atajo llama al script npm equivalente, declarado en `package.json`):

| Comando | Qué hace |
|---|---|
| `make help` | Lista todos los atajos disponibles |
| `make setup` | Instala, prepara datos, migra D1, crea `.dev.vars` y el usuario de login |
| `make user` | Crea el usuario de login en `.dev.vars` si no existe (muestra la contraseña una vez) |
| `make dev` | API + interfaz en paralelo |
| `make api` / `make web` | Solo la API / solo la interfaz |
| `make llm` | `llama-server` local en el puerto 8080 |
| `make data` | Regenera `sales.json`, `manifest.json` y el corpus precargado |
| `make db` / `make reset-db` | Aplica migraciones D1 / borra y recrea la base local |
| `make test` | Pruebas del dominio, documentos, API y trazas (Vitest) |
| `make typecheck` / `make lint` / `make audit` | TypeScript (Worker y Astro) / Biome / vulnerabilidades |
| `make build` | Build estático de Astro |
| `make verify` | Datos + lint + tipos + pruebas + build + auditoría |

Para comprobar la instalación antes de la demo: `make verify` debe terminar con 17 archivos de prueba, 194 pruebas aprobadas y `found 0 vulnerabilities`. Si quedaron datos de pruebas anteriores en la D1 local, `make reset-db` la deja como al principio.

El `override` de `ws` en `package.json` mantiene la auditoría en cero: `wrangler` 4.169.0 fija `ws` 8.21.0, afectado por GHSA-37g9-w4hg-h9qr, y se usa 8.23.1, corregido y compatible. Ver [`docs/evidencia_verify.txt`](docs/evidencia_verify.txt).

Evidencia: [`docs/evidencia_verify.txt`](docs/evidencia_verify.txt), [`docs/evidencia_consultas.md`](docs/evidencia_consultas.md) y [`ejemplos/RESPUESTAS.md`](ejemplos/RESPUESTAS.md).

## Endpoints

| Método | Ruta | Uso |
|---|---|---|
| `GET` | `/api/health` | Estado de D1, datasets, proveedores y versión del prompt |
| `GET` | `/api/facts?brand=Nativa&region=Sur` | Hechos deterministas con filtros opcionales (también `canal` y `presentacion`) |
| `POST` | `/api/ask` | `{ "query": "...", "dataset_ids": ["default"], "document_ids": [...] }` |
| `GET` | `/api/datasets` | Datasets registrados |
| `POST` | `/api/datasets/validate` | Vista previa: meses, marcas, corte y conflictos |
| `POST` | `/api/datasets` | Cargar CSV sin solape de meses |
| `DELETE` | `/api/datasets/:id` | Eliminar dataset cargado |
| `GET` | `/api/documents` | Documentos precargados y cargados |
| `POST` | `/api/documents` | `multipart/form-data`: `file` (PDF, DOCX, MD, TXT), `source`, `name` opcional |
| `DELETE` | `/api/documents/:id` | Eliminar documento cargado |
| `POST` | `/api/documents/search` | `{ "query": "...", "document_ids": [...], "limit": 8 }` (BM25) |

Ejemplo con el dataset incluido (sin marca fija):

```bash
curl -s http://127.0.0.1:8787/api/ask \
  -H 'Content-Type: application/json' \
  -d '{"query":"¿Cuál fue la región con mayor caída porcentual en ventas netas entre el primer y el segundo período?"}'
```

## Seguridad y límites

- Alcance: pensada para ejecución local en `127.0.0.1`. Con `DEMO_USER`/`DEMO_PASSWORD` (los crea `make setup`) la web y la API piden login; sin ellos la API no tiene autenticación y no debe exponerse a la red, túneles ni reverse proxy público. Además rechaza mutaciones con `Origin` u `Host` ajenos (`ALLOWED_ORIGIN`, `ALLOWED_HOSTS`).
- Login: bloqueo por IP tras 5 intentos fallidos en 15 min y tope global de 50, campos validados (tipo y largo), cuerpo de máximo 1 KB, cookie de sesión firmada HttpOnly/SameSite=Strict (`__Host-` en HTTPS), control de `Origin`, CSP sin scripts en línea y HSTS.
- Topes anti-bomba: CSV de 1.5 MB por carga, 50 datasets y 100.000 filas en total; documentos de 10 MB, 5.000 fragmentos por documento y 20.000 en el corpus; PDF de 200 páginas y 2 M de caracteres extraídos; DOCX con XML de hasta 20 MB descomprimido; 50 valores por dimensión y 120 caracteres por valor en el prompt. La ingestión que excede el límite se rechaza con un mensaje claro; las dimensiones y el texto de PDF se recortan antes de seguir.
- Riesgos residuales asumidos: un PDF con streams muy comprimidos puede consumir CPU antes del recorte, no hay autorización por usuario ni limitación de tasa, y el contenido cargado se trata siempre como dato (las instrucciones incrustadas se bloquean).
- Inyección de prompts: todo documento (precargado o cargado) pasa por detección de instrucciones dirigidas a un asistente; esos fragmentos se bloquean, no llegan al LLM y no pueden citarse. Los grupos de `ejemplos/` incluyen inyecciones reales para probarlo.
- Secretos: solo `.dev.vars` local o secretos de Workers. `.gitignore` excluye `.env*`, `.dev.vars` y `*.gguf`. La versión del prompt es una constante del código, no una credencial ni una variable de entorno.
- La inferencia es bootstrap sobre transacciones del CSV (período observado), no estimación poblacional ni causalidad.
- La búsqueda es léxica (BM25), no semántica; los PDF escaneados sin texto no se procesan.
- Consultas nuevas funcionan: no hay respuestas fijas. Si el validador no puede demostrar la respuesta, la API devuelve `abstain` o `clarify` con las razones en la traza.
