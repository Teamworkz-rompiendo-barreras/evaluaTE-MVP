import { Link } from 'react-router-dom';
import { usePageTitle } from '../hooks/usePageTitle';

/**
 * Declaración de accesibilidad. Dice lo que se ha comprobado y lo que
 * no: si cambia el estado real de la aplicación, este texto cambia en
 * el mismo cambio.
 */
export default function AccesibilidadPage() {
  usePageTitle('Accesibilidad · EvalúaTE');
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8">
      <h1 className="mb-2">Accesibilidad</h1>
      <p className="mb-8 text-gray-700">Última revisión: 23 de diciembre de 2026</p>

      <div className="space-y-8">
        <section aria-labelledby="acc-compromiso" className="space-y-3">
          <h2 id="acc-compromiso">Nuestro compromiso</h2>
          <p>
            Queremos que cualquier persona pueda usar EvalúaTE, también si usa lector de pantalla,
            solo teclado, letra grande o necesita más tiempo para leer.
          </p>
          <p>
            Trabajamos para cumplir las pautas WCAG 2.2 en su nivel AA, las que recoge la norma europea EN 301 549. Hoy la aplicación las
            cumple en parte. Abajo explicamos qué hemos comprobado y qué falta.
          </p>
        </section>

        <section aria-labelledby="acc-ayudas" className="space-y-3">
          <h2 id="acc-ayudas">Ayudas que tienes disponibles</h2>
          <ul className="list-disc space-y-2 pl-6">
            <li>No hay reloj. Puedes parar y volver cuando quieras.</li>
            <li>Arriba, en todas las pantallas, el botón «Aa» cambia el tamaño del texto.</li>
            <li>A su lado, el botón de la luna activa el modo oscuro. Cuando está activo, el botón muestra un sol.</li>
            <li>El botón del altavoz activa la lectura en voz alta: lee cada pantalla al llegar y puedes volver a oírla o pararla. En las actividades también puedes escuchar cada opción por separado.</li>
            <li>Todo se puede usar solo con el teclado. El primer enlace de cada pantalla salta al contenido.</li>
            <li>Puedes cambiar tu respuesta antes de guardarla.</li>
            <li>La aplicación respeta el ajuste de «reducir movimiento» de tu dispositivo.</li>
          </ul>
        </section>

        <section aria-labelledby="acc-comprobado" className="space-y-3">
          <h2 id="acc-comprobado">Qué hemos comprobado</h2>
          <ul className="list-disc space-y-2 pl-6">
            <li>Cada cambio de la aplicación pasa un análisis automático de accesibilidad en todas las pantallas, en modo claro y oscuro.</li>
            <li>El contraste del texto, los nombres de los botones y las etiquetas de los formularios.</li>
            <li>El recorrido completo con teclado, con el foco siempre visible.</li>
            <li>Que la aplicación se ve completa en una pantalla de móvil y con el texto ampliado al doble.</li>
          </ul>
        </section>

        <section aria-labelledby="acc-falta" className="space-y-3">
          <h2 id="acc-falta">Qué falta o no es accesible todavía</h2>
          <ul className="list-disc space-y-2 pl-6">
            <li>El informe en PDF lleva etiquetas para lectores de pantalla, y pasa la comprobación automática PDF/UA (veraPDF), pero todavía no se ha probado con un lector de pantalla. Si el PDF te da problemas, usa el informe que ves en la página.</li>
            <li>Todavía no hemos hecho una revisión completa con lectores de pantalla ni con personas usuarias.</li>
            <li>El informe y la política de privacidad empiezan con un resumen escrito en frases cortas. Ni ese resumen ni las actividades han pasado una validación de lectura fácil.</li>
            <li>La lectura en voz alta usa la voz de tu dispositivo. En algunos dispositivos no está disponible.</li>
          </ul>
        </section>

        <section aria-labelledby="acc-contacto" className="space-y-3">
          <h2 id="acc-contacto">Cuéntanos si algo no funciona</h2>
          <p>
            Si encuentras una barrera o necesitas el contenido en otro formato, escríbenos a{' '}
            <a href="mailto:hola@teamworkz.co">hola@teamworkz.co</a>. Dinos en qué pantalla estabas
            y qué ayuda técnica usas. Te responderemos y lo arreglaremos. Si no quedas conforme con la respuesta, puedes acudir a la oficina de consumo de tu ayuntamiento o de tu comunidad autónoma.
          </p>
        </section>
      </div>

      <p className="mt-10"><Link to="/">Volver al inicio</Link></p>
    </div>
  );
}
