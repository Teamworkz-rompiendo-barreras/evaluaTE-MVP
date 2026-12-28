import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { usePageTitle } from '../hooks/usePageTitle';

const MAIL = <a href="mailto:hola@teamworkz.co">hola@teamworkz.co</a>;

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-titulo`} className="scroll-mt-4 space-y-3">
      <h2 id={`${id}-titulo`}>{title}</h2>
      {children}
    </section>
  );
}

const LIST = 'list-disc space-y-2 pl-6';

export default function PrivacidadPage() {
  usePageTitle('Política de privacidad · EvalúaTE');
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8">
      <h1 className="mb-2">Política de privacidad</h1>
      <p className="mb-8 text-gray-700">Última actualización: 23 de diciembre de 2026</p>

      <div className="space-y-8">
        <Section id="facil" title="Lo importante, en pocas palabras">
          <ul className={LIST}>
            <li>Guardamos lo que nos das para hacer tu evaluación y tu informe.</li>
            <li>No vendemos tus datos.</li>
            <li>Contar si tienes una discapacidad es voluntario.</li>
            <li>Puedes borrar tus datos con el botón «Borrar todos mis datos».</li>
            <li>Si no entras en 2 años, borramos tu cuenta.</li>
            <li>Si tienes dudas, escribe a {MAIL}.</li>
          </ul>
        </Section>

        <Section id="responsable" title="1. Quién es el responsable">
          <p>
            <strong>Teamworkz - Rompiendo Barreras</strong><br />
            Aplicación web para conocer tus fortalezas para el empleo
          </p>
          <p>
            Responsable: Esther Pérez Ribada<br />
            NIF: 10087658L<br />
            Domicilio: 24516, León (España)<br />
            Contacto: {MAIL}
          </p>
        </Section>

        <Section id="datos" title="2. Qué datos personales tratamos">
          <p>Tratamos solo los datos que tú nos das al usar la aplicación.</p>
          <ul className={LIST}>
            <li><strong>Nombre y apellidos</strong>, para personalizar tu evaluación y tu informe.</li>
            <li><strong>Correo electrónico</strong>, para enviarte tu código de acceso y ayudarte a volver a tu evaluación.</li>
            <li><strong>Código de recuperación.</strong> Guardamos solo una versión cifrada del código que tú guardas, nunca el código en claro.</li>
            <li><strong>Respuestas a las actividades</strong>, para conocer tus fortalezas para el trabajo.</li>
            <li><strong>Resultados de la evaluación</strong>, para generar tu informe.</li>
            <li><strong>Tu currículum (CV) en PDF</strong>, si decides subirlo, para analizarlo y darte recomendaciones. Se guarda en tu cuenta y en este navegador hasta que lo borres.</li>
            <li><strong>Preferencias de trabajo</strong>: tipo de puesto, modalidad y disponibilidad que nos indiques.</li>
            <li><strong>Discapacidad, neurodivergencia y adaptaciones que necesitas</strong>, solo si decides contárnoslo. Son datos de salud y los tratamos únicamente con tu consentimiento expreso, que puedes retirar cuando quieras.</li>
            <li><strong>Valoración del informe</strong>, si la envías. La lee el equipo de Teamworkz sin tu nombre ni tu correo.</li>
            <li><strong>Datos técnicos.</strong> Tu dirección IP, que guardamos junto a cada código de acceso que pides para limitar los intentos.</li>
          </ul>
        </Section>

        <Section id="finalidad" title="3. Para qué usamos tus datos">
          <p>Usamos tus datos personales exclusivamente para lo siguiente.</p>
          <ul className={LIST}>
            <li>Darte una evaluación personalizada de tus fortalezas para el trabajo.</li>
            <li>Generar un informe de empleabilidad adaptado a tu perfil.</li>
            <li>Mejorar el funcionamiento de la aplicación.</li>
            <li>Responder a las consultas o solicitudes que nos hagas.</li>
          </ul>
          <p>
            No envíes datos de salud, discapacidad, tu currículum ni tus resultados por correo. Escríbenos
            a {MAIL} y te ayudaremos sin pedirte esa información.
          </p>
        </Section>

        <Section id="base-legal" title="4. Base legal">
          <p>El tratamiento de tus datos se basa en lo siguiente.</p>
          <ul className={LIST}>
            <li><strong>Consentimiento explícito</strong>, que nos das al marcar la casilla correspondiente.</li>
            <li><strong>Interés legítimo</strong>, para mejorar nuestros servicios.</li>
            <li><strong>Cumplimiento de obligaciones legales</strong>, cuando sea necesario por ley.</li>
          </ul>
        </Section>

        <Section id="conservacion" title="5. Cuánto tiempo los guardamos">
          <p>
            Guardamos tus datos mientras usas EvalúaTE o hasta que los borres. Si pasan 2 años sin
            que entres ni guardes nada, borramos tu cuenta y todo lo que contiene. El borrado es
            automático.
          </p>
        </Section>

        <Section id="terceros" title="6. Con quién se comparten">
          <p>
            <strong>No vendemos, alquilamos ni compartimos tus datos personales con terceros</strong>,
            salvo en estos casos.
          </p>
          <ul className={LIST}>
            <li>Cuando sea necesario para prestar el servicio que pides.</li>
            <li>Cuando lo exija la ley o una autoridad competente.</li>
            <li>Con los proveedores que nos ayudan a operar la aplicación, con contrato de encargo de tratamiento: alojamiento web, base de datos y envío de correo.</li>
            <li>Con Sentry, el servicio de registro de errores, solo si aceptas el aviso de cookies. Recibe los datos técnicos del fallo, sin tus respuestas, tu CV ni tu informe.</li>
          </ul>
          <p>
            Tu informe se genera con reglas fijas, sin inteligencia artificial generativa. Tu CV y
            tus respuestas no se envían a ningún proveedor de modelos de inteligencia artificial.
          </p>
        </Section>

        <Section id="seguridad" title="7. Seguridad">
          <p>Aplicamos medidas técnicas y organizativas para proteger tus datos personales frente a lo siguiente.</p>
          <ul className={LIST}>
            <li>Acceso no autorizado o alteración.</li>
            <li>Divulgación accidental o ilícita.</li>
            <li>Destrucción o pérdida accidental.</li>
          </ul>
        </Section>

        <Section id="derechos" title="8. Tus derechos">
          <p>Tienes derecho a lo siguiente.</p>
          <ul className={LIST}>
            <li><strong>Acceso.</strong> Saber qué datos tenemos sobre ti.</li>
            <li><strong>Rectificación.</strong> Corregir datos inexactos o incompletos.</li>
            <li><strong>Supresión.</strong> Pedir que eliminemos tus datos. También puedes hacerlo tú con el botón «Borrar todos mis datos», que elimina tu nombre, tu progreso, tu CV y tu informe de este dispositivo y de nuestro servidor. Para borrar también tu correo, escríbenos.</li>
            <li><strong>Portabilidad.</strong> Recibir tus datos en un formato estructurado.</li>
            <li><strong>Limitación.</strong> Restringir el tratamiento de tus datos.</li>
            <li><strong>Oposición.</strong> Oponerte al tratamiento de tus datos.</li>
            <li><strong>Revocación.</strong> Retirar tu consentimiento en cualquier momento.</li>
          </ul>
        </Section>

        <Section id="ejercicio" title="9. Cómo ejercer tus derechos">
          <p>Para ejercer cualquiera de estos derechos, escríbenos a {MAIL}.</p>
        </Section>

        <Section id="cookies" title="10. Cookies y tecnologías similares">
          <p>
            Usamos solo el almacenamiento técnico de tu navegador necesario para que la aplicación
            funcione. Tu sesión, tu progreso, tu CV y tu informe se guardan en este dispositivo
            para que puedas parar y volver. No guardamos ajustes de tamaño de texto, modo oscuro
            ni lectura en voz alta: eso lo ponen tu navegador y tu sistema operativo.
          </p>
          <p>
            No usamos cookies de seguimiento ni de publicidad, y las tipografías se sirven desde
            nuestra propia web. Si aceptas el aviso de cookies, activamos además el registro de
            errores. Puedes borrar todo lo guardado con el botón «Borrar todos mis datos».
          </p>
        </Section>

        <Section id="menores" title="11. Menores de edad">
          <p>
            EvalúaTE está pensada para personas de 16 años o más. Si tienes menos de 16 años, no la
            uses sin el permiso de tu madre, tu padre o tu tutor legal.
          </p>
        </Section>

        <Section id="cambios" title="12. Cambios en esta política">
          <p>
            Podemos modificar esta política de privacidad. Te avisaremos de cualquier cambio en la
            aplicación o por correo. Si sigues usando la aplicación después de los cambios, se
            entiende que aceptas la nueva política.
          </p>
        </Section>

        <Section id="contacto" title="13. Contacto">
          <p>
            Si tienes alguna pregunta sobre esta política o sobre el tratamiento de tus datos,
            escríbenos.
          </p>
          <p>
            <strong>Teamworkz - Rompiendo Barreras</strong><br />
            Correo: {MAIL}
          </p>
        </Section>

        <p className="border-t border-gray-200 pt-6 text-gray-700">
          Esta política de privacidad cumple con el Reglamento General de Protección de Datos (RGPD)
          y la Ley Orgánica de Protección de Datos Personales y garantía de los derechos digitales
          (LOPDGDD).
        </p>
      </div>

      <p className="mt-10"><Link to="/">Volver al inicio</Link></p>
    </div>
  );
}
