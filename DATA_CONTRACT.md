# Contrato de datos y salidas verificables

Este documento fija lo que la aplicación puede afirmar de **cualquier dataset cargado**, y con qué ID se puede citar. Es el contrato entre la capa determinista y el LLM. Los ejemplos concretos del dataset incluido se identifican como tales; el contrato no depende de una marca, región ni período concretos.

## 1. CSV de ventas

Formato aceptado (también para CSV cargados por API): 9 columnas exactas, en este orden, con BOM UTF-8 detectado y eliminado:

`registro_id`, `mes`, `marca`, `region`, `canal`, `punto_venta_id`, `presentacion`, `unidades`, `venta_neta_cop`.

Cada CSV se identifica por SHA-256. Los meses `AAAA-M` se normalizan a `AAAA-MM`; se requieren al menos dos meses válidos. Un CSV cargado no puede solapar meses con otro dataset registrado; el analista puede elegir el mes de corte y ver avisos si los dos períodos tienen distinta duración.

Dataset incluido (caso del enunciado): `data/raw/02_Ventas_2026.csv`, SHA-256 `05a505ecdee72a7e7ad810f81a45d1438856d8c68224f6d8862edb533cf7719a`, 4000 filas crudas, `2026-01`…`2026-06`, corte `2026-03` (enero–marzo frente a abril–junio). Sus formas canónicas, derivadas del propio archivo, son Senda (822), Luma (805), Nativa (798), Brío (789: `Brio` 788 + `BRIO` 1) y Rizo (786).

Las marcas, regiones, canales y presentaciones del dataset activo salen de las filas (`deriveDimensions()`); no hay una lista fija. `canonicalBrand()` pliega variantes tipográficas de un mismo dataset, pero conserva tildes que distinguen marcas cuando ambas aparecen (`Peña` ≠ `Pena`). **No existe filtro de marca por defecto**: sin marca, `Facts.filters.brand = null` y se analiza el universo completo del dataset seleccionado.

T1/T2 son solo nombres internos: la comparación puede ser mes contra mes, trimestre contra trimestre, semestre contra semestre o año contra año, según los meses disponibles y el corte elegido. `describePeriod()` escribe los nombres legibles en la respuesta; solo se comparan períodos consecutivos del mismo largo.

## 2. Reglas de calidad A1–A11

Aplicadas antes de cualquier agregación, al dataset incluido y a los cargados.

| Código | Regla | Efecto |
|---|---|---|
| A1 | `registro_id` duplicado | Conserva la última (corrección contable); el resto a cuarentena |
| A2 | Mes fuera de `YYYY-MM` | Normaliza `AAAA-M` si es válido; si no, cuarentena |
| A3 | `venta_neta_cop` no numérica | Cuarentena; los puntos como separador de miles son válidos |
| A4 | Valores negativos | Se conservan como devoluciones y se restan; no van a cuarentena |
| A5 | Marca no canónica | Normaliza al catálogo derivado y reporta la variación |
| A6 | Espacios en `región` | Recorta y marca |
| A7 | Espacios en otros campos categóricos | Recorta y marca |
| A8 | `unidades` faltante | Conserva la fila para COP; la excluye de unidades |
| A9 | BOM UTF-8 | Se elimina y queda registrado |
| A10 | Alias y variantes tipográficas | Unifica guiones/espacios e invisibles; variantes del dataset (`Los Llanos` → `Llanos`, `Ecommerce` → `e-commerce`) |
| A11 | `registro_id` vacío | Cuarentena |

Las filas en cuarentena se excluyen de los cálculos y se informan en `quality`. En el dataset incluido, 4000 crudas → 3997 limpias, 3 en cuarentena (congelado en `apps/api/test/golden.json`). Los cuatro grupos de `ejemplos/` cubren cada regla con otros valores.

## 3. Contrato de hechos (`Facts`)

Solo estos IDs pueden aparecer como `calc_id` en una respuesta aprobada:

`dataset_range`, `total`, `region_pct`, `region_abs`, `channel`, `presentation`, `monthly`, `monthly_region`, `quarterly`, `decomposition`, `decline_share`, `inference_ci`, `quality`.

Fórmulas: `Δ = V_T2 − V_T1`; `Δ% = (V_T2 / V_T1 − 1) × 100`; `efecto volumen + efecto precio/mezcla = Δ`. `ranking.worstRegion` es la región con la variación porcentual más negativa; si todas son positivas, es la de menor variación y **no se llama caída**. `ranking.tiedWorst` reúne todas las regiones empatadas (diferencia < 0,005 pp) para nombrarlas juntas.

