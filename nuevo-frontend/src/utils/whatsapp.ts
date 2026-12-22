// Normalización del número de WhatsApp.
//
// Feedback real (2026-12-22): la gente escribe solo los 9 dígitos, sin
// el +34. España es el país por defecto: un número español de 9 dígitos
// se normaliza a +34XXXXXXXXX. Si la persona escribe otro prefijo
// internacional (+351…, 00351…), se respeta tal cual.

const E164_PATTERN = /^\+[1-9]\d{7,14}$/;

export const WHATSAPP_HELP =
  'Escribe tu número de 9 dígitos. Si es de otro país, añade el prefijo, por ejemplo +351.';

export const WHATSAPP_ERROR =
  'Escribe tu número de 9 dígitos, por ejemplo 600 000 000. Si es de otro país, añade el prefijo, por ejemplo +351 912 345 678.';

/**
 * Forma canónica +34XXXXXXXXX (o el internacional escrito), o la cadena
 * limpia si no se reconoce (la validación la rechazará).
 */
export function normalizeWhatsapp(value: string): string {
  const compact = (value ?? '').trim().replace(/[\s().-]/g, '');
  if (!compact) return '';
  if (compact.startsWith('00')) return `+${compact.slice(2)}`;
  if (compact.startsWith('+')) return compact;
  if (/^\d+$/.test(compact)) {
    // Número español sin prefijo: 9 dígitos.
    if (/^[6789]\d{8}$/.test(compact)) return `+34${compact}`;
    // Prefijo español sin el +: 34 + 9 dígitos.
    if (/^34[6789]\d{8}$/.test(compact)) return `+${compact}`;
  }
  return compact;
}

export function isValidWhatsapp(value: string): boolean {
  return E164_PATTERN.test(normalizeWhatsapp(value));
}
