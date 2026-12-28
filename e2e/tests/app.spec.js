// Pruebas en navegador de EvalúaTE contra la API real y la web compilada,
// servidas con las cabeceras de vercel.json (ver ../server.py).
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const KEY = JSON.parse(readFileSync(fileURLToPath(new URL('../../backend/scoring_key.json', import.meta.url)), 'utf8'));
const CV = fileURLToPath(new URL('../cv-prueba.pdf', import.meta.url));
// Todas las situaciones puntuables: { idOpcion: puntuación }.
const SCENES = Object.values(KEY).flatMap((game) => Object.values(game.scenes));
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/** Recoge errores de consola, de página y peticiones a otros orígenes. */
function watch(page, baseURL) {
  const problems = [];
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`consola: ${m.text().slice(0, 200)}`); });
  page.on('pageerror', (e) => problems.push(`error de página: ${String(e).slice(0, 200)}`));
  page.on('request', (r) => {
    const url = r.url();
    if (url.startsWith('http') && !url.startsWith(baseURL)) problems.push(`origen externo: ${url.slice(0, 120)}`);
  });
  page.on('response', async (r) => {
    if (!r.url().includes('/api/')) return;
    const line = `${r.status()} ${r.request().method()} ${r.url().replace(baseURL, '')}`;
    problems.api.push(line);
    if (r.status() >= 500) problems.push(`${line} ${(await r.text().catch(() => '')).slice(0, 300)}`);
  });
  problems.api = [];
  return problems;
}

/** axe en modo claro y oscuro. Devuelve los fallos como texto legible. */
async function audit(page, label) {
  const found = [];
  for (const dark of [false, true]) {
    // El tema sigue al sistema: se emula el ajuste del sistema operativo.
    await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
    await page.waitForTimeout(400); // los colores cambian con transición
    const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
    for (const v of violations) {
      found.push(`${label}${dark ? ' (oscuro)' : ''}: ${v.id} x${v.nodes.length} · ${v.nodes.slice(0, 2).map((n) => `${n.target.join(' ')} → ${(n.any[0]?.message || n.failureSummary || '').slice(0, 140)}`).join(' || ')}`);
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });
  return found;
}

