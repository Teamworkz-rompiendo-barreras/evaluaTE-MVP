# Migración sin WhatsApp (2026-12-22)

Decisión de Ester tras la auditoría de protección de datos:
retirar WhatsApp como canal de acceso/confirmación. Acceso por
correo (código de 6 dígitos) + código de recuperación personal
guardado por la persona.

## Qué cambia

- Registro: pide correo (para el código de acceso y el informe).
  Al crear la cuenta se muestra una vez el código de recuperación
  `EVR-XXXX-XXXX-XXXX` con copiar/descargar y casilla «He guardado
  mi código…». En servidor solo queda su HMAC.
- Acceso: código por correo, o correo + código de recuperación.
  Al usar el código de recuperación se rota: se muestra uno nuevo
  que hay que guardar antes de entrar. Límite: 10 intentos/hora.
- Regeneración: en el paso 2 de registro (panel «Tu código de
  recuperación») con sesión activa; invalida el anterior.
- Endpoints WhatsApp (`whatsapp-webhook`, `whatsapp-confirm`,
  `whatsapp-registration-code`, `whatsapp-status`,
  `whatsapp-verification`): responden 410 y no verifican nada.
- La página `/equipo/confirmar` ya no existe.
- Las cuentas nuevas no guardan teléfono aunque el cliente lo envíe.

## Cuentas antiguas solo-WhatsApp (migración, nadie fuera sin aviso)

No se borra ningún dato. La cuenta y su evaluación se conservan.

1. **Con sesión activa** (token de 7 días aún válido): al entrar,
   la app avisa «Tu cuenta se creó con WhatsApp…» en el paso 1 y en
   el paso 2. La persona añade su correo en el paso 1 y guarda: el
   correo se vincula a su misma cuenta (`needsEmailMigration` en
   `/api/auth/me`) y puede crear su código de recuperación.
2. **Sin sesión**: en `/acceso` se explica que escriba a
   hola@teamworkz.co. Procedimiento asistido del equipo:
   - Verificar identidad con lo mínimo (nombre y datos que solo la
     persona conozca de su evaluación; nunca pedir datos de salud,
     discapacidad, CV ni resultados por mensajes).
   - Registrar la actuación (fecha, quién, qué se cambió) sin
     contenido sensible.
   - Vincular el correo que la persona indique a su cuenta y
     pedirle que entre con el código por correo y cree su código
     de recuperación. Nunca enviar códigos de acceso por chat.
3. **Número conservado**: solo mientras sea necesario para la
   migración. Tras migrar, ofrecer supresión del número y de la
   marca de verificación; si la persona la pide, borrarlos y
   registrarlo. Revisar también los chats ya recibidos en el
   teléfono receptor: borrarlos y registrar la actuación (ver
   auditoría, lista de comprobación).

## Pendiente de validación jurídica (no es asesoramiento vinculante)

- Validar con asesoramiento especializado/DPD antes del piloto:
  base jurídica y art. 9 para discapacidad/adaptaciones, EIPD,
  registro de actividades, plazos de conservación concretos
  (incluido el número de cuentas migradas y los chats existentes),
  encargados (alojamiento, base de datos, correo, IA) y
  transferencias internacionales.
- Completar la política de privacidad: responsable con datos
  completos, finalidades/bases por tratamiento, destinatarios,
  plazos por categoría y reclamación ante la AEPD.
- Variables de entorno WhatsApp/ADMIN_TOKEN en Vercel: ya no se
  usan; pueden retirarse cuando Ester lo decida.
