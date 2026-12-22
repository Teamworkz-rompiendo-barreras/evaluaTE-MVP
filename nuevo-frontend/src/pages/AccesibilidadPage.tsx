import React from 'react';
import { Link } from 'react-router-dom';
import { usePageTitle } from '../hooks/usePageTitle';

/**
 * Declaración de accesibilidad. Dice lo que se ha comprobado y lo que
 * no: si cambia el estado real de la aplicación, hay que cambiar este
 * texto en el mismo cambio.
 */
const AccesibilidadPage: React.FC = () => {
  usePageTitle('Accesibilidad · EvaluaTE');
  const h2 = 'text-2xl font-semibold text-gray-900 dark:text-gray-100 mb-3';
  const p = 'text-gray-800 dark:text-gray-200 mb-3';
  const ul = 'list-disc pl-6 space-y-2 text-gray-800 dark:text-gray-200';
  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      <main className="max-w-3xl mx-auto p-6">
        <Link to="/" className="inline-block mb-4 font-semibold">← Volver al inicio</Link>
        <h1 className="text-3xl font-bold text-gray-900 dark:text-gray-100 mb-2">Accesibilidad</h1>
        <p className="text-gray-700 dark:text-gray-300 mb-8">Última revisión: 22 de diciembre de 2026</p>

        <div className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-8 space-y-8">
          <section aria-labelledby="acc-compromiso">
            <h2 id="acc-compromiso" className={h2}>Nuestro compromiso</h2>
            <p className={p}>
              Queremos que cualquier persona pueda usar EvalúaTE, también si usa lector de
              pantalla, solo teclado, letra grande o necesita más tiempo para leer.
            </p>
            <p className={p}>
              Trabajamos para cumplir las pautas WCAG 2.2 en su nivel AA. Hoy la aplicación
              las cumple en parte: abajo explicamos qué hemos comprobado y qué falta.
            </p>
          </section>

          <section aria-labelledby="acc-ayudas">
            <h2 id="acc-ayudas" className={h2}>Ayudas que tienes disponibles</h2>
            <ul className={ul}>
              <li>No hay temporizadores. Puedes pausar y volver cuando quieras.</li>
              <li>Puedes cambiar el tamaño del texto con el botón «Aa» de la esquina.</li>
              <li>Puedes activar el modo oscuro con el botón de la luna.</li>
              <li>Puedes escuchar las situaciones y las opciones con el botón del altavoz.</li>
              <li>Las actividades se pueden responder solo con el teclado.</li>
              <li>Puedes cambiar tu respuesta antes de guardarla.</li>
            </ul>
          </section>

          <section aria-labelledby="acc-comprobado">
            <h2 id="acc-comprobado" className={h2}>Qué hemos comprobado</h2>
            <ul className={ul}>
              <li>Cada cambio de la aplicación pasa un análisis automático de accesibilidad en todas las pantallas, en modo claro y oscuro.</li>
              <li>El contraste del texto, los nombres de los botones y las etiquetas de los formularios.</li>
              <li>Que la aplicación se ve completa en una pantalla de móvil.</li>
            </ul>
          </section>

          <section aria-labelledby="acc-falta">
            <h2 id="acc-falta" className={h2}>Qué falta o no es accesible todavía</h2>
            <ul className={ul}>
              <li>El informe en PDF puede no estar preparado para lectores de pantalla. El informe que ves en la página sí lo está: úsalo si el PDF te da problemas.</li>
              <li>Todavía no hemos hecho una revisión completa con lectores de pantalla ni con personas usuarias.</li>
              <li>Los textos de las actividades no han pasado una validación de lectura fácil.</li>
              <li>La lectura en voz alta usa la voz de tu dispositivo. En algunos dispositivos no está disponible.</li>
            </ul>
          </section>

          <section aria-labelledby="acc-contacto">
            <h2 id="acc-contacto" className={h2}>Cuéntanos si algo no funciona</h2>
            <p className={p}>
              Si encuentras una barrera o necesitas el contenido en otro formato, escríbenos a{' '}
              <a href="mailto:hola@teamworkz.co" className="font-semibold">hola@teamworkz.co</a>.
              Dinos en qué pantalla estabas y qué ayuda técnica usas. Te responderemos y lo arreglaremos.
            </p>
          </section>
        </div>
      </main>
    </div>
  );
};

export default AccesibilidadPage;