`design_flag` es siempre `false`: la descomposición es contable, no causal. Si la pregunta pide otro corte, se calcula un segundo `Facts` con su propio ranking; si pide dos métricas, ambas se calculan sobre las mismas filas y se escriben con dos decimales.

### Inferencia

`inference_ci` contiene bootstrap percentil sobre transacciones individuales del CSV activo: 1000 remuestreos, semilla `20260630`, IC95 por región y período. Es inferencia del período observado; no estima la población ni demuestra causalidad.

## 4. Evidencia documental

Los documentos se procesan con un único extractor (`apps/api/src/domain/documents.ts`) para PDF, DOCX, Markdown y TXT, tanto el corpus precargado (`data/raw/documents.json`) como los cargados con `POST /api/documents` (D1: tablas `documents` y `document_chunks`). La búsqueda es BM25 sobre los fragmentos; no es semántica.

Cada fragmento tiene: `id` (el declarado por el documento, p. ej. `REP-01`, o `CÓDIGO-nn` generado), `doc`, `doc_id`, `source` (`reporte` | `consumidor` | `canales` | `otro`, elegido al cargar), `section`, `region` (catálogo derivado del CSV), `theme`, `text` y `security_flag`.

`security_flag=true` marca instrucciones dirigidas a un asistente o contenido declarado no verificado: el fragmento no se recupera (salvo búsqueda exacta por ID), no se envía al LLM y no puede citarse.

## 5. Reglas de respuesta

La conclusión y los hallazgos `F1…Fn` los escribe el código; el LLM aporta la síntesis, las hipótesis y los límites. La versión del prompt es `system_v10`, constante en `apps/api/src/prompts/system.ts` y visible en la traza; no se lee de una variable de entorno. Cada oración del LLM se verifica y se descarta, con motivo registrado, si:

1. contiene una cifra que no aparece en hechos, hallazgos ni evidencia mostrada;
2. afirma causalidad como hecho sin diseño causal (`design_flag=false`);
3. asigna la mayor caída a una región distinta de `ranking.worstRegion` sin marcarla como afirmación de una fuente;
4. atribuye a una fuente una región que esa fuente no afirma;
5. es una hipótesis sin `evidence_id` válido;
6. cita un fragmento que no menciona ni el tema ni la región de lo afirmado;
7. presenta como coincidente una cifra que el sistema ya marcó como refutada.
8. usa un calificativo de magnitud («leve», «fuerte», «moderado») junto a un cambio: el código no calcula magnitudes verbales.

Reglas deterministas adicionales, derivadas del propio dataset y de la pregunta (no de respuestas fijas):

- Si la pregunta cita literalmente dos marcas que el dataset distingue (`Trace.brands`), se calcula cada una por separado y la conclusión las presenta juntas sin unificarlas.
- Si pide dos cortes, se calcula un segundo `Facts` con el corte indicado; cada corte tiene su propio ranking y la verificación distingue sus marcadores temporales.
- Si pide dinero y unidades a la vez, se calculan y se explican las dos variaciones con la misma fila de datos; ambas se escriben con dos decimales para que el signo y la precisión no se confundan al redondear.
- Si el ranking tiene empatadas las regiones de menor variación, la conclusión y la síntesis cualitativa que pregunte por esa región nombran todas las empatadas.
- Si una marca coincide con una región del dataset, una cifra documental de ventas o unidades de esa marca se compara con el total de la marca, nunca con la región homónima.
- En una comparación con filtro de región, una cifra documental del total de la marca se comprueba igualmente contra el total, aunque la pregunta nombre una región.
- Una cifra documental de canal o formato se compara con la serie unificada (tolerancia 0,05 pp), no con una grafía suelta.

Después, la respuesta se publica solo si: `answer_type` coincide con la intención, todo `calc_id` existe, todo `evidence_id` existe y no está bloqueado, y las preguntas de confiabilidad incluyen un bloque de límites. Si no, la API devuelve `status: "abstain"` (o `clarify` si falta una marca) con las razones en la traza.

Códigos HTTP de `POST /api/ask`: `200` para `ok`, `abstain` y `clarify`; `400` si la entrada o los datos no son válidos (por ejemplo, un dataset inexistente); `503` si ningún proveedor de LLM responde; `500` para fallos internos, como una base de datos sin configurar. Los errores que produce `ask` incluyen la traza; los rechazos previos del esquema (por ejemplo, un JSON mal formado) responden `{ status, message }` sin traza.
