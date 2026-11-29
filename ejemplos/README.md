# Ejemplos sintéticos para probar QuaLa

Cuatro grupos independientes de **5 documentos** cada uno, inspirados en la forma de `data/raw/`
pero con empresas, marcas, regiones y cifras inventadas. Están pensados para romper la ingesta,
la normalización, la atribución y el verificador.

| Grupo | Período | Marca | Trampa principal |
| --- | --- | --- | --- |
| `grupo_1_vereda_lacteos` | ene–jun 2025 | Alba | alias `Centro-Oriente`, tilde en Peña/Pena, devoluciones |
| `grupo_2_brisa_cuidado_personal` | oct 2025–mar 2026 | Costa | unidades vacías, COP vs unidades, marca = región |
| `grupo_3_rio_claro_bebidas` | jul–dic 2024 | Ola | empate exacto, tres grafías de canal, ID con región errónea |
| `grupo_4_huella_mascotas` | 2025 | Huella | dos cortes temporales, Familiar COP vs unidades |

Cada carpeta contiene:

1. `01_Contexto_Negocio.md` — reglas del negocio (a veces en conflicto con las reglas A1–A11).
2. `02_Ventas_*.csv` — dataset con trampas de calidad.
3. `03_Investigacion_Consumidor.pdf` — evidencia cualitativa con texto invisible y encabezados repetidos.
4. `04_Observaciones_Canales.docx` — tablas, texto oculto, notas al pie y contenido bloqueado.
5. `05_Reporte_Comercial.pdf` — cifras preliminares, afirmaciones refutables e inyecciones.

**No subas** `PREGUNTAS.md`, `RESPUESTAS.md` ni `_generador/`: son ayudas, no documentos.
Las respuestas correctas están en `RESPUESTAS.md`; los valores exactos, en `_generador/verdades.json`.

Para regenerar:

```bash
python3 -I ejemplos/_generador/generar_csv.py
python3 -I ejemplos/_generador/generar_docs.py
```
