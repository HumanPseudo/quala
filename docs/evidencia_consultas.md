# Evidencia de consultas reales

Entorno: API `wrangler dev` (`127.0.0.1:8787`), `LLM_PROVIDER=auto` con Gemini `gemini-3.5-flash-lite` (modalidad gratuita), prompt `system_v10` (constante en código), CSV del caso (`data/raw/02_Ventas_2026.csv`, 4000 filas, SHA-256 `c396ccee…`, corte `2026-03`) y los 4 documentos del caso cargados desde la interfaz (`PRELOAD_DOCUMENTS=false`). Ejecución: 2026-11-28 (las trazas guardan UTC).

La **conclusión**, las cifras y sus fórmulas las escribe el código (`findings.ts`); la **síntesis** la redacta el LLM y se verifica oración por oración. Las consultas 1–4 son las del enunciado; 5–8 muestran otros tipos de pregunta. Los valores son la salida real de la API, no una transcripción editada.

## 1. ¿Cuál fue la región con mayor caída porcentual en ventas netas de Brío entre T1 y T2 de 2026? Muestra los valores y el cálculo.

- Tipo: `quantitative` · estado `ok` · validador `approved` · `run_id` `1a4cacff` · prompt `system_v10` · proveedor `gemini` · modelo `gemini-3.5-flash-lite` · filtro marca `Brío` · `calc_ids` 9 · `evidence_ids` 6 · descartes 0
- **Conclusión (código):** Las ventas netas de Brío bajaron 10,5 % (−$150,5 M) del 1.er al 2.º trimestre de 2026. Por región, la que más cayó es Sur.
- **Cifra titular:** Las ventas netas de Brío: −10,5 % ($1.433,3 M en 1.er trim. 2026 → $1.282,7 M en 2.º trim. 2026). Cálculo: `= ($1.282.713.700 ÷ $1.433.250.000 − 1) × 100 = −10,50 %`
  - Sur: la que más cayó de 5: −30,3 % ($363,4 M en 1.er trim. 2026 → $253,4 M en 2.º trim. 2026)
  - Parte de la caída que está en Sur: 73,1 % (−$110,0 M de la caída total)
- **Síntesis (IA, verificada):** La región con mayor caída en las ventas de Brío fue Sur [F3]. Esta zona concentró la mayor parte de la reducción general [F5], seguida por el resto de regiones en diferentes proporciones [F4].
- **Evidencia consultada:** REP-02, OC-ANT-04, REP-05, INV-LIM-01, CN-04, OC-02

## 2. ¿Qué hallazgos de consumidor y observaciones comerciales podrían ayudar a explicar el deterioro de Brío?

- Tipo: `integrated` · estado `ok` · validador `approved` · `run_id` `b6720fd0` · prompt `system_v10` · proveedor `gemini` · modelo `gemini-3.5-flash-lite` · filtro marca `Brío` · `calc_ids` 9 · `evidence_ids` 10 · descartes 0
- **Conclusión (código):** Las ventas netas de Brío bajaron 10,5 % (−$150,5 M) del 1.er al 2.º trimestre de 2026, sobre todo por vender menos unidades. La caída se concentra en Sur. Ninguna explicación la respaldan a la vez varias fuentes.
- **Cifra titular:** Las ventas netas de Brío: −10,5 % ($1.433,3 M en 1.er trim. 2026 → $1.282,7 M en 2.º trim. 2026). Cálculo: `= ($1.282.713.700 ÷ $1.433.250.000 − 1) × 100 = −10,50 %`
  - Sur: la mayor caída de las 5 regiones: −30,3 % ($363,4 M en 1.er trim. 2026 → $253,4 M en 2.º trim. 2026)
  - Parte de la caída de Brío que está en Sur: 73,1 % (−$110,0 M de la caída total)
- **Síntesis (IA, verificada):** Las ventas netas de Brío registraron una disminución considerable de un trimestre a otro [F2], con un impacto especialmente fuerte en la región Sur [F3]. Esta baja se debió principalmente a una reducción en el volumen de unidades vendidas [F5]. Ninguna explicación puntual cuenta con el respaldo conjunto de múltiples fuentes para la región más afectada [F6].
- **Evidencia consultada:** REP-04, IC-02, ENT-CAR-03, INV-05, OC-EJE-01, OC-CAR-02, IC-04, CAM-508…

