import React from 'react';

interface ActivityIntroProps {
  /** De qué trata la actividad (campo `scenario`). */
  scenario: string;
  totalScenes: number;
  /** Explicación completa: solo en la primera actividad. */
  full: boolean;
  /** La página mueve aquí el foco cuando esta pantalla aparece. */
  headingRef: React.RefObject<HTMLHeadingElement>;
  onStart: () => void;
}

/**
 * Pantalla previa a cada actividad. En la primera explica cómo funciona
 * todo; en las demás bastan dos líneas y el botón.
 */
export default function ActivityIntro({
  scenario,
  totalScenes,
  full,
  headingRef,
  onStart,
}: ActivityIntroProps) {
  return (
    <section className="card" aria-labelledby="intro-actividad">
      <h2 id="intro-actividad" ref={headingRef} tabIndex={-1} className="mb-3 text-gray-900">
        {full ? 'Antes de empezar' : 'Nueva actividad'}
      </h2>

      <div className="mb-6 space-y-3 text-gray-700">
        <p>
          Verás <strong>un ejemplo de práctica</strong> (no cuenta) y después{' '}
          <strong>{totalScenes} situaciones</strong> de trabajo. En cada una, elige la opción
          que más se parezca a lo que harías tú.
        </p>
        <p>Trata de esto: {scenario}</p>
        {full && (
          <ul className="list-disc space-y-1 pl-6">
            <li>No hay respuestas incorrectas ni tiempo límite.</li>
            <li>Puedes pausar y seguir otro día: tus respuestas se guardan.</li>
            <li>Puedes cambiar tu elección antes de guardarla y volver a la situación anterior.</li>
            <li>Las 10 actividades juntas llevan entre 30 y 45 minutos.</li>
          </ul>
        )}
      </div>

      <button type="button" onClick={onStart} className="btn btn-primary w-full sm:w-auto">
        Empezar la actividad
      </button>
    </section>
  );
}
