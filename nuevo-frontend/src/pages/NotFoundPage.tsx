import React from 'react';
import { Link } from 'react-router-dom';
import { usePageTitle } from '../hooks/usePageTitle';

/** Dirección que no existe: se explica y se ofrecen salidas claras. */
const NotFoundPage: React.FC = () => {
  usePageTitle('Página no encontrada · EvaluaTE');
  return (
    <main className="min-h-screen flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-white dark:bg-gray-800 rounded-lg shadow-md p-8 text-center">
        <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100 mb-3">
          No encontramos esta página
        </h1>
        <p className="text-gray-700 dark:text-gray-200 mb-6">
          La dirección no existe o ha cambiado. Tu evaluación no se ha perdido.
        </p>
        <ul className="space-y-3 list-none p-0">
          <li>
            <Link
              to="/"
              className="block bg-blue-700 hover:bg-blue-800 text-white font-semibold py-3 px-4 rounded min-h-[44px] no-underline focus:outline-none focus:ring-4 focus:ring-blue-300"
            >
              Ir al inicio
            </Link>
          </li>
          <li>
            <Link
              to="/acceso"
              className="block border-2 border-blue-700 text-blue-800 dark:text-blue-100 dark:border-blue-300 font-semibold py-3 px-4 rounded min-h-[44px] no-underline focus:outline-none focus:ring-4 focus:ring-blue-300"
            >
              Continuar mi evaluación
            </Link>
          </li>
        </ul>
        <p className="text-sm text-gray-700 dark:text-gray-300 mt-6">
          ¿Necesitas ayuda? Escríbenos a{' '}
          <a href="mailto:hola@teamworkz.co" className="font-semibold">hola@teamworkz.co</a>
        </p>
      </div>
    </main>
  );
};

export default NotFoundPage;