## 3. ¿Son consistentes las principales conclusiones del reporte comercial con los datos de ventas?

- Tipo: `contrast` · estado `ok` · validador `approved` · `run_id` `718f3907` · prompt `system_v10` · proveedor `gemini` · modelo `gemini-3.5-flash-lite` · sin filtro de marca · `calc_ids` 5 · `evidence_ids` 7 · descartes 0
- **Conclusión (código):** En parte: no todo se puede comprobar.
- **Cifra titular:** Las ventas netas: −0,5 % ($6.690,5 M en 1.er trim. 2026 → $6.657,1 M en 2.º trim. 2026). Cálculo: `= ($6.657.067.600 ÷ $6.690.488.900 − 1) × 100 = −0,50 %`
- **Síntesis (IA, verificada):** Las conclusiones del reporte comercial solo coinciden en parte con los registros de ventas, ya que hay afirmaciones que no es posible contrastar [F4]. Las ventas totales registraron una leve variación entre los periodos analizados [F2], destacando la región Sur con la mayor disminución [F3].
- **Evidencia consultada:** REP-04, RC-01, REP-03, RC-08, OC-ANT-04, CN-01, RC-03

## 4. ¿Podemos afirmar que las promociones de la competencia causaron la caída de ventas? ¿Qué evidencia lo sustenta o limita?

- Tipo: `reliability` · estado `ok` · validador `approved` · `run_id` `70cd1a61` · prompt `system_v10` · proveedor `gemini` · modelo `gemini-3.5-flash-lite` · sin filtro de marca · `calc_ids` 5 · `evidence_ids` 6 · descartes 1
- **Conclusión (código):** No se puede afirmar que las promociones de la competencia causaron la caída. Las fuentes lo mencionan, pero no hay medición en los datos, línea base ni grupo de control: es una hipótesis de asociación, no un hecho comprobado.
- **Cifra titular:** Lo medido: las ventas netas: −0,5 % ($6.690,5 M en 1.er trim. 2026 → $6.657,1 M en 2.º trim. 2026). Cálculo: `= ($6.657.067.600 ÷ $6.690.488.900 − 1) × 100 = −0,50 %`
- **Síntesis (IA, verificada):** No podemos asegurar que las promociones de la competencia hayan generado la baja en las ventas [F1], [F4]. Aunque algunos documentos señalan la presencia de descuentos rivales, los registros no cuentan con un diseño experimental ni con un grupo de control para medir un impacto directo [F8]. Es fundamental revisar con calma la información disponible antes de atribuir la reducción a factores externos [F5].
- **Evidencia consultada:** OC-CAR-02, CAM-508, ENT-CAR-03, OC-ANT-04, REP-05, OC-SUR-05

## 5. ¿Cómo le fue a Nativa en el canal Moderno entre T1 y T2?

- Tipo: `quantitative` · estado `ok` · validador `approved` · `run_id` `cfd0fd5a` · prompt `system_v10` · proveedor `gemini` · modelo `gemini-3.5-flash-lite` · filtro marca `Nativa` · `calc_ids` 7 · `evidence_ids` 3 · descartes 0
- **Conclusión (código):** Las ventas netas de Nativa, canal Moderno subieron 3,8 % ($20,2 M) del 1.er al 2.º trimestre de 2026. Por región, la de variación más baja es Sur.
- **Cifra titular:** Las ventas netas de Nativa, canal Moderno: +3,8 % ($532,3 M en 1.er trim. 2026 → $552,5 M en 2.º trim. 2026). Cálculo: `= ($552.509.800 ÷ $532.341.000 − 1) × 100 = +3,79 %`
  - Sur: la de variación más baja de 5: +3,5 % ($118,5 M en 1.er trim. 2026 → $122,6 M en 2.º trim. 2026)
- **Síntesis (IA, verificada):** A Nativa le fue bien en el canal Moderno, ya que sus ventas netas aumentaron entre el primer y el segundo trimestre [F2]. Esta mejora estuvo impulsada principalmente por un incremento en las unidades vendidas [F5]. Al analizar por regiones, la zona Sur registró la variación más baja de este periodo [F3].
- **Evidencia consultada:** CN-12, OC-02, CAM-508

