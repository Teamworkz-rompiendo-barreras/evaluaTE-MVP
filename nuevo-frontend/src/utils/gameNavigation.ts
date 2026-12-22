/**
 * EV-42: la actividad en pantalla debe ser la de la ruta.
 *
 * Al pulsar «Siguiente actividad» se limpiaba la actividad actual
 * y se navegaba a la siguiente; si el render intermedio llegaba
 * antes que la navegación, el efecto de arranque volvía a abrir
 * la actividad anterior y, ya en la ruta nueva, no arrancaba la
 * siguiente porque «ya había una actividad». Resultado: la misma
 * pantalla de cierre y un segundo clic para avanzar. La regla es
 * por identidad: se arranca la actividad de la ruta siempre que
 * no sea la que ya está en pantalla.
 */
export function shouldStartGame(
  routeGameId: string | undefined,
  currentGameId: string | null | undefined,
): boolean {
  return Boolean(routeGameId && routeGameId !== currentGameId);
}
