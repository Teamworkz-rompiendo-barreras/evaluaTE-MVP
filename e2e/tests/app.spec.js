// Pruebas en navegador de EvalúaTE contra la API real y la web compilada,
// servidas con las cabeceras de vercel.json (ver ../server.py).
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const KEY = JSON.parse(readFileSync(fileURLToPath(new URL('../../backend/scoring_key.json', import.meta.url)), 'utf8'));
const CV = fileURLToPath(new URL('../cv-prueba.pdf', import.meta.url));
// Todas las escenas puntuables: { idOpcion: puntuación }.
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
    await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
    await page.waitForTimeout(400); // los colores cambian con transición
    const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
    for (const v of violations) {
      found.push(`${label}${dark ? ' (oscuro)' : ''}: ${v.id} x${v.nodes.length} · ${v.nodes.slice(0, 2).map((n) => `${n.target.join(' ')} → ${(n.any[0]?.message || n.failureSummary || '').slice(0, 140)}`).join(' || ')}`);
    }
  }
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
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
    ['/', /fortalezas/i, /EvaluaTE/],
    ['/privacidad', /Privacidad/i, /privacidad/i],
    ['/accesibilidad', /Accesibilidad/i, /Accesibilidad/],
    ['/acceso', /Accede/i, /Accede/],
    ['/register/contact', /Paso 1 de 2/i, /Paso 1 de 2/],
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
  await register(page, `e2e${Date.now()}@correo.com`);
  a11y.push(...await audit(page, 'código de recuperación'));
  await confirmRecoveryCode(page);
  a11y.push(...await audit(page, 'preferencias'));
  await fillPreferences(page);
  a11y.push(...await audit(page, 'menú de actividades'));

  // Lectura en voz alta: aparecen los botones de escuchar.
  await page.getByRole('button', { name: 'Lectura en voz alta' }).click();

  const games = Object.keys(KEY);
  await page.goto(`/games/${games[0]}`, { waitUntil: 'networkidle' });
  a11y.push(...await audit(page, 'presentación de actividad'));
  const save = page.getByRole('button', { name: 'Guardar y seguir' });

  for (let g = 0; g < games.length; g++) {
    if (!(await save.count())) await page.getByRole('button', { name: /Empezar la actividad/ }).click();
    await expect(save).toBeVisible();

    if (g === 0) {
      await expect(page.getByRole('button', { name: /Escuchar la situación/ })).toBeVisible();
      expect(await page.getByRole('button', { name: /Escuchar la opción/ }).count()).toBeGreaterThan(1);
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
    const next = page.getByRole('button', { name: /Siguiente actividad/ });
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
  await page.setInputFiles('#cv-upload', CV);
  await page.getByRole('button', { name: 'Subir y continuar' }).click();
  await page.waitForURL('**/resultados');
  await expect(page.locator('#resumen-ejecutivo')).toBeVisible({ timeout: 90_000 }).catch(async (error) => {
    // Diagnóstico: qué se ve y qué ha contestado la API.
    console.log('PANTALLA:', (await page.locator('body').innerText()).slice(0, 1500));
    console.log('API:', problems.api.slice(-25).join('\n'));
    console.log('PROBLEMAS:', problems.join('\n'));
    throw error;
  });
  await page.waitForTimeout(1000);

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
    page.getByRole('button', { name: /Descargar Informe/ }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.pdf$/);
  const pdf = readFileSync(await download.path());
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  expect(pdf.length).toBeGreaterThan(5000);

  expect(a11y, a11y.join('\n')).toEqual([]);
  expect([...problems], problems.join('\n')).toEqual([]);
});

test('acceso con código: cierra la sesión anterior y da un código de recuperación nuevo', async ({ page, request }) => {
  await rejectCookies(page);
  const email = `acceso${Date.now()}@correo.com`;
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
  expect(body.recovery_code).toMatch(/^EVR-/);
  expect(body.recovery_code).not.toBe(firstCode);

  // La sesión del registro deja de valer; la nueva sí vale.
  if (oldToken) {
    const stale = await request.get('/api/auth/me', { headers: { Authorization: `Bearer ${oldToken}` } });
    expect(stale.status()).toBe(401);
  }
  const fresh = await request.get('/api/auth/me', { headers: { Authorization: `Bearer ${body.access_token}` } });
  expect(fresh.status()).toBe(200);
});
