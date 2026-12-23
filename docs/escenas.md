# Escenas de las 10 competencias

Criterio de diseño: adulto y empleable, nunca infantil, y accesible
para todas las personas. Las competencias son Resiliencia, Empatía,
Toma de decisiones, Pensamiento analítico, Creatividad, Influencia
social, Curiosidad y aprendizaje, Autoconciencia, Pensamiento crítico
y Liderazgo.

- Una práctica sin puntuar y 5 escenas puntuables por competencia.
- 4 opciones defendibles por escena, evidencia de 0 a 2, máximo 10.
- Subtítulo profesional por competencia (por ejemplo, Influencia
  social · Proponer y acordar en el trabajo).
- Bandas en el informe: evidencia sólida (8-10), funcional (5-7) e
  inicial (0-4), con textos de estrategias observadas y ajustes.
  Describen la evidencia observada, no a la persona.
- Sin «NN/100» en ninguna sección del informe (tabla, perfil,
  fortalezas, áreas de mejora, detalle por actividad), tampoco en
  informes ya guardados al mostrarlos o exportarlos a PDF.
- Sin índice global que promedie competencias distintas: el resumen
  cuenta competencias por banda. La compatibilidad del CV con los
  filtros automáticos se muestra en banda (alta, funcional, a
  reforzar), sin porcentaje. Los campos numéricos internos se
  conservan solo como contrato de datos y nunca se muestran.
- Sin emojis en las opciones, respuesta neutra «Respuesta guardada»,
  contador «Ejemplo de práctica (no puntúa)» y «Escena 1 de 5» a
  «Escena 5 de 5».
- Se maneja con teclado y lector de pantalla (botones de opción
  reales), objetivos de al menos 44 px, sin arrastrar, sin
  temporizadores, con pausa y respuesta reversible.

Las escenas y su puntuación están en
`nuevo-frontend/src/data/games.ts`. El servidor recalcula la
puntuación con `backend/scoring_key.json` (ver el README).

## Formato alternativo (siguiente paso, sin implementar)

Un formato alternativo por competencia: ordenar con botones Subir y
Bajar anunciando la posición, detectar el dato que no encaja con
botones grandes, combinar elementos de una lista y plan «si…
entonces…». Todos sin arrastrar, para no excluir a personas con
discapacidad motórica. Se implementarán tras validar estas escenas en
el piloto.
