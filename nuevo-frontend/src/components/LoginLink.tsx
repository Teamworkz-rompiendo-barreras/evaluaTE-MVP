import { Link } from 'react-router-dom';

/**
 * EV-08: enlace «Ya tengo cuenta».
 *
 * Ester confirmó que existe un login real, pero en este clon no hay
 * ruta ni pantalla de acceso: el router solo define registro,
 * actividades, CV, resultados y privacidad, y AuthContext es una
 * simulación («Login simulado»). Por eso el enlace queda preparado
 * pero desactivado: en cuanto exista la ruta, basta con asignarla a
 * LOGIN_ROUTE para activarlo sin tocar las pantallas.
 */
export const LOGIN_ROUTE: string | null = null;

export default function LoginLink({ className = '' }: { className?: string }) {
  if (LOGIN_ROUTE) {
    return (
      <Link
        to={LOGIN_ROUTE}
        className={`font-semibold text-teamworkz-violet dark:text-violet-300 underline focus:outline-none focus:ring-4 focus:ring-violet-300 rounded px-2 py-2 min-h-[44px] inline-flex items-center ${className}`}
      >
        Ya tengo cuenta
      </Link>
    );
  }

  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <span
        aria-disabled="true"
        title="El acceso con cuenta estará disponible muy pronto"
        className="font-semibold text-gray-400 dark:text-gray-500 underline decoration-dotted px-2 py-2 min-h-[44px] inline-flex items-center cursor-not-allowed"
      >
        Ya tengo cuenta
      </span>
      <span className="text-xs text-gray-500 dark:text-gray-400">(acceso en preparación)</span>
    </span>
  );
}
