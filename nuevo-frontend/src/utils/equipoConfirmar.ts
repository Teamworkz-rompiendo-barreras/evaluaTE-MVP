// EV-24: lógica pura de la página interna /equipo/confirmar.
// La página confirma códigos de WhatsApp con el endpoint ya existente
// POST /api/auth/whatsapp-confirm; aquí solo viven la validación y la
// traducción de respuestas del servidor a mensajes para el equipo.

export type EquipoErrors = Partial<Record<'token' | 'whatsapp' | 'code', string>>;

export type ConfirmOutcome =
  | { kind: 'verificado'; message: string }
  | { kind: 'clave-invalida'; message: string }
  | { kind: 'codigo-invalido'; message: string }
  | { kind: 'no-disponible'; message: string };

const E164_PATTERN = /^\+[1-9]\d{7,14}$/;

export function normalizeWhatsapp(value: string): string {
  return value.trim().replace(/[\s-]/g, '');
}

export function validateEquipoForm(token: string, whatsapp: string, code: string): EquipoErrors {
  const errors: EquipoErrors = {};
  if (!token.trim()) {
    errors.token = 'Escribe la clave del equipo.';
  }
  const w = normalizeWhatsapp(whatsapp);
  if (!w) {
    errors.whatsapp = 'Escribe el WhatsApp de la persona.';
  } else if (!E164_PATTERN.test(w)) {
    errors.whatsapp = 'Escribe el WhatsApp en formato internacional, por ejemplo +34 600 000 000.';
  }
  if (!/^\d{6}$/.test(code.trim())) {
    errors.code = 'Escribe el código de 6 dígitos del mensaje de WhatsApp.';
  }
  return errors;
}

export function outcomeForResponse(status: number, payload: unknown): ConfirmOutcome {
  if (status === 200 && (payload as { status?: string })?.status === 'verificado') {
    return {
      kind: 'verificado',
      message: 'Código confirmado. La persona ya puede pulsar «Ya lo he enviado» en su pantalla de acceso.',
    };
  }
  if (status === 403) {
    return {
      kind: 'clave-invalida',
      message: 'La clave del equipo no es válida. Revísala y vuelve a intentarlo.',
    };
  }
  if (status === 401) {
    const serverMsg = (payload as { detail?: { errors?: { code?: string } } })?.detail?.errors?.code;
    return {
      kind: 'codigo-invalido',
      message: serverMsg ?? 'El código no es válido o ha caducado. Pide a la persona que solicite uno nuevo.',
    };
  }
  return {
    kind: 'no-disponible',
    message: 'La confirmación no está disponible ahora. Espera un momento y vuelve a intentarlo.',
  };
}
