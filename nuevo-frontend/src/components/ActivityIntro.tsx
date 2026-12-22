import { useState } from 'react';

interface ActivityIntroProps {
  activityTitle: string;
  activityNumber: number;
  totalActivities: number;
  totalScenes: number;
  /** La actividad empieza con su propia escena de práctica: la intro
   * no muestra el ejemplo genérico (sería otro ejemplo distinto). */
  hasPracticeScene?: boolean;
  onStart: () => void;
  onPause: () => void;
}

/**
 * EV-06: pantalla previa a cada actividad.
 * Explica qué va a pasar, incluye un ejemplo no puntuado y deja claro
 * que no hay temporizadores, que se puede pausar y que la respuesta
 * puede cambiarse antes de guardarla (y también después).
 */
export default function ActivityIntro({
  activityTitle,
  activityNumber,
  totalActivities,
  totalScenes,
  hasPracticeScene = false,
  onStart,
  onPause,
}: ActivityIntroProps) {
  const [exampleChoice, setExampleChoice] = useState('');

  return (
    <div className="bg-white dark:bg-slate-800 rounded-lg shadow-lg p-6 sm:p-8">
      <p className="text-sm font-semibold text-blue-800 dark:text-blue-200 mb-1">
        Actividad {activityNumber} de {totalActivities}
      </p>
      <h2 className="text-2xl font-bold dark:text-gray-100 mb-3">{activityTitle}</h2>

      <div className="space-y-3 text-gray-700 dark:text-gray-200 mb-6">
        <p>
          {hasPracticeScene ? (
            <>Primero verás <strong>un ejemplo de práctica que no puntúa</strong> y después{' '}
            <strong>{totalScenes} situaciones breves</strong> de trabajo. En cada una,
            elige la opción que mejor se parezca a lo que harías tú.</>
          ) : (
            <>Te presentaremos <strong>{totalScenes} situaciones breves</strong> de trabajo. En cada una,
            elige la opción que mejor se parezca a lo que harías tú.</>
          )}
        </p>
        <ul className="list-disc list-inside space-y-1">
          <li>No hay respuestas incorrectas ni temporizadores.</li>
          <li>Todas las actividades juntas llevan entre 15 y 30 minutos.</li>
          <li>Puedes pausar y volver cuando quieras: tu progreso se guarda en este dispositivo.</li>
          <li>Puedes cambiar tu respuesta antes de guardarla, y también volver atrás después.</li>
        </ul>
        <p className="text-sm text-gray-600 dark:text-gray-300">
          Gratis para ti: tu evaluación y tu informe no tienen coste.
        </p>
      </div>

      {!hasPracticeScene && (
      <div className="border border-dashed border-gray-400 dark:border-gray-500 rounded-lg p-4 mb-6">
        <h3 className="font-semibold dark:text-gray-100 mb-2">Ejemplo (no cuenta para tu informe)</h3>
        <fieldset>
          <legend className="text-gray-700 dark:text-gray-200 mb-3">
            Tu equipo cambia la hora de una reunión y te avisa con poco margen. ¿Qué harías?
          </legend>
          <div className="space-y-2">
            {[
              { id: 'ej-1', text: 'Confirmo si puedo asistir y, si no, propongo otra hora.' },
              { id: 'ej-2', text: 'No digo nada y espero a ver qué pasa.' },
              { id: 'ej-3', text: 'Pido que me lo expliquen por escrito para organizarme.' },
            ].map((opt) => (
              <label key={opt.id} htmlFor={opt.id} className="flex items-center gap-3 p-3 border border-gray-300 dark:border-gray-600 rounded cursor-pointer min-h-[44px] hover:bg-gray-50 dark:hover:bg-slate-700">
                <input
                  id={opt.id}
                  type="radio"
                  name="ejemplo"
                  value={opt.id}
                  checked={exampleChoice === opt.id}
                  onChange={() => setExampleChoice(opt.id)}
                  className="w-6 h-6 min-w-6 shrink-0 text-blue-700 focus:ring-4 focus:ring-blue-300"
                />
                <span className="dark:text-gray-100">{opt.text}</span>
              </label>
            ))}
          </div>
        </fieldset>
        {exampleChoice && (
          <p role="status" className="mt-3 text-sm text-emerald-800 dark:text-emerald-200">
            Así de fácil. Esto era solo un ejemplo: no se guarda ni puntúa.
          </p>
        )}
      </div>
      )}

      <div className="flex flex-col sm:flex-row gap-3">
        <button
          type="button"
          onClick={onStart}
          className="bg-blue-700 hover:bg-blue-800 text-white font-semibold py-3 px-8 rounded-lg focus:outline-none focus:ring-4 focus:ring-blue-300 min-h-[44px]"
        >
          Empezar la actividad
        </button>
        <button
          type="button"
          onClick={onPause}
          className="border border-gray-300 dark:border-gray-500 font-semibold py-3 px-6 rounded-lg focus:outline-none focus:ring-4 focus:ring-blue-300 dark:text-gray-100 min-h-[44px]"
        >
          Pausar y volver luego
        </button>
      </div>
    </div>
  );
}
