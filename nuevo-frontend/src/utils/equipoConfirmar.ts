// EV-24: lógica pura de la página interna /equipo/confirmar.
// La página confirma códigos de WhatsApp con el endpoint ya existente
// POST /api/auth/whatsapp-confirm; aquí solo viven la validación y la
// traducción de respuestas del servidor a mensajes para el equipo.
// EV-26: acepta también los códigos de registro «EV-XXXXXX», no solo
// los de acceso de 6 dígitos.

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

/**
 * EV-26: forma canónica del código del mensaje, o null si no se
 * reconoce. Acepta el código de acceso (6 dígitos) y el de registro
 * («EV-XXXXXX»); normaliza a mayúsculas y tolera espacios y el guion
 * ausente al pegar: «ev 0skugj» y «EV0SKUGJ» valen como «EV-0SKUGJ».
 */
export function normalizeConfirmCode(value: string): string | null {
  const compact = value.trim().toUpperCase().replace(/[\s-]/g, '');
  if (/^\d{6}$/.test(compact)) return compact;
  const match = /^EV([A-Z0-9]{6})$/.exec(compact);
  if (match) return `EV-${match[1]}`;
  return null;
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
  if (normalizeConfirmCode(code) === null) {
    errors.code = 'Escribe el código del mensaje: 6 números si es de acceso, o el código de registro que empieza por EV-.';
  }
  return errors;
}

export function outcomeForResponse(status: number, payload: unknown): ConfirmOutcome {
  if (status === 200 && (payload as { status?: string })?.status === 'verificado') {
    return {
      kind: 'verificado',
      message: 'Código confirmado. La persona ya puede pulsar «Ya lo he enviado» en su pantalla.',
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
