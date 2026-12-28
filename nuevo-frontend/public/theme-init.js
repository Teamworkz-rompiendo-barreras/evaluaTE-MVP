// Se carga en <head> antes de pintar: el tema sigue al sistema
// operativo (prefers-color-scheme), sin control manual en la web.
// Las preferencias antiguas de tema y tamaño de letra se borran para
// que no fuercen nada: cada persona usa las herramientas de su
// dispositivo y su navegador.
(function () {
  var root = document.documentElement;
  try {
    localStorage.removeItem('prefers-dark');
    localStorage.removeItem('ui-zoom');
  } catch { /* almacenamiento no disponible */ }
  root.style.fontSize = '';

  if (!window.matchMedia) return;
  var query = window.matchMedia('(prefers-color-scheme: dark)');
  var apply = function () { root.classList.toggle('dark', query.matches); };
  apply();
  if (query.addEventListener) query.addEventListener('change', apply);
  else if (query.addListener) query.addListener(apply);
})();
