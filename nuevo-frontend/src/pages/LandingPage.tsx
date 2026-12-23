import { Link } from 'react-router-dom';
import { getStoredToken, getTokenInfo } from '../utils/session';
import { usePageTitle } from '../hooks/usePageTitle';

const STEPS = [
  {
    title: 'Cuéntanos qué buscas',
    text: 'Dos pasos cortos: tu correo y el trabajo que te gustaría.',
  },
  {
    title: 'Haz las actividades',
    text: 'Son 10 actividades con situaciones reales de trabajo. Eliges qué harías tú. Sin reloj y con las pausas que quieras. En total, entre 30 y 45 minutos.',
  },
  {
    title: 'Lee tu informe',
    text: 'Tus fortalezas, lo que puedes reforzar y pasos concretos para tu búsqueda. Lo puedes descargar en PDF.',
  },
];

/** Portada: qué es EvalúaTE, cuánto se tarda y por dónde se empieza. */
export default function LandingPage() {
  usePageTitle('EvalúaTE · Descubre tus fortalezas para trabajar · Teamworkz');
  const token = getTokenInfo(getStoredToken());
  const signedIn = Boolean(token && !token.expired);

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:py-12">
      <h1 className="mb-4">Descubre tus fortalezas para trabajar, a tu ritmo</h1>
      <p className="mb-4 text-lg">
        EvalúaTE es la evaluación de Teamworkz para personas que buscan empleo. Respondes a
        situaciones reales de trabajo y recibes un informe claro con tus fortalezas y consejos
        prácticos.
      </p>
      <p className="mb-6 font-semibold">Es gratis para ti.</p>

      <div className="mb-12 flex flex-col gap-3 sm:flex-row">
        {signedIn ? (
          <Link to="/games" className="btn btn-primary">Seguir con mi evaluación</Link>
        ) : (
          <>
            <Link to="/register/contact" className="btn btn-primary">Empezar mi evaluación</Link>
            <Link to="/acceso" className="btn btn-secondary">Ya tengo cuenta. Entrar</Link>
          </>
        )}
      </div>

      <section aria-labelledby="como-funciona" className="mb-12">
        <h2 id="como-funciona" className="mb-4">Cómo funciona</h2>
        <ol className="space-y-4">
          {STEPS.map((step, index) => (
            <li key={step.title} className="card flex gap-4">
              <span
                aria-hidden="true"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-600 font-heading text-lg font-bold text-white"
              >
                {index + 1}
              </span>
              <div>
                <h3 className="mb-1">
                  <span className="sr-only">Paso {index + 1}. </span>
                  {step.title}
                </h3>
                <p>{step.text}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="tus-datos">
        <h2 id="tus-datos" className="mb-4">Tus datos</h2>
        <ul className="mb-4 list-disc space-y-2 pl-6">
          <li>Pedimos solo lo necesario para tu evaluación y tu informe.</li>
          <li>El informe sale de tus respuestas, con reglas fijas que te explicamos en él.</li>
          <li>Puedes borrar todos tus datos cuando quieras.</li>
          <li>No compartimos nada con empresas sin tu permiso.</li>
        </ul>
        <p><Link to="/privacidad">Leer la política de privacidad</Link></p>
      </section>
    </div>
  );
}
