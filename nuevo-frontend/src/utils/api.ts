/**
 * Peticiones a la API con las tres cosas que antes repetía cada
 * pantalla a su manera: la base de la URL, la cabecera de sesión y un
 * límite de tiempo. Sin límite, una función en frío que no responde
 * dejaba la pantalla esperando para siempre.
 */
import { API_CONFIG } from '../config/api';

export const DEFAULT_API_TIMEOUT_MS = 20000;

/** La petición se abortó por superar su límite de tiempo. */
export class ApiTimeoutError extends Error {
  constructor(message = 'El servidor ha tardado demasiado en responder.') {
    super(message);
    this.name = 'ApiTimeoutError';
  }
}

export type ApiFetchInit = RequestInit & { timeoutMs?: number; token?: string | null };

export async function apiFetch(path: string, init: ApiFetchInit = {}): Promise<Response> {
  const { timeoutMs = DEFAULT_API_TIMEOUT_MS, token, signal, headers, ...rest } = init;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onOuterAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onOuterAbort, { once: true });
  }
  const merged = new Headers(headers ?? undefined);
  if (token) merged.set('Authorization', `Bearer ${token}`);
  // Un cuerpo de texto es siempre JSON en esta API. Con FormData el
  // navegador pone su propia cabecera (con el delimitador).
  if (typeof rest.body === 'string' && !merged.has('Content-Type')) {
    merged.set('Content-Type', 'application/json');
  }
  try {
    return await fetch(`${API_CONFIG.BASE_URL}${path}`, {
      // Las respuestas de sesión nunca salen de la caché del navegador
      // (su clave es la URL, no el token).
      cache: 'no-store',
      ...rest,
      headers: merged,
      signal: controller.signal,
    });
  } catch (error) {
    if (timedOut) throw new ApiTimeoutError();
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onOuterAbort);
  }
}

function sentence(text: string): string {
  const clean = text.trim().replace(/\s+/g, ' ');
  if (!clean) return '';
  return /[.!?…]$/.test(clean) ? clean : `${clean}.`;
}

function collectMessages(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    const s = sentence(value);
    if (s && !out.includes(s)) out.push(s);
  } else if (Array.isArray(value)) {
    value.forEach((item) => collectMessages(item, out));
  }
}

/**
 * Mensaje de error de una respuesta de la API, siempre una frase
 * legible. El servidor manda `detail` como texto o como
 * `{ errors: { campo: mensaje } }`; pintar ese objeto tal cual
 * enseñaba «[object Object]». Lo que no se entiende (HTML de un 502,
 * la lista técnica de un 422 de validación) da el texto de reserva.
 */
export async function apiErrorMessage(res: Response, fallback: string): Promise<string> {
  const reserve = sentence(fallback) || 'No se ha podido completar la operación.';
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return reserve;
  }
  if (!body || typeof body !== 'object') return reserve;
  const record = body as Record<string, unknown>;
  const detail = record['detail'] ?? record['message'] ?? record['error'];
  if (typeof detail === 'string') return sentence(detail) || reserve;
  if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
    const inner = detail as Record<string, unknown>;
    const messages: string[] = [];
    const errors = inner['errors'];
    if (errors && typeof errors === 'object' && !Array.isArray(errors)) {
      Object.values(errors as Record<string, unknown>).forEach((value) => collectMessages(value, messages));
    } else {
      collectMessages(errors, messages);
    }
    if (messages.length === 0) collectMessages(inner['message'] ?? inner['detail'], messages);
    if (messages.length > 0) return messages.join(' ');
  }
  return reserve;
}
