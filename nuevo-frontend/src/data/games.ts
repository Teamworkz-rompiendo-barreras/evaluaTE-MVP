import type { Game, GameProgress } from '../types/game.ts';

// Las 10 competencias siguen la propuesta aprobada por Ester el
// 2026-12-22: práctica propia sin puntuar + 5 escenas puntuables,
// 4 opciones defendibles, evidencia 0-2 por escena (máximo 10,
// expresada internamente como score = evidence * 50 para no romper
// el contrato de datos). Tono adulto y empleable, nunca infantil:
// contextos laborales con plazo, canal y consecuencias explícitos,
// sin emojis en las opciones y feedback neutro «Respuesta guardada».
// En el informe solo se muestra la banda de evidencia (ver
// utils/evidenceBands.ts), nunca un número sobre 100.
export const games: Game[] = [
  {
    id: 'decision-making',
    title: 'Toma de decisiones',
    subtitle: 'Día 1 · Elegir con plazo, consecuencias e información disponible',
    description: 'Situaciones laborales con plazos y prioridades que compiten. No hay tiempo límite y puedes pausar.',
    softSkill: 'Toma de decisiones',
    day: 'Lunes',
    scenario: 'Plazos, pedidos y prioridades en un puesto de apoyo administrativo y logístico.',
    icon: '📞',
    color: '#F2D680',
    completed: false,
    logs: [],
    scenes: [
      {
        id: 'practica',
        title: 'Práctica (no puntúa)',
        description: 'Son las 10:00. Tienes 20 carpetas para preparar antes de las 12:00 y un correo que puede esperar a mañana.',
        type: 'choice',
        practice: true,
        options: [
          { id: 'carpetas', text: 'Empiezas por las carpetas, porque tienen plazo hoy.', score: 0, evidence: 0 },
          { id: 'correo-breve', text: 'Respondes primero el correo si te lleva 2 minutos y después haces las carpetas.', score: 0, evidence: 0 },
          { id: 'lista', text: 'Escribes el orden en una lista y empiezas por la primera tarea.', score: 0, evidence: 0 },
          { id: 'repartir', text: 'Pides ayuda para repartir las carpetas y cumplir el plazo.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-1'
      },
      {
        id: 'prueba-1',
        title: 'Escena 1 de 5',
        description: 'Son las 11:30. La lista de pedidos debe estar hoy a las 13:00 y archivar facturas, mañana a las 10:00. Cada tarea lleva unos 45 minutos. Puedes escribir por el chat interno.',
        type: 'choice',
        options: [
          { id: 'pedidos-primero', text: 'Haces primero la lista de pedidos y después archivas las facturas.', score: 100, evidence: 2 },
          { id: 'facturas-abiertas', text: 'Archivas primero las facturas, porque ya las tienes abiertas.', score: 50, evidence: 1 },
          { id: 'confirmar-orden', text: 'Escribes a tu responsable confirmando que harás primero los pedidos por el plazo.', score: 100, evidence: 2 },
          { id: 'alternar', text: 'Alternas 10 minutos de cada tarea hasta terminar las dos.', score: 50, evidence: 1 },
        ],
        nextSceneId: 'prueba-2'
      },
      {
        id: 'prueba-2',
        title: 'Escena 2 de 5',
        description: 'Las etiquetas de un envío deben imprimirse en 30 minutos. La impresora da un error que no conoces. Hay otra impresora libre al lado. No tienes autorización para abrir la averiada y existe un formulario para avisar a mantenimiento.',
        type: 'choice',
        options: [
          { id: 'otra-impresora', text: 'Usas la otra impresora y después avisas a mantenimiento con el formulario.', score: 100, evidence: 2 },
          { id: 'reiniciar', text: 'Reinicias la impresora averiada una vez y esperas a ver si funciona.', score: 50, evidence: 1 },
          { id: 'avisar-esperar', text: 'Avisas a mantenimiento y esperas sus instrucciones antes de imprimir.', score: 50, evidence: 1 },
          { id: 'insistir', text: 'Sigues intentándolo en la misma impresora hasta que imprima.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-3'
      },
      {
        id: 'prueba-3',
        title: 'Escena 3 de 5',
        description: 'Estás revisando una hoja de cálculo que debe entregarse a las 16:00. A las 15:20 una compañera te pide por chat un dato antes de las 15:45. Buscarlo te lleva unos 5 minutos.',
        type: 'choice',
        options: [
          { id: 'hora-concreta', text: 'Le respondes: «Te lo envío a las 15:35» y cumples esa hora.', score: 100, evidence: 2 },
          { id: 'buscar-ya', text: 'Buscas el dato en ese momento y después vuelves a la revisión.', score: 50, evidence: 1 },
          { id: 'hoja-sin-revisar', text: 'Le envías la hoja completa sin terminar de revisarla.', score: 50, evidence: 1 },
          { id: 'responder-despues', text: 'Le respondes a las 16:00, cuando entregues tu revisión.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-4'
      },
      {
        id: 'prueba-4',
        title: 'Escena 4 de 5',
        description: 'Hay que pedir cajas para esta semana: 20 cajas. El modelo A es más barato. El proveedor dice que el modelo B protege mejor, pero no hay datos de roturas. Es posible hacer un pedido de prueba.',
        type: 'choice',
        options: [
          { id: 'prueba-mitad', text: 'Pides 10 de cada modelo y registras si hay daños con cada uno.', score: 100, evidence: 2 },
          { id: 'segun-fragilidad', text: 'Usas el modelo B para lo frágil y el A para el resto.', score: 50, evidence: 1 },
          { id: 'mas-barata', text: 'Pides el modelo A, porque es el que encaja en el presupuesto.', score: 50, evidence: 1 },
          { id: 'esperar-eleccion', text: 'Esperas a que otra persona elija el modelo.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-5'
      },
      {
        id: 'prueba-5',
        title: 'Escena 5 de 5',
        description: 'Estás con un informe para esta tarde. Tu responsable te escribe por correo: hay una corrección de un cliente para hoy, de unos 20 minutos, y el informe puede ir mañana. No dice qué va primero.',
        type: 'choice',
        options: [
          { id: 'proponer-secuencia', text: 'Respondes por correo proponiendo hacer hoy la corrección y entregar el informe mañana a las 9:00.', score: 100, evidence: 2 },
          { id: 'reordenar-sin-avisar', text: 'Haces hoy la corrección y mañana el informe, sin avisar del cambio.', score: 50, evidence: 1 },
          { id: 'informe-primero', text: 'Terminas hoy el informe y dejas la corrección para mañana.', score: 0, evidence: 0 },
          { id: 'preguntar-cliente', text: 'Preguntas al cliente qué le urge más antes de decidir.', score: 50, evidence: 1 },
        ],
        nextSceneId: 'game-complete'
      },
      {
        id: 'game-complete',
        title: 'Actividad terminada',
        description: 'Respuesta guardada. Puedes volver al menú de actividades.',
        type: 'choice',
        options: [
          { id: 'volver-menu', text: 'Volver al menú', score: 0 }
        ]
      }
    ]
  },
  {
    id: 'analytical-thinking',
    title: 'Pensamiento analítico',
    subtitle: 'Día 2 · Comparar datos, detectar discrepancias y pedir la información que falta',
    description: 'Situaciones laborales con datos, inventarios y procesos. No hay tiempo límite y puedes pausar.',
    softSkill: 'Pensamiento analítico',
    day: 'Martes',
    scenario: 'Datos de inventario, devoluciones y procesos de trabajo.',
    icon: '📊',
    color: '#A6D1F2',
    completed: false,
    logs: [],
    scenes: [
      {
        id: 'practica',
        title: 'Práctica (no puntúa)',
        description: 'En una lista aparecen estos códigos, y cada código debería aparecer una sola vez: A12, A13, A12, A14.',
        type: 'choice',
        practice: true,
        options: [
          { id: 'repetido', text: 'El código A12 se repite.', score: 0, evidence: 0 },
          { id: 'cuatro', text: 'En la lista hay cuatro códigos.', score: 0, evidence: 0 },
          { id: 'empiezan-a', text: 'Todos los códigos empiezan por la letra A.', score: 0, evidence: 0 },
          { id: 'revisar-lista', text: 'Revisas la lista completa antes de responder.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-1'
      },
      {
        id: 'prueba-1',
        title: 'Escena 1 de 5',
        description: 'El sistema indica 18 unidades y en la estantería hay 15. Ayer salieron 3 unidades sin registrar. Debes informar hoy por escrito.',
        type: 'choice',
        options: [
          { id: 'comparar-datos', text: 'Escribes: «Sistema 18, estantería 15, diferencia 3. Coincide con el envío no registrado de ayer».', score: 100, evidence: 2 },
          { id: 'recontar', text: 'Vuelves a contar las unidades antes de informar.', score: 50, evidence: 1 },
          { id: 'igualar-sistema', text: 'Cambias el sistema a 15 unidades para que coincida con la estantería.', score: 0, evidence: 0 },
          { id: 'avisar-sin-datos', text: 'Escribes que faltan unidades y pides que lo revise almacén.', score: 50, evidence: 1 },
        ],
        nextSceneId: 'prueba-2'
      },
      {
        id: 'prueba-2',
        title: 'Escena 2 de 5',
        description: 'Esta semana hubo 12 devoluciones: 5 por talla, 4 por llegar tarde y 3 por producto dañado. Tu responsable quiere saber la causa más frecuente.',
        type: 'choice',
        options: [
          { id: 'agrupar-causa', text: 'Agrupas las devoluciones por causa y las ordenas de más a menos frecuente.', score: 100, evidence: 2 },
          { id: 'agrupar-color', text: 'Agrupas las devoluciones por el color del paquete.', score: 50, evidence: 1 },
          { id: 'pedir-ejemplo', text: 'Pides por escrito un ejemplo del informe del mes pasado antes de prepararlo.', score: 50, evidence: 1 },
          { id: 'todo-junto', text: 'Presentas las 12 devoluciones juntas, porque son del mismo producto.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-3'
      },
      {
        id: 'prueba-3',
        title: 'Escena 3 de 5',
        description: 'Tu responsable te escribe: «Prepara los clientes importantes para mañana». Tienes una lista de 80 clientes con el importe de compra y la fecha del último pedido. No define qué es «importante».',
        type: 'choice',
        options: [
          { id: 'preguntar-criterio', text: 'Respondes preguntando si «importante» es por importe, por pedido reciente o por las dos cosas.', score: 100, evidence: 2 },
          { id: 'propuesta-importe', text: 'Ordenas por importe y marcas 10 clientes como propuesta.', score: 50, evidence: 1 },
          { id: 'preparar-todos', text: 'Preparas los 80 clientes de la lista.', score: 0, evidence: 0 },
          { id: 'preguntar-costumbre', text: 'Preguntas a una compañera cómo se ha hecho otras veces.', score: 50, evidence: 1 },
        ],
        nextSceneId: 'prueba-4'
      },
      {
        id: 'prueba-4',
        title: 'Escena 4 de 5',
        description: 'Hay dos formas de preparar pedidos. La forma A lleva 40 minutos y produce 2 errores. La forma B lleva 55 minutos y no produce errores. Corregir cada error lleva 10 minutos. La entrega debe salir sin errores.',
        type: 'choice',
        options: [
          { id: 'recomendar-b', text: 'Recomiendas la forma B: 55 minutos frente a 40 más 20 de correcciones.', score: 100, evidence: 2 },
          { id: 'forma-rapida', text: 'Eliges la forma A, porque termina antes.', score: 50, evidence: 1 },
          { id: 'probar-lista', text: 'Propones probar la forma A con una lista de comprobación.', score: 50, evidence: 1 },
          { id: 'mayoria', text: 'Eliges la forma que usa la mayoría del equipo.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-5'
      },
      {
        id: 'prueba-5',
        title: 'Escena 5 de 5',
        description: 'Esta semana hubo retrasos en las entregas el lunes, el miércoles y el viernes, y esos tres días llovió. El martes y el jueves no llovió y no hubo retrasos. Un conductor nuevo trabajó solo el lunes.',
        type: 'choice',
        options: [
          { id: 'patron-lluvia', text: 'Anotas que los retrasos coinciden con la lluvia, que el conductor nuevo solo estuvo un día y que conviene revisar la ruta cuando llueve.', score: 100, evidence: 2 },
          { id: 'culpar-conductor', text: 'Concluyes que el conductor nuevo causó los retrasos de la semana.', score: 0, evidence: 0 },
          { id: 'solo-describir', text: 'Anotas que hubo tres días con retraso esta semana.', score: 50, evidence: 1 },
          { id: 'comprobar-hipotesis', text: 'Anotas que puede influir la lluvia y que revisarás el tráfico y la hora de salida.', score: 100, evidence: 2 },
        ],
        nextSceneId: 'game-complete'
      },
      {
        id: 'game-complete',
        title: 'Actividad terminada',
        description: 'Respuesta guardada. Puedes volver al menú de actividades.',
        type: 'choice',
        options: [
          { id: 'volver-menu', text: 'Volver al menú', score: 0 }
        ]
      }
    ]
  },
  {
    id: 'creativity',
    title: 'Creatividad',
    subtitle: 'Día 3 · Alternativas útiles con tiempo, coste, seguridad y accesibilidad',
    description: 'Situaciones laborales en las que la forma habitual no funciona o puede mejorarse. No hay tiempo límite y puedes pausar.',
    softSkill: 'Creatividad',
    day: 'Miércoles',
    scenario: 'Almacén, señalización, atención al público y rutinas de trabajo.',
    icon: '💡',
    color: '#F2B6A6',
    completed: false,
    logs: [],
    scenes: [
      {
        id: 'practica',
        title: 'Práctica (no puntúa)',
        description: 'En el almacén hay cajas de cartón limpias. Necesitas separar cables de pedidos sin comprar organizadores.',
        type: 'choice',
        practice: true,
        options: [
          { id: 'compartimentos', text: 'Haces compartimentos con una caja de cartón.', score: 0, evidence: 0 },
          { id: 'sobres', text: 'Usas sobres etiquetados para cada tipo de cable.', score: 0, evidence: 0 },
          { id: 'comprar', text: 'Esperas a comprar organizadores cuando haya presupuesto.', score: 0, evidence: 0 },
          { id: 'carpeta', text: 'Usas una carpeta grande con separadores de papel.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-1'
      },
      {
        id: 'prueba-1',
        title: 'Escena 1 de 5',
        description: 'Hay que enviar 30 paquetes hoy. No quedan etiquetas grandes; hay etiquetas pequeñas y folios. La dirección debe leerse bien y no se puede escribir en las cajas, porque se reutilizan.',
        type: 'choice',
        options: [
          { id: 'folio-doblado', text: 'Escribes la dirección en un folio doblado y lo pegas con cinta transparente.', score: 100, evidence: 2 },
          { id: 'dos-etiquetas', text: 'Juntas dos etiquetas pequeñas para escribir la dirección.', score: 50, evidence: 1 },
          { id: 'pedir-etiquetas', text: 'Pides etiquetas grandes a otro departamento y esperas a que lleguen.', score: 50, evidence: 1 },
          { id: 'manana', text: 'Dejas los paquetes para mañana, cuando haya etiquetas grandes.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-2'
      },
      {
        id: 'prueba-2',
        title: 'Escena 2 de 5',
        description: 'Las visitas se pierden porque dos pasillos se parecen. No se puede pintar. Sí se pueden imprimir carteles y enviar la propuesta por correo. Algunas visitas tienen baja visión.',
        type: 'choice',
        options: [
          { id: 'propuesta-correo', text: 'Envías por correo una propuesta: carteles grandes, texto breve, una flecha y un ejemplo para probarlo.', score: 100, evidence: 2 },
          { id: 'muchos-colores', text: 'Propones un cartel con muchos colores para que se vea desde lejos.', score: 50, evidence: 1 },
          { id: 'repetir-cartel', text: 'Propones poner el cartel actual en los dos pasillos.', score: 50, evidence: 1 },
          { id: 'preguntar', text: 'Dejas que cada visita pregunte al llegar.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-3'
      },
      {
        id: 'prueba-3',
        title: 'Escena 3 de 5',
        description: 'El equipo quiere reducir errores en los pedidos y la reunión ha terminado sin solución. Hay un tablero digital que se puede usar sin coincidir en horario. La semana que viene se probará una opción.',
        type: 'choice',
        options: [
          { id: 'tres-opciones', text: 'Escribes en el tablero tres opciones, con la ventaja y el coste de cada una.', score: 100, evidence: 2 },
          { id: 'adaptar-conocida', text: 'Escribes una opción que funcionó en otro trabajo y explicas cómo adaptarla a este equipo.', score: 100, evidence: 2 },
          { id: 'resumir', text: 'Resumes en el tablero las ideas que salieron en la reunión.', score: 50, evidence: 1 },
          { id: 'esperar-reunion', text: 'Esperas a la próxima reunión para proponer algo.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-4'
      },
      {
        id: 'prueba-4',
        title: 'Escena 4 de 5',
        description: 'La sala de espera de atención al público es ruidosa. Hay un presupuesto de 50 euros y no se pueden hacer obras. Unas personas necesitan silencio y otras necesitan saber cuándo les toca su turno.',
        type: 'choice',
        options: [
          { id: 'dos-zonas', text: 'Propones dos zonas con carteles, una tranquila y otra de conversación, y una lista visible de turnos.', score: 100, evidence: 2 },
          { id: 'musica', text: 'Propones música suave para tapar el ruido de la sala.', score: 50, evidence: 1 },
          { id: 'tapones', text: 'Ofreces tapones a quien los pida.', score: 50, evidence: 1 },
          { id: 'igual', text: 'Dejas la sala como está, porque el presupuesto es pequeño.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-5'
      },
      {
        id: 'prueba-5',
        title: 'Escena 5 de 5',
        description: 'Cada lunes preparas un informe con una plantilla que funciona. Copiar los datos lleva 1 hora. No se puede cambiar el programa, pero sí el orden de los pasos. El formato final debe ser el mismo.',
        type: 'choice',
        options: [
          { id: 'probar-orden', text: 'Haces una lista de pasos con los datos que se repiten, la pruebas un lunes y comparas el tiempo.', score: 100, evidence: 2 },
          { id: 'formato-nuevo', text: 'Propones un formato nuevo y llamativo para el informe.', score: 50, evidence: 1 },
          { id: 'repartir-copia', text: 'Otra persona copia los datos y tú revisas el informe.', score: 50, evidence: 1 },
          { id: 'seguir-igual', text: 'Sigues con el mismo orden, porque es el que conoces.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'game-complete'
      },
      {
        id: 'game-complete',
        title: 'Actividad terminada',
        description: 'Respuesta guardada. Puedes volver al menú de actividades.',
        type: 'choice',
        options: [
          { id: 'volver-menu', text: 'Volver al menú', score: 0 }
        ]
      }
    ]
  },
  {
    id: 'social-influence',
    title: 'Influencia social',
    subtitle: 'Día 4 · Proponer y acordar en el trabajo',
    description: 'Situaciones laborales para presentar una propuesta, responder a una objeción y acordar un siguiente paso. No hay tiempo límite y puedes pausar.',
    softSkill: 'Influencia social',
    day: 'Jueves',
    scenario: 'Propuestas, desacuerdos de reparto y peticiones dentro del equipo.',
    icon: '🤝',
    color: '#F2E2A6',
    completed: false,
    logs: [],
    scenes: [
      {
        id: 'practica',
        title: 'Práctica (no puntúa)',
        description: 'Quieres cambiar tu pausa de las 11:00 a las 11:30. Una compañera cubre el teléfono en ese horario.',
        type: 'choice',
        practice: true,
        options: [
          { id: 'mensaje-reciprocidad', text: 'Le escribes un mensaje con tu propuesta y te ofreces a cubrir su pausa otro día.', score: 0, evidence: 0 },
          { id: 'preguntar-hora', text: 'Le preguntas qué hora le encaja mejor.', score: 0, evidence: 0 },
          { id: 'cambiar-sin-avisar', text: 'Cambias tu pausa sin avisarle.', score: 0, evidence: 0 },
          { id: 'probar-dia', text: 'Propones probar el cambio un día y revisarlo después.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-1'
      },
      {
        id: 'prueba-1',
        title: 'Escena 1 de 5',
        description: 'Una compañera dice que la lista de comprobación hace perder tiempo. La lista evita errores en pedidos grandes. Trabajáis en turnos distintos y podéis dejar notas en un documento compartido.',
        type: 'choice',
        options: [
          { id: 'datos-prueba', text: 'Escribes en el documento: la lista añade 2 minutos, evitó 3 errores y propones probarla solo en pedidos grandes durante una semana.', score: 100, evidence: 2 },
          { id: 'obligatoria', text: 'Le dices que la lista es obligatoria y hay que usarla siempre.', score: 50, evidence: 1 },
          { id: 'preguntar-parte', text: 'Le preguntas qué parte de la lista le resulta lenta.', score: 50, evidence: 1 },
          { id: 'dejar-usarla', text: 'Dejas de usar la lista para no discutir.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-2'
      },
      {
        id: 'prueba-2',
        title: 'Escena 2 de 5',
        description: 'Hay un nuevo registro de devoluciones para 4 personas. Dos trabajan en otro turno. Puedes usar un documento y el correo. El registro empieza el lunes.',
        type: 'choice',
        options: [
          { id: 'documento-ejemplo', text: 'Envías un documento breve con 3 pasos y un ejemplo completado, y pides las dudas por correo antes del viernes.', score: 100, evidence: 2 },
          { id: 'reunion-breve', text: 'Convocas una reunión breve con preguntas para quien esté presente.', score: 50, evidence: 1 },
          { id: 'procedimiento-completo', text: 'Envías el procedimiento oficial completo, sin ejemplo.', score: 50, evidence: 1 },
          { id: 'explique-responsable', text: 'Pides a tu responsable que lo explique ella.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-3'
      },
      {
        id: 'prueba-3',
        title: 'Escena 3 de 5',
        description: 'Hoy hay 40 paquetes. Un compañero quiere hacer 20 completos cada uno. Tú prefieres repartir por fases, cajas y etiquetas, porque revisar así reduce errores.',
        type: 'choice',
        options: [
          { id: 'probar-formas', text: 'Propones probar 10 paquetes de cada forma, comparar tiempo y errores, y elegir con esos datos.', score: 100, evidence: 2 },
          { id: 'aceptar-reparto', text: 'Aceptas hacer 20 paquetes completos cada uno para no discutir.', score: 50, evidence: 1 },
          { id: 'insistir-metodo', text: 'Insistes en tu método, porque reduce errores.', score: 50, evidence: 1 },
          { id: 'decida-responsable', text: 'Pides a tu responsable que imponga el reparto.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-4'
      },
      {
        id: 'prueba-4',
        title: 'Escena 4 de 5',
        description: 'Necesitas que una compañera revise un documento. La revisión lleva 10 minutos y el documento sale a las 15:00. Ella atiende clientes hasta las 13:00. Puedes enviarle un mensaje directo.',
        type: 'choice',
        options: [
          { id: 'mensaje-con-salida', text: 'Le envías un mensaje con el tiempo que lleva, el plazo y una salida: «Si no puedes, dímelo».', score: 100, evidence: 2 },
          { id: 'esperar-mesa', text: 'Esperas junto a su mesa hasta que quede libre.', score: 50, evidence: 1 },
          { id: 'mensaje-equipo', text: 'Envías un mensaje a todo el equipo preguntando si alguien puede revisarlo.', score: 50, evidence: 1 },
          { id: 'enviar-sin-revisar', text: 'No pides ayuda y envías el documento sin revisar.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-5'
      },
      {
        id: 'prueba-5',
        title: 'Escena 5 de 5',
        description: 'Quieres reordenar un almacén pequeño en una tarde. Tu responsable teme que interrumpa el trabajo. Tienes datos de 3 días: buscar productos lleva 15 minutos por pedido. Puedes enviar la propuesta por correo.',
        type: 'choice',
        options: [
          { id: 'correo-datos', text: 'Envías un correo con los datos y propones mover una estantería el viernes y medir si mejora el tiempo.', score: 100, evidence: 2 },
          { id: 'reunion-mejor', text: 'Pides una reunión y explicas que el almacén quedará mucho mejor.', score: 50, evidence: 1 },
          { id: 'buscar-apoyos', text: 'Preguntas al equipo si apoya la idea antes de presentarla.', score: 50, evidence: 1 },
          { id: 'cambiar-solo', text: 'Reordenas el almacén en solitario, sin avisar.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'game-complete'
      },
      {
        id: 'game-complete',
        title: 'Actividad terminada',
        description: 'Respuesta guardada. Puedes volver al menú de actividades.',
        type: 'choice',
        options: [
          { id: 'volver-menu', text: 'Volver al menú', score: 0 }
        ]
      }
    ]
  },
  {
    id: 'curiosity-learning',
    title: 'Curiosidad y aprendizaje',
    subtitle: 'Día 5 · Aprendizaje continuo en el puesto',
    description: 'Situaciones laborales para aprender una herramienta, resolver una duda o mejorar un proceso. No hay tiempo límite y puedes pausar.',
    softSkill: 'Curiosidad y aprendizaje',
    day: 'Viernes',
    scenario: 'Formación, herramientas nuevas y mejora de procesos en el puesto.',
    icon: '📚',
    color: '#A6F2C2',
    completed: false,
    logs: [],
    scenes: [
      {
        id: 'practica',
        title: 'Práctica (no puntúa)',
        description: 'Escuchas el nombre de un atajo de hoja de cálculo que no conoces. No hay prisa por terminar la tarea.',
        type: 'choice',
        practice: true,
        options: [
          { id: 'anotar', text: 'Anotas el nombre del atajo para buscarlo después.', score: 0, evidence: 0 },
          { id: 'mostrar', text: 'Pides a una compañera que te lo muestre una vez.', score: 0, evidence: 0 },
          { id: 'metodo-conocido', text: 'Sigues con tu método conocido, porque hoy manda el plazo.', score: 0, evidence: 0 },
          { id: 'copia', text: 'Pruebas el atajo en una copia de la hoja.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-1'
      },
      {
        id: 'prueba-1',
        title: 'Escena 1 de 5',
        description: 'Puedes elegir una formación: hojas de cálculo en vídeo subtitulado o atención telefónica presencial. Tu trabajo usa hojas de cálculo a diario. Tienes 2 horas libres y el programa se puede pedir por correo.',
        type: 'choice',
        options: [
          { id: 'pedir-programa', text: 'Pides por correo el programa de hojas de cálculo y te apuntas si cubre tus tareas.', score: 100, evidence: 2 },
          { id: 'telefonica', text: 'Eliges la formación telefónica presencial para conocer gente.', score: 50, evidence: 1 },
          { id: 'las-dos', text: 'Te apuntas a las dos formaciones y decides después.', score: 50, evidence: 1 },
          { id: 'ninguna', text: 'No te apuntas a ninguna sin revisar los programas.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-2'
      },
      {
        id: 'prueba-2',
        title: 'Escena 2 de 5',
        description: 'Mañana empieza un programa nuevo de pedidos. Hay un manual en texto, vídeos cortos y una compañera que lo conoce. Puedes hacer pedidos de prueba sin riesgo.',
        type: 'choice',
        options: [
          { id: 'manual-prueba', text: 'Sigues el manual con un pedido de prueba, anotas tus dudas y preguntas solo esas dudas.', score: 100, evidence: 2 },
          { id: 'explicacion-completa', text: 'Pides a tu compañera que te explique todo el programa antes de tocarlo.', score: 50, evidence: 1 },
          { id: 'videos-seguidos', text: 'Ves seguidos los vídeos de todas las funciones.', score: 50, evidence: 1 },
          { id: 'pedidos-reales', text: 'Aprendes mañana directamente con los pedidos reales.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-3'
      },
      {
        id: 'prueba-3',
        title: 'Escena 3 de 5',
        description: 'En una reunión rápida y ruidosa se menciona la palabra «trazabilidad». Afecta a tu trabajo la semana que viene. Puedes tomar notas y escribir por correo.',
        type: 'choice',
        options: [
          { id: 'anotar-preguntar', text: 'Anotas «trazabilidad: qué datos hay que guardar» y lo preguntas por correo.', score: 100, evidence: 2 },
          { id: 'preguntar-reunion', text: 'Preguntas en la reunión qué significa para tu trabajo.', score: 100, evidence: 2 },
          { id: 'buscar-internet', text: 'Buscas la definición en internet durante la reunión.', score: 50, evidence: 1 },
          { id: 'no-anotar', text: 'No anotas nada y sigues con la reunión.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-4'
      },
      {
        id: 'prueba-4',
        title: 'Escena 4 de 5',
        description: 'Tu responsable te dice: «Este informe debe ser más claro», sin señalar qué parte. La entrega es el viernes, puedes escribir por correo y tienes un informe anterior aprobado.',
        type: 'choice',
        options: [
          { id: 'preguntar-prioridad', text: 'Respondes preguntando qué cambiar primero, títulos, tablas o conclusiones, y ofreces una página de ejemplo mañana.', score: 100, evidence: 2 },
          { id: 'comparar-aprobado', text: 'Comparas el informe con el aprobado y ajustas el formato.', score: 50, evidence: 1 },
          { id: 'reescribir-todo', text: 'Reescribes todo el informe con frases más cortas.', score: 50, evidence: 1 },
          { id: 'dejar-igual', text: 'Dejas el informe como está, porque los datos son correctos.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-5'
      },
      {
        id: 'prueba-5',
        title: 'Escena 5 de 5',
        description: 'Tu método conocido cumple los plazos. Sospechas que otro orden de estanterías sería más rápido. No se puede cambiar todo el almacén. El viernes tienes 30 minutos.',
        type: 'choice',
        options: [
          { id: 'probar-zona', text: 'Pruebas el nuevo orden en una zona durante 30 minutos y anotas los tiempos.', score: 100, evidence: 2 },
          { id: 'videos', text: 'Ves vídeos de organización de almacenes para buscar ideas.', score: 50, evidence: 1 },
          { id: 'preguntar-turno', text: 'Preguntas a otro turno qué orden usa y por qué.', score: 50, evidence: 1 },
          { id: 'mantener-metodo', text: 'Mantienes tu método y terminas las tareas pendientes.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'game-complete'
      },
      {
        id: 'game-complete',
        title: 'Actividad terminada',
        description: 'Respuesta guardada. Puedes volver al menú de actividades.',
        type: 'choice',
        options: [
          { id: 'volver-menu', text: 'Volver al menú', score: 0 }
        ]
      }
    ]
  },
  {
    id: 'resilience-flexibility',
    title: 'Resiliencia y flexibilidad',
    subtitle: 'Día 6 · Recuperar una vía de trabajo viable tras un cambio, un error o más carga',
    description: 'Situaciones laborales con cambios, errores y aumento de carga. No hay tiempo límite y puedes pausar.',
    softSkill: 'Resiliencia y flexibilidad',
    day: 'Lunes',
    scenario: 'Cambios y retos imprevistos en el trabajo.',
    icon: '🔄',
    color: '#F2A6D1',
    completed: false,
    logs: [],
    scenes: [
      {
        id: 'practica',
        title: 'Práctica (no puntúa)',
        description: 'La reunión de las 12:00 cambia de planta. Te avisan por chat 20 minutos antes.',
        type: 'choice',
        practice: true,
        options: [
          { id: 'nota', text: 'Apuntas la dirección y sales con tiempo.', score: 0, evidence: 0 },
          { id: 'en-linea', text: 'Preguntas por chat si puedes seguirla en línea.', score: 0, evidence: 0 },
          { id: 'acompanamiento', text: 'Pides que alguien te acompañe la primera vez.', score: 0, evidence: 0 },
          { id: 'seguir', text: 'Sigues a otra persona del equipo.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-1'
      },
      {
        id: 'prueba-1',
        title: 'Escena 1 de 5',
        description: 'Informe para mañana a las 10:00. Tu responsable escribe por correo: cambian dos apartados. El resto sirve.',
        type: 'choice',
        options: [
          { id: 'aclarar', text: 'Respondes preguntando qué resultado deben lograr esos apartados y rehaces solo eso.', score: 100, evidence: 2 },
          { id: 'desde-cero', text: 'Rehaces todo el informe desde cero.', score: 50, evidence: 1 },
          { id: 'copia-plan', text: 'Haces una copia, marcas las partes afectadas y escribes un plan breve.', score: 100, evidence: 2 },
          { id: 'apartar', text: 'Apartas el informe hasta sentirte capaz, sin avisar.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-2'
      },
      {
        id: 'prueba-2',
        title: 'Escena 2 de 5',
        description: 'Ayer copiaste mal tres códigos. Los pedidos salen hoy a las 16:00 y hay tiempo. Una compañera está en otra sala y podéis hablar por chat.',
        type: 'choice',
        options: [
          { id: 'corregir-avisar', text: 'Corriges los códigos y avisas por chat de qué ha cambiado.', score: 100, evidence: 2 },
          { id: 'lista-revisar', text: 'Avisas por chat, corriges y envías la lista para que la revisen.', score: 100, evidence: 2 },
          { id: 'pedir-sin-datos', text: 'Pides a tu compañera que lo corrija, sin decirle qué códigos son.', score: 50, evidence: 1 },
          { id: 'esperar', text: 'Esperas a que alguien lo detecte.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-3'
      },
      {
        id: 'prueba-3',
        title: 'Escena 3 de 5',
        description: 'Te piden una hoja de cálculo nueva en 2 horas. Nunca has usado esa plantilla. Hay una guía escrita de 2 páginas y una compañera experta por videollamada.',
        type: 'choice',
        options: [
          { id: 'guia', text: 'Sigues la guía paso a paso y marcas los pasos hechos.', score: 100, evidence: 2 },
          { id: 'reparto', text: 'Tu compañera hace la hoja y tú preparas los datos.', score: 100, evidence: 2 },
          { id: 'sin-guia', text: 'Empiezas sin leer la guía.', score: 50, evidence: 1 },
          { id: 'limite-alternativas', text: 'Escribes por chat: «No sé usarla. Puedo seguir la guía o preparar los datos, ¿qué prefieres?».', score: 100, evidence: 2 },
        ],
        nextSceneId: 'prueba-4'
      },
      {
        id: 'prueba-4',
        title: 'Escena 4 de 5',
        description: 'La carga sube de 20 a 35 pedidos. Salen mañana. Tu responsable está en una reunión y podéis hablar por chat interno.',
        type: 'choice',
        options: [
          { id: 'orden-salida', text: 'Ordenas los pedidos por hora de salida y empiezas por los primeros.', score: 100, evidence: 2 },
          { id: 'renegociar', text: 'Escribes: «Puedo hacer unos 25. ¿Qué 10 pasan a otra persona o a mañana?».', score: 100, evidence: 2 },
          { id: 'sin-pausa', text: 'Intentas hacer los 35 sin pausa.', score: 50, evidence: 1 },
          { id: 'faciles', text: 'Empiezas por los pedidos más fáciles.', score: 50, evidence: 1 },
        ],
        nextSceneId: 'prueba-5'
      },
      {
        id: 'prueba-5',
        title: 'Escena 5 de 5',
        description: 'Tienes tres tareas. El orden ha cambiado tres veces esta mañana y no sabes la prioridad final. Tu responsable responde por correo. La entrega es a las 15:00.',
        type: 'choice',
        options: [
          { id: 'pausa-lista', text: 'Paras 10 minutos, avisas por correo y vuelves con una lista ordenada por plazo.', score: 100, evidence: 2 },
          { id: 'preguntar-prioridad', text: 'Escribes preguntando qué debe estar terminado a las 15:00.', score: 100, evidence: 2 },
          { id: 'seguir-abierta', text: 'Sigues con la tarea abierta hasta terminarla.', score: 50, evidence: 1 },
          { id: 'ultima-mencionada', text: 'Cambias a la última tarea mencionada sin guardar el punto en el que estabas.', score: 50, evidence: 1 },
        ],
        nextSceneId: 'game-complete'
      },
      {
        id: 'game-complete',
        title: 'Actividad terminada',
        description: 'Respuesta guardada. Puedes volver al menú de actividades.',
        type: 'choice',
        options: [
          { id: 'volver-menu', text: 'Volver al menú', score: 0 }
        ]
      }
    ]
  },
  {
    id: 'self-awareness',
    title: 'Autoconciencia',
    subtitle: 'Día 7 · Gestión del propio trabajo y la carga',
    description: 'Situaciones laborales sobre tu carga, tus límites y tus preferencias de trabajo. No hay tiempo límite y puedes pausar.',
    softSkill: 'Autoconciencia',
    day: 'Martes',
    scenario: 'Carga de trabajo, concentración y comunicación de límites y preferencias.',
    icon: '🧠',
    color: '#A6C2F2',
    completed: false,
    logs: [],
    scenes: [
      {
        id: 'practica',
        title: 'Práctica (no puntúa)',
        description: 'Compartes sala con más personas y hay ruido. Necesitas revisar un documento durante 1 hora. Hay auriculares y una sala pequeña libre.',
        type: 'choice',
        practice: true,
        options: [
          { id: 'auriculares', text: 'Usas los auriculares para revisar el documento.', score: 0, evidence: 0 },
          { id: 'sala-pequena', text: 'Te vas a la sala pequeña durante esa hora.', score: 0, evidence: 0 },
          { id: 'bloques', text: 'Revisas el documento en bloques de 15 minutos.', score: 0, evidence: 0 },
          { id: 'despacio', text: 'Sigues en tu mesa, más despacio, y compruebas si te basta.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-1'
      },
      {
        id: 'prueba-1',
        title: 'Escena 1 de 5',
        description: 'Tienes que terminar una tabla antes de las 13:00. Llevas 25 minutos sin avanzar en una fórmula. Una compañera experta está al lado y puedes enviarle una captura por chat.',
        type: 'choice',
        options: [
          { id: 'captura-chat', text: 'Le envías una captura por chat y le pides el siguiente paso.', score: 100, evidence: 2 },
          { id: 'limite-tiempo', text: 'Te das 10 minutos más con un temporizador visible y, si no avanzas, pides ayuda.', score: 100, evidence: 2 },
          { id: 'seguir-probando', text: 'Sigues probando hasta terminar, aunque el plazo está cerca.', score: 50, evidence: 1 },
          { id: 'otra-tarea', text: 'Dejas la tabla y empiezas otra tarea sin avisar.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-2'
      },
      {
        id: 'prueba-2',
        title: 'Escena 2 de 5',
        description: 'Tu responsable dice delante del equipo: «Tu informe ha quedado muy claro». La reunión sigue en 1 minuto. Prefieres no responder en grupo y puedes escribir después.',
        type: 'choice',
        options: [
          { id: 'agradecer-plantilla', text: 'Dices: «Gracias, me ayudó tener la plantilla».', score: 100, evidence: 2 },
          { id: 'escribir-despues', text: 'Asientes en la reunión y después escribes a tu responsable agradeciéndolo.', score: 100, evidence: 2 },
          { id: 'quitar-importancia', text: 'Dices: «No es para tanto» y cambias de tema.', score: 50, evidence: 1 },
          { id: 'evitar', text: 'No respondes y evitas a tu responsable el resto del día.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-3'
      },
      {
        id: 'prueba-3',
        title: 'Escena 3 de 5',
        description: 'Llevas dos horas respondiendo mensajes. Estás releyendo cada mensaje y te duele la cabeza. Tienes una entrega en 1 hora. Se aceptan pausas breves avisando por chat.',
        type: 'choice',
        options: [
          { id: 'pausa-avisada', text: 'Escribes por chat que paras 10 minutos y retomas a las 12:10.', score: 100, evidence: 2 },
          { id: 'tarea-mecanica', text: 'Haces 15 minutos de una tarea mecánica y después vuelves a los mensajes.', score: 100, evidence: 2 },
          { id: 'revisar-dos-veces', text: 'Sigues revisando cada mensaje dos veces antes de enviarlo.', score: 50, evidence: 1 },
          { id: 'mismo-ritmo', text: 'Mantienes el mismo ritmo hasta vaciar la bandeja de entrada.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-4'
      },
      {
        id: 'prueba-4',
        title: 'Escena 4 de 5',
        description: 'Llevas dos semanas clasificando documentos y notas que ahí te concentras mejor. Tu responsable está preparando los turnos y puedes escribirle por correo. También hay turnos de teléfono.',
        type: 'choice',
        options: [
          { id: 'escribir-preferencia', text: 'Le escribes que prefieres más turnos de clasificación de documentos.', score: 100, evidence: 2 },
          { id: 'anotar-ayuda', text: 'Anotas qué te ayuda a concentrarte y lo usas para organizar tu trabajo.', score: 100, evidence: 2 },
          { id: 'nunca-telefono', text: 'Pides no hacer nunca turnos de teléfono, sin explicar tu preferencia.', score: 50, evidence: 1 },
          { id: 'no-prestar-atencion', text: 'No prestas atención a esa diferencia entre tareas.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-5'
      },
      {
        id: 'prueba-5',
        title: 'Escena 5 de 5',
        description: 'En una reunión de 4 personas dices una fecha incorrecta. La fecha afecta a una entrega. Puedes corregirla hablando o por el chat de la reunión.',
        type: 'choice',
        options: [
          { id: 'corregir-voz', text: 'Dices: «Corrijo la fecha: es el jueves, no el martes».', score: 100, evidence: 2 },
          { id: 'corregir-chat', text: 'Escribes la fecha correcta en el chat y pides que conste en el acta.', score: 100, evidence: 2 },
          { id: 'avisar-despues', text: 'Esperas al final y avisas solo a tu responsable.', score: 50, evidence: 1 },
          { id: 'no-corregir', text: 'No corriges la fecha porque te da vergüenza.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'game-complete'
      },
      {
        id: 'game-complete',
        title: 'Actividad terminada',
        description: 'Respuesta guardada. Puedes volver al menú de actividades.',
        type: 'choice',
        options: [
          { id: 'volver-menu', text: 'Volver al menú', score: 0 }
        ]
      }
    ]
  },
  {
    id: 'empathy',
    title: 'Empatía',
    subtitle: 'Día 8 · Comprensión y apoyo a otras personas en el trabajo',
    description: 'Situaciones laborales en las que otra persona puede necesitar apoyo, información o espacio. No hay tiempo límite y puedes pausar.',
    softSkill: 'Empatía',
    day: 'Miércoles',
    scenario: 'Apoyo a compañeras, compañeros y clientes en el trabajo.',
    icon: '💞',
    color: '#F2A6A6',
    completed: false,
    logs: [],
    scenes: [
      {
        id: 'practica',
        title: 'Práctica (no puntúa)',
        description: 'Una compañera escribe por chat: «Necesito terminar sin interrupciones». Tu pregunta puede esperar a mañana.',
        type: 'choice',
        practice: true,
        options: [
          { id: 'manana', text: 'Respondes: «Vale, te pregunto mañana».', score: 0, evidence: 0 },
          { id: 'anotar', text: 'Anotas tu pregunta y sigues con otra tarea.', score: 0, evidence: 0 },
          { id: 'por-escrito', text: 'Preguntas si prefiere recibir la pregunta por escrito.', score: 0, evidence: 0 },
          { id: 'acercarse', text: 'Te acercas y le preguntas en voz baja.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-1'
      },
      {
        id: 'prueba-1',
        title: 'Escena 1 de 5',
        description: 'En el descanso de 10 minutos, una compañera te dice que su madre está ingresada. No pide consejo. Podéis hablar ahora o por mensajes, y quizá necesite cambiar un turno.',
        type: 'choice',
        options: [
          { id: 'comprobar', text: 'Dices: «Siento que estés pasando por esto. ¿Quieres contarme o hablar de otra cosa?».', score: 100, evidence: 2 },
          { id: 'cambio-turno', text: 'Le escribes después ofreciendo mirar un cambio de turno.', score: 100, evidence: 2 },
          { id: 'consuelo', text: 'Dices: «Seguro que se recupera pronto» y cambias de tema.', score: 50, evidence: 1 },
          { id: 'contar-propio', text: 'Cuentas con detalle una enfermedad parecida en tu familia.', score: 50, evidence: 1 },
        ],
        nextSceneId: 'prueba-2'
      },
      {
        id: 'prueba-2',
        title: 'Escena 2 de 5',
        description: 'Un compañero tiene 3 informes para hoy y dice que no le da tiempo. Tu tarea puede esperar 1 hora. Uno de los informes no lo conoces. Tu responsable puede cambiar las prioridades.',
        type: 'choice',
        options: [
          { id: 'asumir-parte', text: 'Preguntas: «¿Qué parte puedo asumir durante una hora?».', score: 100, evidence: 2 },
          { id: 'revisar-tablas', text: 'Dices: «El que no conozco no puedo hacerlo, pero reviso las tablas de otro».', score: 100, evidence: 2 },
          { id: 'avisar-responsable', text: 'Avisáis juntos a tu responsable para cambiar la prioridad.', score: 100, evidence: 2 },
          { id: 'animo', text: 'Dices: «Ánimo, seguro que llegas» y sigues con tu tarea.', score: 50, evidence: 1 },
        ],
        nextSceneId: 'prueba-3'
      },
      {
        id: 'prueba-3',
        title: 'Escena 3 de 5',
        description: 'Una compañera ha enviado un archivo con datos antiguos y dice: «Qué desastre, siempre me equivoco». El archivo correcto se prepara en 5 minutos y el cliente aún no ha respondido.',
        type: 'choice',
        options: [
          { id: 'corregir-ahora', text: 'Dices: «Enviamos el correcto ahora. Después vemos cómo evitarlo».', score: 100, evidence: 2 },
          { id: 'elegir-ayuda', text: 'Preguntas: «¿Lo corregimos juntas o lo haces tú y lo reviso?».', score: 100, evidence: 2 },
          { id: 'error-propio', text: 'Cuentas un error parecido tuyo.', score: 50, evidence: 1 },
          { id: 'minimizar', text: 'Dices: «No pasa nada» y cambias de tema.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-4'
      },
      {
        id: 'prueba-4',
        title: 'Escena 4 de 5',
        description: 'Un compañero que suele participar hoy está callado con el teléfono. No ha dicho que le pase algo. Lleváis 3 meses trabajando juntos y puedes escribirle un mensaje.',
        type: 'choice',
        options: [
          { id: 'mensaje-espacio', text: 'Le escribes: «Te noto más callado. Si necesitas algo, dime. Si prefieres espacio, también vale».', score: 100, evidence: 2 },
          { id: 'respetar-silencio', text: 'Respetas su silencio y estás disponible.', score: 50, evidence: 1 },
          { id: 'si-o-no', text: 'Preguntas: «¿Te pasa algo? Puedes decir sí o no».', score: 100, evidence: 2 },
          { id: 'averiguar', text: 'Pides a otra compañera que averigüe qué le pasa.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-5'
      },
      {
        id: 'prueba-5',
        title: 'Escena 5 de 5',
        description: 'Un cliente escribe por correo: su pedido llega 2 días tarde y era material para un evento. Puedes consultar el envío, pero no autorizar una devolución.',
        type: 'choice',
        options: [
          { id: 'revisar-confirmar', text: 'Respondes: «Lamento el retraso y el problema para su evento. Reviso el envío y hoy le confirmo las opciones».', score: 100, evidence: 2 },
          { id: 'seguimiento', text: 'Envías el seguimiento y el formulario de devolución.', score: 50, evidence: 1 },
          { id: 'elegir-reparacion', text: 'Preguntas: «¿Prefiere un envío urgente o la devolución?».', score: 100, evidence: 2 },
          { id: 'culpar-transporte', text: 'Culpas a la empresa de transporte y cierras el correo.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'game-complete'
      },
      {
        id: 'game-complete',
        title: 'Actividad terminada',
        description: 'Respuesta guardada. Puedes volver al menú de actividades.',
        type: 'choice',
        options: [
          { id: 'volver-menu', text: 'Volver al menú', score: 0 }
        ]
      }
    ]
  },
  {
    id: 'critical-thinking',
    title: 'Pensamiento crítico',
    subtitle: 'Día 9 · Evaluar la evidencia y el coste de equivocarse',
    description: 'Situaciones laborales con informes, propuestas y proveedores. No hay tiempo límite y puedes pausar.',
    softSkill: 'Pensamiento Crítico',
    day: 'Jueves',
    scenario: 'Informes opuestos, rumores de cambios y elección de proveedores.',
    icon: '🧠',
    color: '#A6C8F2',
    completed: false,
    logs: [],
    scenes: [
      {
        id: 'practica',
        title: 'Práctica (no puntúa)',
        description: 'Un correo dice que la formación de mañana es a las 10:00. El calendario dice que es a las 10:30. Puedes responder al correo.',
        type: 'choice',
        practice: true,
        options: [
          { id: 'preguntar-hora', text: 'Respondes preguntando cuál de las dos horas es la correcta.', score: 0, evidence: 0 },
          { id: 'llegar-antes', text: 'Llegas a las 10:00, que es la opción de menor riesgo.', score: 0, evidence: 0 },
          { id: 'preguntar-companera', text: 'Preguntas a una compañera a qué hora va ella.', score: 0, evidence: 0 },
          { id: 'seguir-calendario', text: 'Sigues el calendario por rutina, sin comprobarlo.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-1'
      },
      {
        id: 'prueba-1',
        title: 'Escena 1 de 5',
        description: 'Dos informes recomiendan cosas opuestas sobre ampliar un servicio: uno dice que la demanda sube y otro que baja. La decisión se toma en una semana. Cada informe indica sus fuentes y fechas.',
        type: 'choice',
        options: [
          { id: 'comparar-fuentes', text: 'Comparas las fechas, las fuentes y el método de cada informe.', score: 100, evidence: 2 },
          { id: 'datos-originales', text: 'Pides los datos originales y el periodo que cubre cada informe.', score: 100, evidence: 2 },
          { id: 'mas-reciente', text: 'Eliges el informe más reciente sin revisar su método.', score: 50, evidence: 1 },
          { id: 'preferencia', text: 'Presentas el informe que apoya tu preferencia.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-2'
      },
      {
        id: 'prueba-2',
        title: 'Escena 2 de 5',
        description: 'Una compañera propone atender pedidos por mensajes escritos en vez de por teléfono. Dice que así habrá menos errores. Se puede probar durante una semana y revisar el resultado el viernes.',
        type: 'choice',
        options: [
          { id: 'preguntar-datos', text: 'Preguntas qué datos apoyan que habrá menos errores.', score: 100, evidence: 2 },
          { id: 'prueba-semana', text: 'Propones una prueba de una semana comparando errores y tiempos.', score: 100, evidence: 2 },
          { id: 'buenas-ideas', text: 'Aceptas la propuesta, porque suele tener buenas ideas.', score: 50, evidence: 1 },
          { id: 'nunca-hecho', text: 'Rechazas la propuesta, porque nunca se ha hecho así.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-3'
      },
      {
        id: 'prueba-3',
        title: 'Escena 3 de 5',
        description: 'Hoy tienes tres tareas y solo conoces el plazo de dos. Tu responsable estará disponible en 1 hora. Una tarea se puede deshacer si hace falta y otra es de un cliente externo.',
        type: 'choice',
        options: [
          { id: 'reversible-preguntar', text: 'Empiezas la tarea reversible y preguntas el plazo que falta cuando tu responsable esté disponible.', score: 100, evidence: 2 },
          { id: 'escribir-datos', text: 'Escribes las tareas, los plazos conocidos y el dato que falta.', score: 100, evidence: 2 },
          { id: 'esperar-hora', text: 'Esperas 1 hora sin empezar ninguna tarea.', score: 50, evidence: 1 },
          { id: 'cliente-sin-plazo', text: 'Empiezas la tarea del cliente externo sin conocer su plazo.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-4'
      },
      {
        id: 'prueba-4',
        title: 'Escena 4 de 5',
        description: 'Circula un rumor de que cambiarán los turnos el mes que viene. No hay aviso oficial. Tu responsable publica los cambios por correo. Una compañera está preocupada.',
        type: 'choice',
        options: [
          { id: 'separar-rumor', text: 'Dices: «No hay aviso oficial. Pregunto cuándo se publicarán los turnos».', score: 100, evidence: 2 },
          { id: 'no-difundir', text: 'No difundes el rumor y esperas el correo oficial.', score: 100, evidence: 2 },
          { id: 'preguntar-varios', text: 'Preguntas a varias personas si han oído lo mismo.', score: 50, evidence: 1 },
          { id: 'cambiar-planes', text: 'Cambias tus planes dando el rumor por cierto.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-5'
      },
      {
        id: 'prueba-5',
        title: 'Escena 5 de 5',
        description: 'Hay que comprar material para 3 meses. Dos proveedores cumplen la calidad mínima. Uno es barato y entrega en 5 días. Otro es más caro y entrega en 1 día. El stock actual termina en 3 días.',
        type: 'choice',
        options: [
          { id: 'calcular-stock', text: 'Calculas si el stock cubre 5 días y eliges según ese cálculo.', score: 100, evidence: 2 },
          { id: 'comparacion-escrita', text: 'Haces una comparación escrita de precio, plazo y calidad antes de elegir.', score: 100, evidence: 2 },
          { id: 'mas-rapido', text: 'Eliges el proveedor rápido para no quedarte sin material.', score: 50, evidence: 1 },
          { id: 'conocido', text: 'Eliges el proveedor conocido sin revisar precio ni plazo.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'game-complete'
      },
      {
        id: 'game-complete',
        title: 'Actividad terminada',
        description: 'Respuesta guardada. Puedes volver al menú de actividades.',
        type: 'choice',
        options: [
          { id: 'volver-menu', text: 'Volver al menú', score: 0 }
        ]
      }
    ]
  },
  {
    id: 'leadership',
    title: 'Liderazgo',
    subtitle: 'Día 10 · Coordinar un equipo pequeño hacia un objetivo',
    description: 'Situaciones laborales de coordinación: objetivo, reparto, bloqueos y decisiones con plazo. No hay tiempo límite y puedes pausar.',
    softSkill: 'Liderazgo',
    day: 'Viernes',
    scenario: 'Coordinación de un equipo pequeño con plazos y bloqueos.',
    icon: '🌟',
    color: '#F2E2A6',
    completed: false,
    logs: [],
    scenes: [
      {
        id: 'practica',
        title: 'Práctica (no puntúa)',
        description: 'Coordinas a 3 personas para preparar 60 paquetes antes de las 18:00. Hay tres roles: direcciones, cajas y registro.',
        type: 'choice',
        practice: true,
        options: [
          { id: 'pizarra', text: 'Escribes el objetivo y la hora límite en la pizarra.', score: 0, evidence: 0 },
          { id: 'preferencias', text: 'Preguntas a cada persona qué rol prefiere.', score: 0, evidence: 0 },
          { id: 'revision', text: 'Acordáis revisar el avance a las 16:30.', score: 0, evidence: 0 },
          { id: 'sin-repartir', text: 'Empezáis sin repartir los roles.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-1'
      },
      {
        id: 'prueba-1',
        title: 'Escena 1 de 5',
        description: 'Coordinas a 4 personas para revisar 300 fichas antes del viernes. El equipo dice que no llega. No se conoce el ritmo por hora. Tu responsable puede reducir el alcance si se justifica.',
        type: 'choice',
        options: [
          { id: 'medir-ritmo', text: 'Medís el ritmo durante 1 hora y calculáis si el objetivo es viable.', score: 100, evidence: 2 },
          { id: 'preguntar-bloqueos', text: 'Preguntas qué bloqueos hay y los anotas por escrito.', score: 100, evidence: 2 },
          { id: 'confiar-plan', text: 'Confías en la capacidad del equipo y seguís con el plan.', score: 50, evidence: 1 },
          { id: 'mas-rapido', text: 'Pides al equipo que trabaje más rápido desde hoy.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-2'
      },
      {
        id: 'prueba-2',
        title: 'Escena 2 de 5',
        description: 'Hay que entregar una presentación mañana con datos, gráficos y texto. Una compañera es rápida con los gráficos, otra conoce bien los datos y tú revisas con precisión.',
        type: 'choice',
        options: [
          { id: 'asignar-experiencia', text: 'Asignas cada parte según la experiencia y confirmas la hora de entrega interna.', score: 100, evidence: 2 },
          { id: 'documento-elegir', text: 'Creas un documento con las 3 tareas y cada persona elige la suya.', score: 100, evidence: 2 },
          { id: 'hacer-todo', text: 'Haces tú las tres partes de la presentación.', score: 0, evidence: 0 },
          { id: 'alfabetico', text: 'Repartes las partes por orden alfabético.', score: 50, evidence: 1 },
        ],
        nextSceneId: 'prueba-3'
      },
      {
        id: 'prueba-3',
        title: 'Escena 3 de 5',
        description: 'Dos compañeros discuten por el turno de teléfono en el chat. Hay otras tareas con plazo hoy. Coordinas el equipo esta semana y el teléfono se atiende de 9:00 a 14:00.',
        type: 'choice',
        options: [
          { id: 'turnos-escritos', text: 'Publicas turnos escritos de 1 hora y confirmas que encajan con los plazos de cada uno.', score: 100, evidence: 2 },
          { id: 'hablar-publicar', text: 'Hablas con cada uno por separado y publicas el acuerdo.', score: 100, evidence: 2 },
          { id: 'menos-protesta', text: 'Asignas el teléfono a quien menos protestó.', score: 50, evidence: 1 },
          { id: 'esperar-resuelvan', text: 'Esperas a que lo resuelvan entre ellos, con el teléfono sin cubrir.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-4'
      },
      {
        id: 'prueba-4',
        title: 'Escena 4 de 5',
        description: 'El equipo ha terminado la primera mitad del trabajo un día antes. Queda la segunda mitad. Algunas personas prefieren no celebrarlo en grupo y hay un canal escrito del equipo.',
        type: 'choice',
        options: [
          { id: 'escribir-avance', text: 'Escribes en el canal qué se terminó, las aportaciones de cada persona y el siguiente paso.', score: 100, evidence: 2 },
          { id: 'preguntar-forma', text: 'Haces una pausa breve y preguntas si prefieren el reconocimiento en grupo o por escrito.', score: 100, evidence: 2 },
          { id: 'seguir-sin-mencionar', text: 'Seguís con la segunda mitad sin mencionar el avance.', score: 50, evidence: 1 },
          { id: 'logro-propio', text: 'Presentas el avance como un logro principalmente tuyo.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'prueba-5'
      },
      {
        id: 'prueba-5',
        title: 'Escena 5 de 5',
        description: 'Hay dos fechas de entrega posibles para hoy: una da más tiempo y cuesta más; otra es barata y exige horas extra. El equipo tiene opiniones distintas. Tu responsable necesita la decisión en 30 minutos.',
        type: 'choice',
        options: [
          { id: 'ventaja-riesgo', text: 'Pides a cada persona una ventaja y un riesgo por escrito, decides y comunicas el criterio.', score: 100, evidence: 2 },
          { id: 'decidir-presupuesto', text: 'Decides según el presupuesto y explicas que no hay tiempo para votar.', score: 100, evidence: 2 },
          { id: 'consenso-total', text: 'Debatís hasta lograr consenso total, aunque pase el plazo de 30 minutos.', score: 50, evidence: 1 },
          { id: 'no-enviar', text: 'No envías ninguna decisión y dejas que elija tu responsable.', score: 0, evidence: 0 },
        ],
        nextSceneId: 'game-complete'
      },
      {
        id: 'game-complete',
        title: 'Actividad terminada',
        description: 'Respuesta guardada. Puedes volver al menú de actividades.',
        type: 'choice',
        options: [
          { id: 'volver-menu', text: 'Volver al menú', score: 0 }
        ]
      }
    ]
  }
];

// Las 10 actividades: práctica + 5 escenas puntuables en cada una.

export const getGameById = (id: string): Game | undefined => {
  return games.find(game => game.id === id);
};

export const getNextGame = (currentGameId: string): Game | undefined => {
  const currentIndex = games.findIndex(game => game.id === currentGameId);
  return games[currentIndex + 1];
};

export const getGameProgress = (completedGames: string[]): GameProgress => {
  return {
    totalGames: games.length,
    completedGames: completedGames.length,
    currentGame: completedGames.length < games.length ? games[completedGames.length]?.id : undefined
  };
}; 