async function rejectCookies(page) {
  await page.goto('/', { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Rechazar', exact: true }).click();
}

async function register(page, email) {
  await page.goto('/register/contact', { waitUntil: 'networkidle' });
  await page.fill('#firstName', 'Ana');
  await page.fill('#lastName', 'Prueba');
  await page.fill('#email', email);
  await page.check('#dataConsent');
  await page.locator('button[type=submit]').click();
  await expect(page.locator('#codigo')).toBeFocused();
  expect(await audit(page, 'registro, paso del código')).toEqual([]);
  await page.fill('#codigo', await page.getByTestId('dev-code').innerText());
  await page.getByRole('button', { name: 'Comprobar el código' }).click();
  await expect(page.getByText(/EVR-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/)).toBeVisible();
  // Recién registrada, la persona solo ve su código: ni «sesión anterior» ni «ya tienes cuenta».
  await page.waitForTimeout(1500);
  await expect(page.getByText(/datos de una sesión anterior/)).toHaveCount(0);
  await expect(page.getByText(/Ya tienes cuenta/)).toHaveCount(0);
}

async function confirmRecoveryCode(page) {
  await page.getByLabel(/He guardado mi c/).check();
  await page.getByRole('button', { name: /guardado/i }).click();
  await page.waitForURL('**/register/preferences');
}

async function fillPreferences(page) {
  await page.fill('#jobPreferences', 'Administración');
  for (const id of ['#workMode', '#availability']) await page.locator(id).selectOption({ index: 1 });
  const start = page.locator('#startDate');
  if ((await start.evaluate((el) => el.tagName)) === 'SELECT') await start.selectOption({ index: 1 });
  else await start.fill('2027-02-01');
  for (const name of ['willingToRelocate', 'hasDisabilityCert', 'needsAccommodations']) {
    await page.locator(`input[name="${name}"]`).last().check();
  }
  if (await page.locator('#gdprConsent').count()) await page.check('#gdprConsent');
  await page.locator('button[type=submit]').click();
  await page.waitForURL('**/games');
}

/** Opción de máxima evidencia de la escena en pantalla (o la primera en la práctica). */
async function bestOption(page) {
  const values = await page.locator('input[type=radio]').evaluateAll((els) => els.map((e) => e.value));
  const scene = SCENES.find((s) => values.length === Object.keys(s).length && values.every((v) => v in s));
  if (!scene) return values[0];
  return Object.entries(scene).sort((a, b) => b[1] - a[1])[0][0];
}

async function completedGames(page) {
  return page.evaluate(() => {
    const root = JSON.parse(localStorage.getItem('persist:root') || '{}');
    return (JSON.parse(root.game || '{}').completedGames || []).length;
  });
}

test('páginas públicas: cargan, sin errores ni orígenes externos, accesibles', async ({ page, baseURL }) => {
  const problems = watch(page, baseURL);
  const a11y = [];
  await page.goto('/', { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  a11y.push(...await audit(page, 'portada con aviso de cookies'));
  await page.getByRole('button', { name: 'Rechazar', exact: true }).click();

  const pages = [
    ['/', /fortalezas/i, /EvalúaTE/],
    ['/privacidad', /Privacidad/i, /privacidad/i],
    ['/accesibilidad', /Accesibilidad/i, /Accesibilidad/],
    ['/acceso', /Entra en tu evaluación/i, /Entrar/],
    ['/register/contact', /Tus datos de contacto/i, /Paso 1 de 2/],
    ['/una-direccion-que-no-existe', /No encontramos esta página/i, /no encontrada/i],
  ];
  for (const [path, heading, title] of pages) {
    await page.goto(path, { waitUntil: 'networkidle' });
    await expect(page.getByRole('heading', { level: 1 })).toContainText(heading);
    await expect(page).toHaveTitle(title);
    a11y.push(...await audit(page, path));
  }

  // Las cabeceras de seguridad de vercel.json llegan al navegador.
  const response = await page.goto('/', { waitUntil: 'networkidle' });
  expect(response.headers()['content-security-policy']).toContain("default-src 'self'");
  // La tipografía se sirve desde la propia web.
  expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).toContain('Atkinson');

  expect(a11y, a11y.join('\n')).toEqual([]);
  expect([...problems], problems.join('\n')).toEqual([]);
});

test('recorrido completo: registro, 10 actividades, CV, informe y PDF', async ({ page, baseURL }) => {
  const problems = watch(page, baseURL);
  const a11y = [];
  await rejectCookies(page);
  await register(page, `e2e${Date.now()}@example.com`);
  a11y.push(...await audit(page, 'código de recuperación'));
  await confirmRecoveryCode(page);
  a11y.push(...await audit(page, 'preferencias'));
  await fillPreferences(page);
  a11y.push(...await audit(page, 'menú de actividades'));

  // Sin ayudas propias que choquen con las de cada persona: ni lupa,
  // ni lectura en voz alta, ni botón de modo oscuro.
  for (const name of [/tamaño del texto/i, 'Lectura en voz alta', 'Modo oscuro']) {
    await expect(page.getByRole('button', { name })).toHaveCount(0);
  }

  const games = Object.keys(KEY);
  await page.goto(`/games/${games[0]}`, { waitUntil: 'networkidle' });
  a11y.push(...await audit(page, 'presentación de actividad'));
  const save = page.getByRole('button', { name: 'Guardar y seguir' });

  for (let g = 0; g < games.length; g++) {
    if (!(await save.count())) await page.getByRole('button', { name: /Empezar la actividad/ }).click();
    await expect(save).toBeVisible();

    if (g === 0) {
      await expect(page.getByRole('button', { name: /Escuchar/ })).toHaveCount(0);
      a11y.push(...await audit(page, 'escena'));
      // Solo teclado: elegir con Espacio y guardar con Enter.
      const radios = page.locator('input[type=radio]');
      await radios.first().focus();
      await page.keyboard.press('Space');
      await expect(radios.first()).toBeChecked();
      await page.keyboard.press('ArrowDown');
      await expect(radios.nth(1)).toBeChecked();
      await save.focus();
      await page.keyboard.press('Enter');
      await page.waitForTimeout(400);
    }

    for (let i = 0; i < 8 && await save.count(); i++) {
      await page.locator(`input[type=radio][value="${await bestOption(page)}"]`).check();
      // Doble clic en las primeras escenas: no debe saltarse ninguna.
      if (g === 0 && i < 3) await save.dblclick({ delay: 20 });
      else await save.click();
      await page.waitForTimeout(350);
    }
    await page.waitForTimeout(500);
    if (g === 0) a11y.push(...await audit(page, 'fin de actividad'));
    const next = page.getByRole('button', { name: /^Seguir con «/ });
    if (await next.count()) await next.click();
    else break;
    await page.waitForTimeout(300);
  }
  expect(await completedGames(page)).toBe(10);

  // Recargar justo después de la última respuesta no pierde nada.
  await page.goto('/games', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  expect(await completedGames(page), 'actividades tras recargar al instante').toBe(10);

  await page.goto('/upload-cv', { waitUntil: 'networkidle' });
  await expect(page).toHaveURL(/upload-cv/);
  a11y.push(...await audit(page, 'subida del CV'));
  await page.setInputFiles('#cv-archivo', CV);
  await page.getByRole('button', { name: 'Subir mi CV y ver mi informe' }).click();
  await page.waitForURL('**/resultados');
  await expect(page.locator('#resumen')).toBeVisible({ timeout: 90_000 }).catch(async (error) => {
    // Diagnóstico: qué se ve y qué ha contestado la API.
    console.log('PANTALLA:', (await page.locator('body').innerText()).slice(0, 1500));
    console.log('API:', problems.api.slice(-25).join('\n'));
    console.log('PROBLEMAS:', problems.join('\n'));
    throw error;
  });
  await page.waitForTimeout(1000);
  // El radar de competencias se ve y dice lo mismo con palabras.
  await expect(page.getByRole('img', { name: /Gráfico de radar/ })).toBeVisible();
  await expect(page.locator('#competencias figure li')).toHaveCount(10);

  const text = await page.locator('body').innerText();
  for (const leftover of ['undefined', 'NaN', '[object', '/100']) {
    expect(text, `el informe contiene «${leftover}»`).not.toContain(leftover);
  }
  // Con todas las respuestas de máxima evidencia, la banda es «sólida».
  expect((text.match(/sólida/gi) || []).length).toBeGreaterThan(10);
  expect(text).toContain('sin inteligencia artificial generativa');
  // Sin desborde horizontal en móvil y letra de 12 px como mínimo.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  a11y.push(...await audit(page, 'informe'));

  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60_000 }),
    page.getByRole('button', { name: /Descargar mi informe/ }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.pdf$/);
  const pdf = readFileSync(await download.path());
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  expect(pdf.length).toBeGreaterThan(5000);

  expect(a11y, a11y.join('\n')).toEqual([]);
  expect([...problems], problems.join('\n')).toEqual([]);
});

test('acceso con código: entra sin cambiar el código de recuperación', async ({ page, request }) => {
  await rejectCookies(page);
  const email = `acceso${Date.now()}@example.com`;
  await register(page, email);
  const firstCode = (await page.getByText(/EVR-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/).innerText()).match(/EVR-[A-Z0-9-]+/)[0];
  const oldToken = await page.evaluate(() => Object.values(localStorage).find((v) => /^eyJ/.test(v)) || Object.values(sessionStorage).find((v) => /^eyJ/.test(v)));

  // En desarrollo la API devuelve el código que en producción va por correo.
  const sent = await request.post('/api/auth/request-code', { data: { email } });
  expect(sent.ok()).toBeTruthy();
  const { dev_code: code } = await sent.json();
  const verified = await request.post('/api/auth/verify-code', { data: { email, code } });
  expect(verified.ok()).toBeTruthy();
  const body = await verified.json();
  // El correo ya se probó al registrarse: entrar de nuevo no cambia el
  // código de recuperación ni cierra la sesión que había.
  expect(body.recovery_code).toBeUndefined();
  expect(firstCode).toMatch(/^EVR-/);
  expect(oldToken, 'la sesión del registro debe estar guardada en el navegador').toBeTruthy();
  const previous = await request.get('/api/auth/me', { headers: { Authorization: `Bearer ${oldToken}` } });
  expect(previous.status()).toBe(200);
  const fresh = await request.get('/api/auth/me', { headers: { Authorization: `Bearer ${body.access_token}` } });
  expect(fresh.status()).toBe(200);
});

/** Ninguna pantalla se desborda a lo ancho, tampoco a 320 px. */
async function noOverflow(page, label) {
  const extra = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(extra, `desborde horizontal en ${label}`).toBeLessThanOrEqual(0);
}

test('estructura común: saltar al contenido, una región principal, un h1 y foco al cambiar de pantalla', async ({ page }) => {
  await rejectCookies(page);
  for (const path of ['/', '/acceso', '/register/contact', '/privacidad', '/accesibilidad', '/no-existe']) {
    await page.goto(path, { waitUntil: 'networkidle' });
    await expect(page.locator('main')).toHaveCount(1);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('html')).toHaveAttribute('lang', 'es');
    await noOverflow(page, path);
  }
  // El primer tabulador lleva al enlace de salto, y el salto al contenido.
  await page.goto('/', { waitUntil: 'networkidle' });
  await page.keyboard.press('Tab');
  await expect(page.locator(':focus')).toHaveText(/Saltar al contenido/i);
  await page.keyboard.press('Enter');
  await expect(page.locator('#contenido')).toBeFocused();
  // Al cambiar de pantalla el foco va al título nuevo.
  await page.getByRole('link', { name: /Ya tengo cuenta/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: /Entra en tu evaluación/ })).toBeFocused();
  // A 320 px de ancho (WCAG 1.4.10) tampoco hay desborde.
  await page.setViewportSize({ width: 320, height: 640 });
  for (const path of ['/', '/acceso', '/register/contact', '/privacidad']) {
    await page.goto(path, { waitUntil: 'networkidle' });
    await noOverflow(page, `${path} a 320 px`);
  }
  // A 320 px y con la letra al doble (zoom o tamaño de letra del
  // navegador, sin control propio) tampoco hay desborde.
  await page.goto('/', { waitUntil: 'networkidle' });
  await expect(page.getByRole('button', { name: /tamaño del texto/i })).toHaveCount(0);
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  await noOverflow(page, 'portada a 320 px y letra al 200 %');
  await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
  // Claro por defecto: con el sistema en claro no hay clase dark y el
  // fondo calculado es el claro, aunque quedara guardado un oscuro
  // forzado de cuando había botón y el script inicial servido fuera
  // una copia antigua en caché que aún lo aplicara.
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => {
    localStorage.setItem('prefers-dark', '1');
    localStorage.setItem('ui-zoom', '200');
  });
  await page.route('**/theme-init.js*', (route) => route.fulfill({
    contentType: 'text/javascript',
    body: "if (localStorage.getItem('prefers-dark') === '1') document.documentElement.classList.add('dark');",
  }));
  await page.reload({ waitUntil: 'networkidle' });
  await page.unroute('**/theme-init.js*');
  await expect(page.locator('html')).not.toHaveClass(/dark/);
  expect(await page.evaluate(() => [
    matchMedia('(prefers-color-scheme: dark)').matches,
    getComputedStyle(document.body).backgroundColor,
    getComputedStyle(document.documentElement).colorScheme,
    localStorage.getItem('prefers-dark'),
    localStorage.getItem('ui-zoom'),
  ])).toEqual([false, 'rgb(244, 243, 255)', 'light', null, null]);
  // El tema sigue al sistema operativo y las preferencias antiguas
  // guardadas (tema o tamaño forzados) se borran y no mandan.
  await page.evaluate(() => {
    localStorage.setItem('prefers-dark', '0');
    localStorage.setItem('ui-zoom', '200');
  });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.locator('html')).toHaveClass(/dark/);
  expect(await page.evaluate(() => [localStorage.getItem('prefers-dark'), localStorage.getItem('ui-zoom'), document.documentElement.style.fontSize])).toEqual([null, null, '']);
  expect(await page.evaluate(() => [
    matchMedia('(prefers-color-scheme: dark)').matches,
    getComputedStyle(document.body).backgroundColor,
    getComputedStyle(document.documentElement).colorScheme,
  ])).toEqual([true, 'rgb(15, 23, 42)', 'dark']);
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).not.toHaveClass(/dark/);
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(244, 243, 255)');
  // El enlace del aviso de cookies lleva a su apartado de la política.
  await page.goto('/privacidad#cookies', { waitUntil: 'networkidle' });
  await expect(page.locator('#cookies')).toBeFocused();
});

