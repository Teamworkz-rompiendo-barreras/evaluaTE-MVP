import React from 'react';
import { Link } from 'react-router-dom';
import { FileText, ListChecks, ShieldCheck, TimerOff } from 'lucide-react';
import logo from '../assets/Logo_teamworkz.png';
import { usePageTitle } from '../hooks/usePageTitle';
import LoginLink from '../components/LoginLink';

/**
 * EV-08: portada con propuesta de valor y marca Teamworkz.
 * Antes la raíz redirigía directamente al registro sin explicar nada.
 */
const LandingPage: React.FC = () => {
  usePageTitle('EvaluaTE · Descubre tus fortalezas para trabajar · Teamworkz');

  return (
    <div className="min-h-screen bg-neutral-light dark:bg-gray-900 transition-colors">
      <header className="bg-teamworkz-navy text-white">
        <div className="max-w-5xl mx-auto px-4 py-4 flex items-center justify-between gap-4">
          <img src={logo} alt="Teamworkz" className="h-12" />
          <span className="font-bold text-lg">EvaluaTE</span>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 py-10 sm:py-14">
        <div className="max-w-3xl">
          <h1 className="text-teamworkz-navy dark:text-gray-100">
            Descubre tus fortalezas para trabajar, a tu ritmo
          </h1>
          <p className="text-lg text-gray-700 dark:text-gray-200 mb-4">
            EvaluaTE es la evaluación de Teamworkz para personas que buscan empleo. Con 10 actividades
            breves de situaciones reales de trabajo, obtendrás un informe claro con tus fortalezas y
            recomendaciones prácticas para tu búsqueda.
          </p>
          <p className="inline-block bg-teamworkz-yellow text-teamworkz-navy font-bold px-3 py-1 rounded mb-6">
            Gratis para ti: tu evaluación y tu informe no tienen coste
          </p>

          <div className="flex flex-wrap items-center gap-4 mb-10">
            <Link
              to="/register/contact"
              className="bg-teamworkz-violet hover:bg-teamworkz-violet-dark text-white font-bold py-3 px-8 rounded-lg focus:outline-none focus:ring-4 focus:ring-violet-300 min-h-[44px] inline-flex items-center"
            >
              Empezar mi evaluación gratuita
            </Link>
            <LoginLink />
          </div>
        </div>

        <section aria-labelledby="como-funciona" className="mb-12">
          <h2 id="como-funciona" className="text-2xl text-teamworkz-navy dark:text-gray-100">Cómo funciona</h2>
          <ol className="grid sm:grid-cols-3 gap-4 list-none p-0">
            <li className="bg-white dark:bg-slate-800 rounded-lg shadow p-5">
              <ListChecks aria-hidden="true" className="text-teamworkz-violet dark:text-violet-300 mb-2" size={28} />
              <h3 className="text-lg mb-1 dark:text-gray-100">1. Cuéntanos qué buscas</h3>
              <p className="text-gray-700 dark:text-gray-300">Dos pasos cortos: tu correo y tus preferencias laborales.</p>
            </li>
            <li className="bg-white dark:bg-slate-800 rounded-lg shadow p-5">
              <TimerOff aria-hidden="true" className="text-teamworkz-violet dark:text-violet-300 mb-2" size={28} />
              <h3 className="text-lg mb-1 dark:text-gray-100">2. Haz las actividades</h3>
              <p className="text-gray-700 dark:text-gray-300">10 actividades con 6 situaciones cada una. Sin temporizadores, con pausa cuando quieras. En total, entre 30 y 45 minutos.</p>
            </li>
            <li className="bg-white dark:bg-slate-800 rounded-lg shadow p-5">
              <FileText aria-hidden="true" className="text-teamworkz-violet dark:text-violet-300 mb-2" size={28} />
              <h3 className="text-lg mb-1 dark:text-gray-100">3. Recibe tu informe</h3>
              <p className="text-gray-700 dark:text-gray-300">Un informe con tus fortalezas, áreas a reforzar y acciones concretas. Puedes descargarlo en PDF.</p>
            </li>
          </ol>
        </section>

        <section aria-labelledby="privacidad" className="bg-white dark:bg-slate-800 rounded-lg shadow p-6 mb-12">
          <h2 id="privacidad" className="text-2xl text-teamworkz-navy dark:text-gray-100 flex items-center gap-2">
            <ShieldCheck aria-hidden="true" className="text-teamworkz-violet dark:text-violet-300" size={26} />
            Tu privacidad, en claro
          </h2>
          <ul className="list-disc list-inside space-y-1 text-gray-700 dark:text-gray-300">
            <li>Solo pedimos los datos necesarios para tu evaluación y tu informe.</li>
            <li>Tu informe se genera a partir de tus respuestas; te explicamos cómo en el propio informe.</li>
            <li>Puedes borrar tus datos de este dispositivo cuando quieras.</li>
            <li>Nada se comparte con empresas sin tu permiso.</li>
          </ul>
          <p className="mt-3">
            <Link to="/privacidad" className="text-teamworkz-violet dark:text-violet-300 font-semibold underline focus:outline-none focus:ring-4 focus:ring-violet-300 rounded">
              Leer la política de privacidad
            </Link>
          </p>
        </section>
      </main>

      <footer className="bg-teamworkz-navy text-white">
        <div className="max-w-5xl mx-auto px-4 py-6 flex flex-col sm:flex-row gap-3 items-center justify-between">
          <p className="text-sm">Teamworkz · Neurodiversidad e inclusión laboral</p>
          <p className="text-sm">
            <Link to="/privacidad" className="underline font-semibold text-violet-200 hover:text-white focus:outline-none focus:ring-4 focus:ring-violet-300 rounded">Privacidad</Link>
            {' · '}
            <Link to="/accesibilidad" className="underline font-semibold text-violet-200 hover:text-white focus:outline-none focus:ring-4 focus:ring-violet-300 rounded">Accesibilidad</Link>
          </p>
          <p className="text-sm">
            ¿Dudas? Escríbenos a{' '}
            <a href="mailto:hola@teamworkz.co" className="underline font-semibold text-violet-200 hover:text-white focus:outline-none focus:ring-4 focus:ring-violet-300 rounded">
              hola@teamworkz.co
            </a>
          </p>
        </div>
      </footer>
    </div>
  );
};

export default LandingPage;
