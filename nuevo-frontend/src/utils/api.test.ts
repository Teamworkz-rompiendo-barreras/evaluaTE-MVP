import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiTimeoutError, apiErrorMessage, apiFetch } from './api.ts';

type FetchArgs = { url: string; init: RequestInit };

function withFetch<T>(impl: (url: string, init: RequestInit) => Promise<Response>, run: (calls: FetchArgs[]) => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  const calls: FetchArgs[] = [];
  globalThis.fetch = ((url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    return impl(url, init);
  }) as never;
  return run(calls).finally(() => { globalThis.fetch = original; });
}

const json = (body: unknown, status = 400) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

test('apiFetch añade la sesión, marca el JSON y no usa la caché', async () => {
  await withFetch(async () => json({}, 200), async (calls) => {
    await apiFetch('/api/progress', { method: 'PUT', body: '{}', token: 'abc' });
    const headers = new Headers(calls[0]?.init.headers);
    assert.equal(calls[0]?.url, '/api/progress');
    assert.equal(headers.get('Authorization'), 'Bearer abc');
    assert.equal(headers.get('Content-Type'), 'application/json');
    assert.equal(calls[0]?.init.cache, 'no-store');
    assert.equal('token' in (calls[0]?.init ?? {}), false);
    assert.equal('timeoutMs' in (calls[0]?.init ?? {}), false);
  });
});

test('apiFetch sin sesión no manda cabecera, y con FormData no fija el tipo', async () => {
  await withFetch(async () => json({}, 200), async (calls) => {
    await apiFetch('/api/analyze', { method: 'POST', body: new FormData(), token: null });
    const headers = new Headers(calls[0]?.init.headers);
    assert.equal(headers.has('Authorization'), false);
    assert.equal(headers.has('Content-Type'), false);
  });
});

function hangingFetch(_url: string, init: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
  });
}

test('apiFetch corta a su límite de tiempo con ApiTimeoutError', async () => {
  await withFetch(hangingFetch, async () => {
    await assert.rejects(apiFetch('/api/lento', { timeoutMs: 20 }), ApiTimeoutError);
  });
});

test('apiFetch respeta la cancelación de quien llama (no es un tiempo agotado)', async () => {
  await withFetch(hangingFetch, async () => {
    const controller = new AbortController();
    const pending = apiFetch('/api/lento', { timeoutMs: 5000, signal: controller.signal });
    controller.abort();
    await assert.rejects(pending, (error: unknown) => !(error instanceof ApiTimeoutError));
  });
});

test('apiErrorMessage lee detail como texto', async () => {
  assert.equal(await apiErrorMessage(json({ detail: 'El código no es correcto' }), 'Error.'), 'El código no es correcto.');
});

test('apiErrorMessage lee detail como { errors } y nunca pinta [object Object]', async () => {
  const message = await apiErrorMessage(
    json({ detail: { errors: { cv_file: 'El documento no es un PDF válido.', progress: ['Faltan respuestas'] } } }, 422),
    'No se ha podido generar el informe.',
  );
  assert.equal(message, 'El documento no es un PDF válido. Faltan respuestas.');
  assert.ok(!message.includes('[object Object]'));
});

test('apiErrorMessage usa el texto de reserva con lo que no entiende', async () => {
  const fallback = 'No se ha podido completar.';
  // Lista técnica de validación, HTML de una pasarela, cuerpo vacío, objeto sin mensajes.
  assert.equal(await apiErrorMessage(json({ detail: [{ loc: ['body'], msg: 'field required' }] }, 422), fallback), fallback);
  assert.equal(await apiErrorMessage(new Response('<html>502</html>', { status: 502 }), fallback), fallback);
  assert.equal(await apiErrorMessage(new Response(null, { status: 500 }), fallback), fallback);
  assert.equal(await apiErrorMessage(json({ detail: { errors: {} } }), fallback), fallback);
  assert.equal(await apiErrorMessage(json({ detail: { code: 7 } }), fallback), fallback);
  assert.equal(await apiErrorMessage(json({ detail: '' }), 'Sin punto final'), 'Sin punto final.');
});
