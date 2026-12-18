import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

/**
 * EV-15: «Ya tengo cuenta» enlaza al login real sin contraseña
 * (/acceso). Con sesión de cuenta activa muestra el acceso directo
 * a la evaluación y el cierre de sesión.
 */
export const LOGIN_ROUTE = '/acceso';

export default function LoginLink({ className = '' }: { className?: string }) {
  const { account, legacy, signOut } = useAuth();

  if (account || legacy) {
    return (
      <span className={`inline-flex items-center gap-3 ${className}`}>
        <Link
          to="/games"
          className="font-semibold text-teamworkz-violet dark:text-violet-300 underline focus:outline-none focus:ring-4 focus:ring-violet-300 rounded px-2 py-2 min-h-[44px] inline-flex items-center"
        >
          Continuar mi evaluación
        </Link>
        <button
          type="button"
          onClick={() => void signOut()}
          className="font-semibold underline focus:outline-none focus:ring-4 focus:ring-violet-300 rounded px-2 py-2 min-h-[44px] dark:text-gray-100"
        >
          Cerrar sesión
        </button>
      </span>
    );
  }

  return (
    <Link
      to={LOGIN_ROUTE}
      className={`font-semibold text-teamworkz-violet dark:text-violet-300 underline focus:outline-none focus:ring-4 focus:ring-violet-300 rounded px-2 py-2 min-h-[44px] inline-flex items-center ${className}`}
    >
      Ya tengo cuenta
    </Link>
  );
}
