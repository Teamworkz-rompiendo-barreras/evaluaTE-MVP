// Se carga en <head> antes de pintar: aplica el modo oscuro y el tamaño
// de letra que la persona eligió, para que la página no parpadee.
// Las mismas claves las escribe el control de accesibilidad de la web.
(function () {
  var root = document.documentElement;
  var dark = null;
  var zoom = null;
  try {
    dark = localStorage.getItem('prefers-dark');
    zoom = localStorage.getItem('ui-zoom');
  } catch { /* almacenamiento no disponible */ }

  var wantsDark = dark === '1' ||
    (dark !== '0' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  if (wantsDark) root.classList.add('dark');

  var size = Number(zoom);
  if (zoom !== null && size >= 80 && size <= 200) root.style.fontSize = size + '%';
})();