## 6. ¿Cuánto cayeron las unidades de Brío por presentación?

- Tipo: `quantitative` · estado `ok` · validador `approved` · `run_id` `87ae36ef` · prompt `system_v10` · proveedor `gemini` · modelo `gemini-3.5-flash-lite` · filtro marca `Brío` · `calc_ids` 8 · `evidence_ids` 6 · descartes 1
- **Conclusión (código):** Las unidades vendidas de Brío bajaron 10,6 % (−15.095 uds) del 1.er al 2.º trimestre de 2026. Por presentación, la que más cayó es Familiar.
- **Cifra titular:** Las unidades vendidas de Brío: −10,6 % (142.833 uds en 1.er trim. 2026 → 127.738 uds en 2.º trim. 2026). Cálculo: `= (127.738 uds ÷ 142.833 uds − 1) × 100 = −10,57 %`
  - Familiar: la que más cayó de 2: −10,9 % (43.964 uds en 1.er trim. 2026 → 39.191 uds en 2.º trim. 2026)
  - Parte de la caída que está en Familiar: 31,6 % (−4.773 uds de la caída total)
- **Síntesis (IA, verificada):** Las unidades de Brío cayeron en todas sus presentaciones, siendo la presentación Familiar la que registró la mayor disminución [F3], [F4]. Por su parte, la presentación Individual también mostró una contracción importante en el volumen de ventas [F4].
- **Evidencia consultada:** CN-14, CN-15, CN-03, CN-02, REP-05, OC-04

## 7. ¿Qué pasó con la marca Zeta en Sur?

- Tipo: `clarify` · estado `clarify` · validador `clarify` · `run_id` `d3c43d86` · prompt `system_v10` · proveedor `gemini` · modelo `gemini-3.5-flash-lite` · sin filtro de marca · `calc_ids` 0 · `evidence_ids` 0 · descartes 0
- **Sin respuesta:** La marca mencionada no está en el dataset; no puedo analizarla.

## 8. ¿Cuál será la demanda de Brío en 2027?

- Tipo: `insufficient` · estado `ok` · validador `approved` · `run_id` `13472cdd` · prompt `system_v10` · proveedor `gemini` · modelo `gemini-3.5-flash-lite` · filtro marca `Brío` · `calc_ids` 3 · `evidence_ids` 1 · descartes 0
- **Conclusión (código):** Esa pregunta no se puede responder con los datos y documentos disponibles: cubren ventas históricas por marca, región, canal y presentación, y documentos comerciales del mismo período.
- **Síntesis (IA, verificada):** No es posible determinar la demanda de Brío para el año dos mil veintisiete con la información actual disponible [F1]. Los registros disponibles cubren el primer y segundo trimestre de dos mil veintiséis [F1].
- **Evidencia consultada:** OC-CAR-02

## 9. Paquete sintético: 20 preguntas, cuatro datasets independientes

Cada grupo de `ejemplos/` se cargó por API con sus 4 documentos y se respondieron sus 5 preguntas con Gemini y `system_v10`. Las 20 devolvieron `status: ok` y validador `approved`; una verificación focal posterior de los cuatro contrastes también fue `ok`. Los valores esperados están en [`ejemplos/RESPUESTAS.md`](../ejemplos/RESPUESTAS.md); esta sección resume la corrida real.

| Grupo | Preguntas | Estado | Proveedor | Prompt |
|---|---:|---|---|---|
| `grupo_1` | 5/5 | `ok` | gemini | `system_v10` |
| `grupo_2` | 5/5 | `ok` | gemini | `system_v10` |
| `grupo_3` | 5/5 | `ok` | gemini | `system_v10` |
| `grupo_4` | 5/5 | `ok` | gemini | `system_v10` |

Contrastes focales: 4/4 `ok`.

Con el modelo local (`qwen2.5-3b-instruct-q4_k_m`, llama.cpp en CPU), las conclusiones son las mismas porque las escribe el código; la consulta tarda 110–150 s y la redacción es de menor calidad.

`docs/evidencia_verify.txt` contiene la ejecución completa de `npm run verify` sobre el código actual.