test('formularios: los errores se anuncian, se enlazan al campo y no borran lo escrito', async ({ page }) => {
  await rejectCookies(page);
  const a11y = [];
  await page.goto('/register/contact', { waitUntil: 'networkidle' });
  await page.fill('#firstName', 'Ana');
  await page.fill('#email', 'no-es-un-correo');
  await page.locator('button[type=submit]').click();
  const summary = page.getByRole('alert').filter({ hasText: 'Revisa esto' });
  await expect(summary).toBeFocused();
  await expect(page.locator('#lastName')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#email')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#dataConsent')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#firstName')).toHaveValue('Ana');
  a11y.push(...await audit(page, 'registro con errores'));
  await summary.getByRole('link', { name: /Apellidos/ }).click();
  await expect(page.locator('#lastName')).toBeFocused();

  await page.goto('/acceso', { waitUntil: 'networkidle' });
  await page.locator('button[type=submit]').click();
  await expect(page.getByRole('alert').filter({ hasText: 'Revisa esto' })).toBeFocused();
  await expect(page.locator('#email')).toHaveAttribute('aria-invalid', 'true');
  a11y.push(...await audit(page, 'acceso con errores'));
  expect(a11y, a11y.join('\n')).toEqual([]);
});

test('volver al paso 1 no pierde lo escrito en el paso 2', async ({ page }) => {
  await rejectCookies(page);
  await register(page, `volver${Date.now()}@example.com`);
  await confirmRecoveryCode(page);
  await page.fill('#jobPreferences', 'almacén');
  await page.selectOption('#workMode', 'presencial');
  await page.getByRole('link', { name: 'Volver al paso 1' }).click();
  await page.getByRole('button', { name: 'Seguir al paso 2', exact: true }).click();
  await expect(page.locator('#jobPreferences')).toHaveValue('almacén');
  await expect(page.locator('#workMode')).toHaveValue('presencial');
});

test('entrar con el código del correo, seguir sin CV, ver respuestas, cerrar sesión y borrar datos', async ({ page, request, baseURL }) => {
  const problems = watch(page, baseURL);
  const a11y = [];
  await rejectCookies(page);
  const email = `sincv${Date.now()}@example.com`;
  await register(page, email);
  await confirmRecoveryCode(page);
  a11y.push(...await audit(page, 'preferencias'));
  // Enviar vacío marca los campos y conserva la pantalla.
  await page.locator('button[type=submit]').click();
  await expect(page.locator('#jobPreferences')).toHaveAttribute('aria-invalid', 'true');
  a11y.push(...await audit(page, 'preferencias con errores'));
  await fillPreferences(page);

  // Cerrar sesión desde la cabecera y volver a entrar con el código.
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: 'Cerrar sesión' }).click();
  // Cerrar sesión espera al guardado y avisa al servidor: o lleva al acceso,
  // o pregunta antes si queda algo sin subir (y entonces el aviso tiene el foco).
  const anyway = page.getByRole('button', { name: /Cerrar sesión de todos modos/ });
  await Promise.race([page.waitForURL('**/acceso'), anyway.waitFor()]);
  if (await anyway.count()) {
    await expect(page.getByRole('alertdialog')).toBeFocused();
    await anyway.click();
  }
  await page.waitForURL('**/acceso');
  await page.waitForLoadState('networkidle');
  await page.fill('#email', email);
  const [sent] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/auth/request-code')),
    page.locator('button[type=submit]').click(),
  ]);
  const { dev_code: code } = await sent.json();
  await expect(page.locator('#code')).toBeFocused();
  a11y.push(...await audit(page, 'acceso, paso del código'));
  // Pegar el código con espacios no lo corta.
  await page.locator('#code').fill(` ${code.slice(0, 3)} ${code.slice(3)} `);
  await expect(page.locator('#code')).toHaveValue(code);
  await page.locator('button[type=submit]').click();
  // El correo ya se probó al registrarse: entra directa a las actividades.
  await page.waitForURL('**/games');
  await noOverflow(page, 'mis actividades');

  // Una actividad entera y sus respuestas.
  const games = Object.keys(KEY);
  await page.goto(`/games/${games[0]}`, { waitUntil: 'networkidle' });
  const save = page.getByRole('button', { name: 'Guardar y seguir' });
  await page.getByRole('button', { name: /Empezar la actividad/ }).click();
  // Guardar sin elegir avisa y no avanza.
  await save.click();
  await expect(page.getByRole('alert')).toBeVisible();
  for (let i = 0; i < 8 && await save.count(); i++) {
    await page.locator(`input[type=radio][value="${await bestOption(page)}"]`).check();
    await save.click();
    await page.waitForTimeout(350);
  }
  await page.getByRole('link', { name: 'Ver mis respuestas' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await noOverflow(page, 'mis respuestas');
  a11y.push(...await audit(page, 'mis respuestas'));
  // Una actividad bloqueada devuelve al panel.
  await page.goto(`/games/${games[5]}`, { waitUntil: 'networkidle' });
  await expect(page).toHaveURL(/\/games$/);

  // Borrar datos: pide confirmación, se puede cancelar y el foco vuelve.
  const erase = page.getByRole('button', { name: 'Borrar todos mis datos' });
  await erase.click();
  a11y.push(...await audit(page, 'confirmación de borrado'));
  await page.getByRole('button', { name: 'No, conservarlos' }).click();
  await expect(erase).toBeFocused();
  await erase.click();
  await page.getByRole('button', { name: 'Sí, borrar mis datos' }).click();
  // La página se recarga en el registro y confirma lo que ha pasado.
  await expect(page.getByText('Hemos borrado tus datos.')).toBeVisible();
  await expect(page).toHaveURL(/\/register\/contact$/);
  await page.waitForLoadState('networkidle');
  expect(await completedGames(page)).toBe(0);
  // Tras borrar, lo que se escriba vuelve a guardarse en el dispositivo.
  const me = await request.get('/api/auth/me');
  expect(me.status()).toBe(401);

  expect(a11y, a11y.join('\n')).toEqual([]);
  expect([...problems], problems.join('\n')).toEqual([]);
});

