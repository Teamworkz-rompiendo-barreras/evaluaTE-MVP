import { Link } from 'react-router-dom';
import { ArrowRight, Check } from 'lucide-react';
import { GAME_IDS } from '../config/gameNames';
import { getStoredToken, getTokenInfo } from '../utils/session';
import { usePageTitle } from '../hooks/usePageTitle';
import { useReveal } from '../hooks/useReveal';

const FACTS = ['Gratis para ti', 'Entre 30 y 45 minutos', 'Sin reloj y con pausas', 'Informe en PDF'];

const STEPS = [
  {
    title: 'Cuéntanos qué buscas',
    text: 'Dos pasos cortos: tu correo y el trabajo que te gustaría.',
  },
  {
    title: 'Haz las actividades',
    text: `Son ${GAME_IDS.length} actividades con situaciones reales de trabajo. Eliges qué harías tú. Puedes parar cuando quieras y seguir otro día.`,
  },
  {
    title: 'Lee tu informe',
    text: 'Tus fortalezas, lo que puedes reforzar y pasos concretos para tu búsqueda de empleo.',
  },
];

const DATA_PROMISES = [
  'Pedimos solo lo necesario para tu evaluación y tu informe.',
  'El informe sale de tus respuestas, con reglas fijas que te explicamos en él.',
  'Puedes borrar todos tus datos cuando quieras.',
  'No compartimos nada con empresas sin tu permiso.',
];

/** Portada: qué es EvalúaTE, cuánto se tarda y por dónde se empieza. */
export default function LandingPage() {
  usePageTitle('EvalúaTE · Descubre tus fortalezas para trabajar · Teamworkz');
  const token = getTokenInfo(getStoredToken());
  const signedIn = Boolean(token && !token.expired);
  const revealRef = useReveal<HTMLDivElement>();

  return (
    <div ref={revealRef}>
      <section className="hero px-4 py-12 sm:py-20">
        <div className="mx-auto w-full max-w-3xl text-center">
          <p className="kicker">La evaluación de empleo de Teamworkz</p>
          <h1 className="mb-5">
            Descubre tus <span className="mark">fortalezas</span> para trabajar, a tu ritmo
          </h1>
          <p className="mx-auto mb-8 max-w-2xl text-lg text-gray-800">
            Respondes a situaciones reales de trabajo y recibes un informe claro con tus fortalezas
            y consejos prácticos para buscar empleo.
          </p>

          <div className="mb-8 flex flex-col justify-center gap-3 sm:flex-row">
            {signedIn ? (
              <Link to="/games" className="btn btn-primary">
                Seguir con mi evaluación
                <ArrowRight aria-hidden="true" size={20} />
              </Link>
            ) : (
              <>
                <Link to="/register/contact" className="btn btn-primary">
                  Empezar mi evaluación
                  <ArrowRight aria-hidden="true" size={20} />
                </Link>
                <Link to="/acceso" className="btn btn-secondary">Ya tengo cuenta. Entrar</Link>
              </>
            )}
          </div>

          <ul className="mx-auto grid w-fit max-w-full list-none grid-cols-1 gap-2 p-0 min-[30rem]:grid-cols-2">
            {FACTS.map((fact) => (
              <li key={fact} className="chip">
                <Check aria-hidden="true" size={18} className="text-brand-700" />
                {fact}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section aria-labelledby="como-funciona" className="bg-white px-4 py-12 sm:py-16">
        <div className="mx-auto w-full max-w-5xl">
          <h2 id="como-funciona" className="mb-8 text-center">Cómo funciona</h2>
          <ol className="grid list-none grid-cols-1 gap-5 p-0 md:grid-cols-3">
            {STEPS.map((step, index) => (
              <li key={step.title} className="card card-compact reveal" style={{ transitionDelay: `${index * 90}ms` }}>
                <span
                  aria-hidden="true"
                  className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-brand-700 font-heading text-xl font-extrabold text-white"
                >
                  {index + 1}
                </span>
                <h3 className="mb-2">
                  <span className="sr-only">Paso {index + 1}. </span>
                  {step.title}
                </h3>
                <p className="text-gray-800">{step.text}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section aria-labelledby="tus-datos" className="surface-navy px-4 py-12 sm:py-16">
        <div className="mx-auto w-full max-w-3xl">
          <h2 id="tus-datos" className="mb-6">Tus datos son tuyos</h2>
          <ul className="mb-6 list-none space-y-3 p-0 text-lg">
            {DATA_PROMISES.map((promise) => (
              <li key={promise} className="reveal flex items-start gap-3">
                <span
                  aria-hidden="true"
                  className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-teamworkz-yellow text-brand-950"
                >
                  <Check size={18} strokeWidth={3} />
                </span>
                <span className="min-w-0 [overflow-wrap:anywhere]">{promise}</span>
              </li>
            ))}
          </ul>
          <p>
            <Link to="/privacidad" className="font-semibold">Leer la política de privacidad</Link>
          </p>
        </div>
      </section>
    </div>
  );
}
