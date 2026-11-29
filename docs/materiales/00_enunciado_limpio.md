# Enunciado (texto extraído del PDF, sin formato)

QUALA | SELECCIÓN | INTELIGENCIA ARTIFICIAL

PRUEBA TÉCNICA


Ingeniero de Desarrollo IA
Nota sobre los insumos. Los datos y documentos entregados han sido generados sintéticamente para esta
evaluación y no corresponden a información empresarial real.

1. Objetivo
En Quala buscamos ingenieros capaces de transformar problemas de negocio en aplicaciones de inteligencia
artificial funcionales, confiables y sostenibles. Esta prueba permite conocer tu capacidad de desarrollar
software con IA, integrar fuentes de información, utilizar modelos de lenguaje y justificar decisiones de
ingeniería.

2. Contexto del desafío
Almena Foods comercializa diferentes marcas en varias regiones. Una de ellas, Brío, presenta señales de
deterioro durante el primer semestre de 2026. El equipo de mercadeo necesita comprender su desempeño,
contrastar información comercial con investigaciones de consumidor y explorar posibles factores asociados.
Actualmente, la información se encuentra distribuida entre una base de ventas, una investigación de
consumidor, observaciones de puntos de venta y un reporte comercial. La dirección busca acelerar el análisis
sin sacrificar exactitud, evidencia ni criterio humano.
Recibirás cinco archivos de información, incluyendo una base de aproximadamente 4.000 registros y
documentos en PDF, Word y Markdown.

3. Tu desafío
Diseña y construye una aplicación funcional de IA que permita a un analista formular preguntas en
lenguaje natural sobre el desempeño de Brío y obtener respuestas fundamentadas en la información
disponible.
La aplicación deberá integrar datos comerciales y documentos, utilizar un LLM generativo real y diferenciar
hechos comprobados, hipótesis e información insuficiente. Se espera software ejecutable, no únicamente una
propuesta conceptual.

4. Capacidades mínimas esperadas
A. Procesamiento de información Leer y procesar el CSV y los documentos PDF y Word. Gestionar
inconsistencias de datos relevantes y explicitar su tratamiento cuando afecte los resultados.
B. Análisis comercial Calcular indicadores y comparar períodos, regiones o canales mediante operaciones
verificables sobre los datos, sin delegar cálculos numéricos a suposiciones del LLM.
C. IA generativa real Integrar un modelo de lenguaje generativo real. Puedes usar Gemini en una modalidad
gratuita, un modelo abierto local u otra alternativa que no requiera contratar servicios pagos. El LLM debe
participar efectivamente en la solución.
D. Evidencia y límites Combinar análisis numérico y documental; permitir identificar las fuentes de
conclusiones relevantes y reconocer contradicciones, evidencia insuficiente o causalidad no demostrada.
E. Ingeniería y confiabilidad Entregar código organizado, manejo básico de errores, protección de
credenciales y pruebas automatizadas. La aplicación debe aceptar consultas nuevas: no se admiten respuestas
fijas creadas solo para los ejemplos.

5. Consultas de referencia
Estas preguntas ilustran comportamientos esperados; no constituyen una lista cerrada.

•   Análisis cuantitativo: ¿Cuál fue la región con mayor caída porcentual en ventas netas de Brío entre T1 y
    T2 de 2026? Muestra los valores y el cálculo.
•   Análisis integrado: ¿Qué hallazgos de consumidor y observaciones comerciales podrían ayudar a explicar
    el deterioro de Brío?
QUALA | SELECCIÓN | INTELIGENCIA ARTIFICIAL

•   Contraste de información: ¿Son consistentes las principales conclusiones del reporte comercial con los
    datos de ventas?
•   Confiabilidad: ¿Podemos afirmar que las promociones de la competencia causaron la caída de ventas?
    ¿Qué evidencia lo sustenta o limita?

6. Libertad técnica y restricciones
Puedes elegir lenguaje, frameworks, arquitectura, método de recuperación de información y proveedor del
LLM. No necesitas entrenar modelos, hacer fine-tuning, contar con GPU ni desplegar infraestructura
empresarial. La prueba debe poder realizarse sin contratar servicios pagos.
Basta una interfaz sencilla para consultar y revisar respuestas. Se aceptan, con igual valoración, dos
modalidades de demostración: (1) aplicación accesible por URL o (2) aplicación ejecutada desde tu
computador, que deberás traer y proyectar en la entrevista.

No utilices información confidencial de terceros ni publiques contraseñas o claves API. Puedes utilizar
asistentes de programación con IA, pero deberás explicar y defender tu código, decisiones y resultados.

7. Entregables
•   Código fuente completo: repositorio accesible a evaluadores o archivo comprimido.
•   Instrucciones para ejecutar la solución, configurar dependencias y correr las pruebas (sin credenciales
    privadas).
•   Descripción técnica breve: arquitectura, decisiones principales y limitaciones conocidas.
•   Pruebas automatizadas con evidencia de su ejecución.
•   Indicación de la modalidad de demostración: URL o ejecución desde tu computador.
Envía los entregables por correo dentro de las 48 horas posteriores a la recepción. No es necesario preparar
diapositivas extensas.

8. Evaluación
Valoraremos el funcionamiento de la aplicación, la integración del LLM, la calidad de ingeniería, la
confiabilidad de los resultados y tu capacidad para sustentar las decisiones técnicas. No se premiará la
complejidad tecnológica innecesaria.

9. Sustentación presencial
Presentarás la aplicación en funcionamiento, explicarás su diseño y responderás preguntas técnicas.
Podremos realizar consultas adicionales y plantear un cambio acotado del escenario para comprender cómo
razonas y adaptas la solución.

10. Consideración final
Preferimos una aplicación sencilla, reproducible y confiable a una solución compleja sin resultados
verificables.