async function confirmRecoveryCodeTo(page, url) {
  await page.getByLabel(/He guardado mi c/).check();
  await page.getByRole('button', { name: /guardado/i }).click();
  await page.waitForURL(url);
}

test('servidor: un archivo que no existe da 404 y la API contesta con texto', async ({ request }) => {
  const missing = await request.get('/assets/no-existe.js');
  expect(missing.status()).toBe(404);
  const bad = await request.post('/api/auth/verify-code', { data: { email: 'nadie@example.com', code: '000000' } });
  expect(bad.status()).toBeGreaterThanOrEqual(400);
  expect(typeof (await bad.json()).detail).toBe('string');
  // Pedir código para un correo sin cuenta contesta igual que con cuenta.
  const unknown = await request.post('/api/auth/request-code', { data: { email: `nadie${Date.now()}@example.com` } });
  expect(unknown.ok()).toBeTruthy();
});

test('sesión que ya no vale: lleva al acceso y no deja peticiones abiertas', async ({ page }) => {
  await rejectCookies(page);
  await register(page, `caducada${Date.now()}@example.com`);
  await confirmRecoveryCode(page);
  await fillPreferences(page);
  await page.waitForTimeout(1500);
  const token = await page.evaluate(() => Object.values(localStorage).find((v) => /^eyJ/.test(v)) || Object.values(sessionStorage).find((v) => /^eyJ/.test(v)));
  // Borrar los datos desde otro sitio invalida la sesión de este navegador.
  const erased = await page.request.delete('/api/account/data', { headers: { Authorization: `Bearer ${token}` } });
  expect(erased.status()).toBe(200);
  await page.reload({ waitUntil: 'load' });
  await page.waitForURL('**/acceso');
  await page.waitForLoadState('networkidle', { timeout: 15_000 });
  await expect(page.getByText(/Tu sesión ha caducado/)).toBeVisible();
});

test('valoraciones: solo el equipo las ve, y la página es accesible', async ({ page }) => {
  await rejectCookies(page);
  await page.goto('/comentarios', { waitUntil: 'networkidle' });
  await expect(page.getByRole('link', { name: 'Entrar' })).toBeVisible();
  expect(await audit(page, 'valoraciones sin sesión')).toEqual([]);
  await register(page, `equipo${Date.now()}@teamworkz.co`);
  await confirmRecoveryCode(page);
  await page.goto('/comentarios', { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: 'Valoraciones del informe' })).toBeVisible();
  await expect(page.getByText(/valoraci(ón|ones), de la más nueva|Todavía no hay ninguna/)).toBeVisible();
  expect(await audit(page, 'valoraciones del equipo')).toEqual([]);
});
