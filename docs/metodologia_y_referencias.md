# Metodología y referencias

Este documento explica **cómo se construye una respuesta**, qué método se aplica en cada etapa y en qué investigación se apoya. Cada sección indica el archivo donde vive la regla, para que pueda auditarse.

## 1. Principio rector: verificar primero, redactar después

> El código decide **qué** se afirma y con qué cifras. El LLM decide **cómo** decirlo y qué hipótesis documentales lo acompañan. Ninguna oración del LLM se publica sin pasar por el verificador.

Las respuestas de los LLM sobre datos estructurados fallan sobre todo en dos puntos: la aritmética y la atribución a fuentes ([Ji et al., 2023](#ref-ji)). Por eso el sistema separa las responsabilidades:

| Responsabilidad | Quién la ejecuta | Por qué |
|---|---|---|
| Cálculos y cifras | Código determinista | Los LLM cometen errores aritméticos aunque descompongan bien el problema; delegar el cálculo a código ejecutable los elimina ([Gao et al., 2023 — PAL](#ref-pal)). |
| Qué se afirma (contenido) | Código: conclusión + hallazgos numerados `F1…Fn` | Separar la planificación del contenido de la redacción mejora la fidelidad a los datos ([Puduppully, Dong y Lapata, 2019](#ref-puduppully)). |
| Veredicto sobre afirmaciones de documentos | Código: soportada / refutada / no verificable | Etiquetado de tres clases de la verificación de hechos ([Thorne et al., 2018](#ref-fever); [Wang et al., 2021](#ref-semtab)). |
| Redacción, hipótesis, citas | LLM | Es donde aporta: sintetizar en lenguaje natural y relacionar documentos con hallazgos. |
| Publicar o abstenerse | Verificador determinista | Cada oración debe ser atribuible a una fuente identificada ([Rashkin et al., 2023](#ref-ais)). |

## 2. Ruta de una pregunta

| # | Etapa | Regla | Código |
|---|---|---|---|
| 1 | Datos | Contrato de 9 columnas, SHA-256, reglas de calidad A1–A11 | `scripts/prepare_data.py`, `domain/quality.ts` |
| 2 | Dimensiones | Marcas, regiones, canales y presentaciones **derivadas del CSV** seleccionado | `domain/catalog.ts` |
| 3 | Intención | LLM con esquema JSON construido con esas dimensiones + léxico de señales que corrige clases sin señal | `domain/intent.ts` |
| 4 | Analítica | KPIs, ranking, descomposición volumen/precio con `calc_id` | `domain/analytics.ts` |
| 5 | Evidencia | BM25 sobre los fragmentos de los documentos seleccionados | `domain/evidence.ts` |
| 6 | Hallazgos | Conclusión y `F1…Fn` según la intención; contraste de afirmaciones, evaluación causal o triangulación | `domain/findings.ts`, `domain/claims.ts` |
| 7 | Redacción | LLM con gramática dependiente de la entrada (solo IDs mostrados) | `domain/generate.ts`, `prompts/system.ts` |
| 8 | Verificación por oración | Descarta oraciones no atribuibles y registra el motivo | `domain/validate.ts` (`groundText`) |
| 9 | Validación final | Estructura, IDs y cifras; si falla, `abstain` | `domain/validate.ts` (`validateAnswer`) |
| 10 | Traza | Datasets, documentos, intención (LLM y final), proveedor, modelo, descartes | `domain/assistant.ts` |

## 3. Datos de ventas y calidad

Las reglas A1–A11 se aplican antes de cualquier agregación ([DATA_CONTRACT.md](../DATA_CONTRACT.md)): duplicados, meses inválidos, ventas no numéricas y filas sin ID van a cuarentena; las negativas se restan como devoluciones; marca, alias regionales, guiones invisibles, espacios, miles con punto, unidades faltantes y BOM se normalizan y se informan. El hallazgo `F1` de cada respuesta dice cuántas filas se excluyeron y cuántos valores se normalizaron, de modo que el tratamiento de inconsistencias es visible cuando afecta el resultado.

Fórmulas (`domain/analytics.ts`), con `V` = venta neta y `U` = unidades:

| Métrica | Fórmula |
|---|---|
| Variación | `Δ = V_T2 − V_T1`; `Δ% = (V_T2 / V_T1 − 1) × 100` |
| Descomposición | efecto volumen `(U_T2 − U_T1) × P_T1` + efecto precio/mezcla `U_T2 × (P_T2 − P_T1)` = `Δ` |
| Participación en la caída | `Δ_región / Δ_total × 100` |

La descomposición es una identidad contable, no un modelo causal. El intervalo bootstrap del ticket promedio por región ([Efron, 1979](#ref-efron)) describe el período observado y no estima la población.

## 4. Documentos: ingesta genérica

Todos los documentos pasan por el mismo extractor (`domain/documents.ts`), tanto los precargados (`apps/api/scripts/build_corpus.ts`, configurados en `data/raw/documents.json`) como los que el analista carga con `POST /api/documents`:

1. **Extracción con estructura.** PDF (`unpdf`): se eliminan los encabezados y pies que se repiten entre páginas. DOCX (`fflate` + XML): los títulos pasan a ser sección, las viñetas se agrupan bajo su título y cada fila de tabla es un bloque. Markdown y TXT: los títulos `#` y las tablas `|`.
2. **Identificadores.** Si el documento declara un ID al inicio del bloque (patrón `LETRAS(-SEGMENTO)*-NÚMERO`, por ejemplo `REP-01` u `OC-SUR-01`), se conserva. Si no, se genera `CÓDIGO-nn` a partir del nombre del archivo.
3. **Metadatos.** La región se detecta con el catálogo derivado del CSV, el tema con un léxico de categorías de consumo masivo (precio, disponibilidad, formatos, promociones) y el tipo de fuente lo declara quien carga el documento (reporte, consumidor, canales u otro).
4. **Seguridad.** Los fragmentos con instrucciones dirigidas a un asistente, o que se declaran a sí mismos como no verificados, se marcan `security_flag`. No llegan al LLM, no se pueden citar y aparecen como «Bloqueado» en la interfaz. Esta es la defensa ante la inyección indirecta de prompts ([Greshake et al., 2023](#ref-greshake); OWASP LLM01). La prueba `documents.test.ts` usa el DOCX original del paquete, que contiene la inyección real, y verifica que se bloquea sin ninguna regla específica del caso.

**Recuperación.** Un único índice BM25 (`k1 = 1,2`, `b = 0,75`; [Robertson y Zaragoza, 2009](#ref-bm25)) sobre los fragmentos de los documentos seleccionados, con expansión por sinónimos del dominio y coincidencia exacta de ID. Es determinista y no requiere un modelo de embeddings.

## 5. Contraste de afirmaciones contra los datos

`extractClaims` (`domain/claims.ts`) recorre cada oración de los documentos. Las preguntas («¿Es Centro…?») se ignoran porque no son afirmaciones. Detecta cuatro tipos y les asigna un veredicto de tres clases, como en FEVER y SEM-TAB-FACTS:

| Tipo | Ejemplo | Veredicto |
|---|---|---|
| Variación reportada | «Centro −23 %» | Se compara con el Δ% calculado: **soportada** si la diferencia es ≤ 1 punto porcentual (redondeo); si no, **refutada** |
| Región más afectada | «Centro, región con mayor caída» | Se compara con el ranking determinista |
| Atribución causal cuantificada | «las promociones explican el 70 %» | **No verificable**: exige un diseño causal que los insumos no tienen |
| Señal operativa / recomendación | «faltantes en Sur», «campañas en Centro» | **No verificable** con ventas; se informa si coincide con la región de mayor caída |

En el caso entregado, el reporte comercial asigna −23 % a Centro y −7 % a Sur, mientras los datos muestran −9,03 % y −30,27 %. Las otras tres regiones coinciden dentro de la tolerancia. El sistema concluye que el reporte **intercambió Centro y Sur**.

## 6. Causalidad

Para preguntas del tipo «¿X causó la caída?», `assessCausality` evalúa criterios inspirados en los aspectos de asociación de [Hill (1965)](#ref-hill): medición de la exposición en los datos, temporalidad (¿hay línea base?), consistencia entre fuentes, coherencia espacial con la caída, diseño causal o grupo de control, cuantificaciones declaradas y explicaciones alternativas. Hill advirtió que sus criterios no son una lista de verificación que pruebe causalidad. Aquí se usan para mostrar **qué falta** para poder afirmarla. Mientras no exista un diseño causal (`design_flag = false`), la conclusión es siempre «no se puede afirmar», y el verificador descarta cualquier oración que afirme causalidad como hecho.

## 7. Triangulación entre fuentes

Para preguntas explicativas, `triangulate` arma una matriz de convergencia por tema ([O'Cathain, Murphy y Nicholl, 2010](#ref-ocathain)): qué dice cada tipo de fuente, en qué regiones y qué muestran los datos (por ejemplo, la caída es de volumen y no de precio propio). Un tema es **convergente** solo si al menos dos tipos de fuente lo reportan en la región de mayor caída. Convergencia significa asociación, no causa.

## 8. Redacción con el LLM y verificación

**Gramática dependiente de la entrada.** El esquema JSON de cada petición enumera solo los IDs de hallazgos y de evidencia que se mostraron al modelo. El decodificador restringido (llama.cpp con GBNF, o `responseJsonSchema` en Gemini) no puede emitir una cita inventada ([Geng et al., 2023](#ref-geng)).

**Atribución.** El LLM cita `[F#]` en la síntesis e IDs de evidencia en cada hipótesis, como en la generación con citas de [Gao et al. (2023) — ALCE](#ref-alce). Una hipótesis sin fuente válida se descarta.

**Revisión por oración.** Inspirada en RARR ([Gao et al., 2023](#ref-rarr)), pero determinista: en vez de abstenerse por una sola frase mala, el verificador elimina solo la oración no atribuible y registra el motivo. Los motivos son: cifra que no aparece en hechos ni en evidencia, causalidad afirmada, calificativo de magnitud («leve», «fuerte») junto a un cambio, región que contradice el ranking o atribución falsa a una fuente («el reporte dice Sur» cuando dice Centro). Los descartes se muestran en la interfaz y en la traza.

**Abstención.** Si tras el filtrado falla la estructura (IDs inexistentes, `calc_id` desconocido, falta el bloque de límites en una pregunta de confiabilidad), la API responde `abstain`. Es la opción de rechazo clásica ([Chow, 1970](#ref-chow)): mejor no responder que responder sin respaldo.

## 9. Proveedor del LLM

Se usa un solo modelo por consulta, para dos llamadas: intención y redacción.

- `LLM_PROVIDER=auto`: Gemini 3.5 Flash-Lite (modalidad gratuita) si hay `GOOGLE_API_KEY`; después NVIDIA si hay `NVIDIA_API_KEY`; si ninguno está disponible o falla, Qwen2.5-3B-Instruct local con llama.cpp.
- `local`, `gemini` o `nvidia` fuerzan un proveedor.
- La clave solo vive en `apps/api/.dev.vars` (no versionado). Sin ningún proveedor disponible, la API responde `503` en vez de inventar.

## 10. Preguntas abiertas y períodos

**Sin respuestas fijas.** Las preguntas abiertas de diagnóstico («¿qué está pasando con Brío?», «¿qué dicen los consumidores…?», «¿qué no sabemos todavía…?») no tienen plantilla: pasan por el conducto normal con verificador. Unas señales léxicas (`intent.ts`) las dirigen a la ruta integrada, que combina cifras, triangulación por tema y región, hipótesis citadas e información insuficiente. Si la pregunta no pide una causa ni nombra un factor, no se usa la ruta causal, porque evaluaría «el factor mencionado».

**Seguridad.** `securityReason()` se ejecuta antes de elegir ruta: una instrucción incrustada en la pregunta se abstiene sin llamar al LLM ni abrir el corpus. La pregunta es dato, nunca instrucción (OWASP LLM01).

**Períodos.** La comparación es siempre «período A frente a período B»; `quarters.ts` decide qué meses son A y B. Sin mención se usa el corte del dataset (enunciado: T1 frente a T2 de 2026). La pregunta puede nombrar trimestres o semestres de cualquier año (T1–T4, Q4, «tercer trimestre de 2025», «segundo semestre», «último trimestre»); un trimestre solo se compara con el anterior, y un período ausente produce abstención con la lista de trimestres disponibles. Cuando el CSV trae más de dos trimestres, la respuesta añade la serie trimestral completa (`calc_id: quarterly`).

## 11. Limitaciones conocidas

- La detección de afirmaciones es por reglas: cubre los cuatro tipos descritos, no cualquier afirmación en lenguaje libre.
- El léxico de temas y de señales de intención está pensado para consumo masivo en español; otro dominio requiere ampliarlo.
- BM25 es léxico: no encuentra paráfrasis sin palabras en común más allá de los sinónimos declarados.
- Los PDF escaneados sin capa de texto no se pueden procesar (no hay OCR).
- Con el modelo local en CPU, una consulta tarda entre 1 y 2,5 minutos.

## Referencias

<a id="ref-chow"></a>Chow, C. K. (1970). On optimum recognition error and reject tradeoff. *IEEE Transactions on Information Theory*, 16(1), 41–46. https://doi.org/10.1109/TIT.1970.1054406

<a id="ref-efron"></a>Efron, B. (1979). Bootstrap methods: Another look at the jackknife. *The Annals of Statistics*, 7(1), 1–26. https://doi.org/10.1214/aos/1176344552

<a id="ref-alce"></a>Gao, T., Yen, H., Yu, J. y Chen, D. (2023). Enabling large language models to generate text with citations. *EMNLP 2023*. https://arxiv.org/abs/2305.14627

<a id="ref-pal"></a>Gao, L., Madaan, A., Zhou, S., Alon, U., et al. (2023). PAL: Program-aided language models. *ICML 2023*, PMLR 202. https://proceedings.mlr.press/v202/gao23f.html

<a id="ref-rarr"></a>Gao, L., Dai, Z., Pasupat, P., et al. (2023). RARR: Researching and revising what language models say, using language models. *ACL 2023*, 16477–16508. https://arxiv.org/abs/2210.08726

<a id="ref-geng"></a>Geng, S., Josifoski, M., Peyrard, M. y West, R. (2023). Grammar-constrained decoding for structured NLP tasks without finetuning. *EMNLP 2023*, 10932–10952. https://doi.org/10.18653/v1/2023.emnlp-main.674

<a id="ref-greshake"></a>Greshake, K., Abdelnabi, S., Mishra, S., Endres, C., Holz, T. y Fritz, M. (2023). Not what you've signed up for: Compromising real-world LLM-integrated applications with indirect prompt injection. *AISec@CCS 2023*, 79–90. https://arxiv.org/abs/2302.12173

<a id="ref-hill"></a>Hill, A. B. (1965). The environment and disease: Association or causation? *Proceedings of the Royal Society of Medicine*, 58(5), 295–300. https://doi.org/10.1177/003591576505800503

<a id="ref-ji"></a>Ji, Z., Lee, N., Frieske, R., et al. (2023). Survey of hallucination in natural language generation. *ACM Computing Surveys*, 55(12), 1–38. https://doi.org/10.1145/3571730

<a id="ref-ocathain"></a>O'Cathain, A., Murphy, E. y Nicholl, J. (2010). Three techniques for integrating data in mixed methods studies. *BMJ*, 341, c4587. https://doi.org/10.1136/bmj.c4587

<a id="ref-puduppully"></a>Puduppully, R., Dong, L. y Lapata, M. (2019). Data-to-text generation with content selection and planning. *AAAI 2019*, 33, 6908–6915. https://doi.org/10.1609/aaai.v33i01.33016908

<a id="ref-ais"></a>Rashkin, H., Nikolaev, V., Lamm, M., Aroyo, L., Collins, M., Das, D., et al. (2023). Measuring attribution in natural language generation models. *Computational Linguistics*, 49(4), 777–840. https://doi.org/10.1162/coli_a_00486

<a id="ref-bm25"></a>Robertson, S. y Zaragoza, H. (2009). The probabilistic relevance framework: BM25 and beyond. *Foundations and Trends in Information Retrieval*, 3(4), 333–389. https://doi.org/10.1561/1500000019

<a id="ref-fever"></a>Thorne, J., Vlachos, A., Christodoulopoulos, C. y Mittal, A. (2018). FEVER: A large-scale dataset for fact extraction and VERification. *NAACL 2018*, 809–819. https://doi.org/10.18653/v1/N18-1074

<a id="ref-semtab"></a>Wang, N. X. R., Mahajan, D., Danilevsky, M. y Rosenthal, S. (2021). SemEval-2021 Task 9: Fact verification and evidence finding for tabular data in scientific documents (SEM-TAB-FACTS). *SemEval-2021*, 317–326. https://doi.org/10.18653/v1/2021.semeval-1.39

Seguridad: [NIST AI Risk Management Framework 1.0](https://www.nist.gov/itl/ai-risk-management-framework), [NIST AI 600-1 (Generative AI Profile)](https://doi.org/10.6028/NIST.AI.600-1) y [OWASP Top 10 for LLM Applications](https://genai.owasp.org/llm-top-10/) (LLM01: Prompt Injection).
