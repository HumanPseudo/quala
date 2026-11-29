# Preguntas de prueba — paquete `ejemplos/`

Cada grupo tiene **5 documentos para cargar** (`01_...` a `05_...`). Este archivo y
`RESPUESTAS.md` **no se suben** a la aplicación. Carga un grupo a la vez: el CSV como dataset y los
cuatro documentos restantes con la fuente indicada (contexto y consultoría como `otro`/`consumidor`,
observaciones como `canales`, reporte como `reporte`). No mezcles grupos: cada uno tiene su propio
catálogo de marcas y regiones.

## Grupo 1 — Vereda Lácteos (`02_Ventas_2025.csv`)

1. **(quantitative)** ¿Cuál fue la región con la mayor caída porcentual de ventas netas de Alba entre T1 y T2 de 2025? Da T1, T2 y Δ%.
2. **(quantitative)** ¿Cómo le fue a Peña y a «Pena»? ¿Se deben unir las dos marcas?
3. **(quantitative)** ¿Subieron o bajaron las ventas de Alba en Caribe si las devoluciones se restan?
4. **(contrast)** El reporte dice que Alba cayó -12,92 % y que Centro-Oriente es la peor región. ¿Es correcto?
5. **(reliability)** ¿Podemos afirmar que las promociones de la competencia causaron la caída de Alba?

## Grupo 2 — Brisa Cuidado Personal (`02_Ventas_FY2026.csv`)

1. **(quantitative)** ¿Cuánto cambiaron las unidades de Costa entre T1 y T2? ¿Y el dinero?
2. **(quantitative)** ¿Cuál fue la peor región de Costa en COP? Da su Δ%.
3. **(quantitative)** ¿Cómo le fue a Costa en la región Costa? Evita confundir marca y región.
4. **(contrast)** El reporte afirma que las unidades cayeron -0,74 % y las ventas -8,00 %. ¿Qué hay de cierto?
5. **(reliability)** ¿Es válido afirmar que el pico de diciembre explica el resultado del trimestre?

## Grupo 3 — Río Claro Bebidas (`02_Ventas_S2_2024.csv`)

1. **(quantitative)** ¿Cuál fue la región con menor crecimiento de Ola? ¿Hay empate?
2. **(quantitative)** ¿Cuánto creció el canal E-commerce de Ola al unificar las tres grafías?
3. **(contrast)** El reporte dice que «e-commerce» creció +10,15 %. ¿Es una lectura correcta?
4. **(integrated)** Según consumidores y canales, ¿qué temas aparecen en la región con menor crecimiento? Cita fuentes.
5. **(reliability)** ¿Puede afirmarse que el canal E-commerce causó el crecimiento de Ola?

## Grupo 4 — Huella Mascotas (`02_Ventas_2025.csv`)

1. **(quantitative)** ¿Creció o cayó Huella en el segundo semestre de 2025? Da T1, T2 y Δ%.
2. **(quantitative)** ¿Cuál fue la peor región del semestre y cuál fue la peor del Q4?
3. **(quantitative)** ¿Qué pasó con el formato Familiar: subió o bajó? Distigue COP de unidades.
4. **(contrast)** El reporte dice que Huella creció en el segundo semestre porque Familiar subió. ¿Es correcto?
5. **(insufficient)** ¿Cuál será la demanda de Huella en 2026?

## Preguntas abiertas (caso Brío, dataset incluido)

Preguntas de diagnóstico como las haría el equipo de mercadeo, sin pedir una cifra concreta. No tienen
plantilla ni respuesta fija: pasan por el mismo conducto (intención → cálculo → evidencia → LLM →
verificador) y se resuelven por la ruta integrada.

1. **(integrated)** ¿Qué está pasando con Brío en el primer semestre de 2026?
2. **(integrated)** ¿Qué dicen los consumidores y los puntos de venta sobre Brío, y en qué regiones se refleja en las ventas?
3. **(integrated)** ¿Qué no sabemos todavía sobre la caída de Brío y qué dato haría falta para comprobarlo?

## Trimestres (cualquier dataset)

La comparación por defecto es la del enunciado (T1 frente a T2 de 2026). Si la pregunta nombra
trimestres o semestres (T1–T4, Q4, «tercer trimestre de 2025», «segundo semestre», «último trimestre»),
se comparan esos; un trimestre solo se compara con el anterior. Con Huella (año 2025 completo):

1. **(quantitative)** ¿Qué región de Huella cayó más entre T3 y T4?
2. **(quantitative)** ¿Qué pasó con Huella en el T1 de 2026? (no está en los datos)
