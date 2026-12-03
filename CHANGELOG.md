# Changelog

Historial de cambios del proyecto hasta la versión inicial consolidada. Resume los 54 commits que había antes de reiniciar el historial de git. Agrupados por día; dentro de cada día, por tipo de cambio.

## Sin publicar

### Corregido
- `registro_id` repetido: se conserva la última ocurrencia, como dice el contrato de datos (antes se conservaba la primera).
- `/api/ask` responde `400` para datos o entradas no válidos (antes `503`), `503` solo si ningún proveedor de LLM responde, y `500` para el resto.
- Auditoría limpia: `ws` 8.23.1 por `override` para corregir GHSA-37g9-w4hg-h9qr sin degradar `wrangler` (que fija 8.21.0).

### Pruebas
- Calificativos de magnitud («leve», «fuerte») junto a un cambio se descartan por el verificador; la prueba de debilidad pasa a ser una prueba normal.
- Pruebas del criterio de A1 y de los códigos HTTP de `/api/ask`.

### Documentación
- `DATA_CONTRACT.md`: `quarterly` en los IDs de cálculo, regla de calificativos y códigos HTTP.
- `docs/metodologia_y_referencias.md`: proveedor NVIDIA en el orden automático.
- `docs/evidencia_verify.txt` regenerado; `make verify` pasa completo, auditoría incluida.

## 2026-11-29

### Agregado
- Login en Astro (`/login`) con cookie de sesión firmada y botón «Salir»; se activa con `DEMO_USER` y `DEMO_PASSWORD`.
- Protección del login: bloqueo por IP y tope global de intentos fallidos, validación de campos y tamaño, cookie `__Host-`, CSP sin scripts en línea y HSTS.
- Proveedor NVIDIA (API compatible con OpenAI) junto a Gemini y el modelo local, seleccionable por consulta; el selector marca los proveedores no disponibles.
- `make user` (incluido en `make setup`) crea el usuario de login la primera vez.
- La barra de archivos se actualiza sola con cambios hechos en otra pestaña o por la API.
- La web y la API pueden servirse desde el mismo Worker.

### Seguridad y límites
- Acota la ingesta de documentos y evita expresiones regulares cuadráticas.
- Lee porcentajes en una sola pasada, sin backtracking.
- Rechaza mutaciones que vienen de otros orígenes u hosts.
- Añade cabeceras anti-framing a la web.
- Acota las dimensiones que se pasan al prompt de intención.
- Limita las páginas y el texto extraído de cada PDF.
- Topa el número de datasets, las filas almacenadas y el corpus total de fragmentos.

### Corregido
- Normaliza `registro_id` al detectar CSV duplicados.

### Mantenimiento
- Ignora los resultados de evaluación y las cachés de Python.
- Limpia comentarios redundantes y corrige los inexactos.

### Documentación
- Aclara el alcance local sin autenticación y los topes de ingesta.
- Refresca la evidencia de `npm run verify` con el código final y los topes.
- Guía de arranque desde cero con `make`.
- La interfaz se abre en `localhost:4321`: desde `127.0.0.1` el navegador trata la API como otro sitio y la API rechaza las preguntas con 403.
- Video de demostración (`docs/video/demo_quala.mp4`): preguntas del enunciado verificadas, vista de Estadísticas y tres preguntas nuevas sobre un grupo sintético diseñado para provocar fallos.

## 2026-11-28

### Agregado
- Los períodos se nombran como se dicen («1.er trimestre de 2026») y solo se comparan períodos del mismo largo.
- Carga de CSV con el corte elegido por el analista y mensajes sin jerga.
- Cada respuesta trae titular, cifras clave y nivel de certeza.
- Web: respuesta jerarquizada, panel de carga más claro y selector «Comparar».
- Carga unificada de CSV y documentos en una sola vista.
- Selector de proveedor LLM por consulta (automático, Gemini o local), visible solo en la barra superior.
- La comparación se generaliza a todos los trimestres (T1–T4).
- Las preguntas abiertas pasan por el conducto normal, sin plantilla, y se reemplazan las genéricas por preguntas del caso.

### Corregido
- Datos: normaliza nombres, acepta CSV con encabezados distintos y resiste las trampas de los datos sintéticos.
- Documentos: lee bien cifras, negaciones, regiones e inyecciones.
- Verificador: cada porcentaje debe salir de un cálculo, con su región y su signo.
- API: resuelve bien marcas, cortes, métricas y contradicciones.

### Pruebas
- Casos para intentar romper la carga, los documentos, el verificador y los cálculos.
- Las 22 debilidades encontradas pasan a ser tests normales; se añade una sobre calificativos de magnitud.
- Paquete sintético `ejemplos/`: 4 empresas ficticias, 20 preguntas y respuestas esperadas.
- Cobertura de las trampas y documentación del contrato de respuestas.

### Mantenimiento
- Lint con Biome, auditoría de dependencias y Makefile.
- Prompt actualizado a `system_v10`; se quita la versión obsoleta de la configuración.
- Simplifica la comprobación del total en los hallazgos.

### Documentación
- README y contrato de datos generalizados para cualquier dataset.
- Evidencia de consultas y de `verify` actualizada a `system_v10`.
- Preguntas abiertas del caso Brío y comparación por trimestres.

## 2026-11-27

### Agregado
- Enunciado y materiales del caso.
- Toolchain y reglas de ignore.
- Pipeline de datos y artefactos derivados verificados.
- API Hono con analítica, evidencia, D1 y LLM híbrido.
- Panel Astro para verificar respuestas.
- Marcas generalizadas y verificación reforzada.
- Flujo «verificar primero y redactar después», con carga genérica de documentos.
- Interfaz de chat, panel de estadísticas y carga de los documentos del caso.

### Auditoría
- Revisión con NIST AI RMF, code review y simplificación.

### Documentación
- Metodología y referencias; materiales reubicados.
- Se eliminan el plan antiguo y las copias de materiales que el código ya no usa.
