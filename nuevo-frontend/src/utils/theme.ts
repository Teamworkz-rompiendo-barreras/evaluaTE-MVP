// El tema sigue al sistema operativo. theme-init.js lo aplica antes de
// pintar; esto lo reaplica al arrancar la aplicación para que una copia
// antigua en caché de ese script (o una preferencia guardada de cuando
// había botón de modo oscuro) nunca deje la web en oscuro con el
// sistema en claro, ni al revés.
export function applySystemTheme(): void {
  try {
    localStorage.removeItem('prefers-dark');
    localStorage.removeItem('ui-zoom');
  } catch { /* almacenamiento no disponible */ }
  document.documentElement.style.fontSize = '';

  if (!window.matchMedia) return;
  const query = window.matchMedia('(prefers-color-scheme: dark)');
  const apply = () => {
    document.documentElement.classList.toggle('dark', query.matches);
  };
  apply();
  if (query.addEventListener) query.addEventListener('change', apply);
  else if (query.addListener) query.addListener(apply);
}
