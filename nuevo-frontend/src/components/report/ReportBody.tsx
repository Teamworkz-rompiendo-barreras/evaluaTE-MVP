import { BreakableText } from '../BreakableText';
import SkillsRadar from './SkillsRadar';
import { Fragment, type ReactNode } from 'react';
import { FileUp } from 'lucide-react';
import { GAME_NAME_MAP } from '../../config/gameNames';
import {
  atsBand,
  bandForSkill,
  cleanReportText,
  evidenceDefinition,
  evidenceSummary,
  evidenceText,
  hasBiasedPhrase,
  isEvidenceSkill,
  normalizeSkillName,
  stripEvidenceScores,
} from '../../utils/evidenceBands';
import { list, toNumber, toText, type AdvancedReport } from './types';

interface ReportBodyProps {
  report: AdvancedReport;
  candidateName: string;
  email: string;
  /** Fecha ISO en la que se generó el informe. */
  generatedAt: string;
  /** Ir a la pantalla de subida para añadir o cambiar el currículum. */
  onAddCv: () => void;
}

/** Texto con **negritas** del informe convertido en <strong>. */
function Rich({ value }: { value: unknown }) {
  const text = toText(value);
  if (!text) return null;
  const parts = text.split(/(\*\*.*?\*\*)/g);
  return (
    <>
      {parts.map((part, index) =>
        part.length > 4 && part.startsWith('**') && part.endsWith('**') ? (
          <strong key={index}>{part.slice(2, -2)}</strong>
        ) : (
          <Fragment key={index}>{part}</Fragment>
        ),
      )}
    </>
  );
}

/** Estrellas llenas y vacías con forma distinta y el valor escrito. */
function Stars({ value }: { value: unknown }) {
  const raw = Math.round(toNumber(value));
  // Sin valoración no se inventa una: se dice que no la hay.
  if (raw < 1) return <span className="text-base text-gray-700">Sin valorar</span>;
  const n = Math.min(5, raw);
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2">
      <span aria-hidden="true" className="text-xl leading-none">
        <span className="text-brand-700">{'★'.repeat(n)}</span>
        <span className="text-gray-600">{'☆'.repeat(5 - n)}</span>
      </span>
      <span className="whitespace-nowrap text-base font-semibold text-gray-900">{n} de 5</span>
    </span>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-titulo`} className="scroll-mt-4 border-t border-gray-200 pt-8">
      <h2 id={`${id}-titulo`} className="mb-4 text-teamworkz-navy">
        {title}
      </h2>
      {children}
    </section>
  );
}

const BOX = 'rounded-lg border border-gray-200 bg-gray-50 p-4';

function gameName(value: unknown): string {
  const raw = toText(value);
  if (!raw) return '';
  const known = GAME_NAME_MAP[raw];
  if (known) return known;
  const spaced = raw.replace(/[_-]+/g, ' ').trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : raw;
}

/** «AÑOS_EXPERIENCIA» → «Años experiencia». */
function sentenceCase(key: string): string {
  const spaced = key.replace(/[_-]+/g, ' ').trim().toLowerCase();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : key;
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('es-ES', { year: 'numeric', month: 'long', day: 'numeric' });
}

const IDENTITY_KEYS = new Set(['nombre', 'nombre completo', 'email', 'correo', 'telefono', 'teléfono', 'whatsapp']);

export default function ReportBody({ report, candidateName, email, generatedAt, onAddCv }: ReportBodyProps) {
  // Limpieza al pintar, también para informes guardados con el formato
  // antiguo: ninguna sección muestra «NN/100» ni frases ya retiradas.
  const scoreBySkill = new Map<string, number>();
  for (const grupo of list(report.perfil_competencias)) {
    for (const comp of list(grupo?.competencias)) {
      const nombre = toText(comp?.nombre);
      if (nombre) scoreBySkill.set(normalizeSkillName(nombre), toNumber(comp?.puntuacion));
    }
  }
  const scoreFor = (nombre: string): number | undefined => scoreBySkill.get(normalizeSkillName(nombre));
  const clean = (value: unknown): string => cleanReportText(toText(value));
  const cleanSkill = (value: unknown, nombre: string): string =>
    cleanReportText(toText(value), nombre, scoreFor(nombre));
  const cleanList = (items: readonly unknown[] | null | undefined): string[] =>
    list(items)
      .map((item) => stripEvidenceScores(toText(item)))
      .filter((item) => item !== '' && !hasBiasedPhrase(item));

  const resumenEvidencia = clean(report.resumen_evidencia) || evidenceSummary(Array.from(scoreBySkill.values()));
  const interpretacion = clean(report.interpretacion_global) || resumenEvidencia;
  const resumen = clean(report.resumen_ejecutivo);

  const personalData: Array<[string, string]> = [['Nombre', candidateName]];
  if (email) personalData.push(['Correo', email]);
  const extra = report.datos_personales;
  if (extra && typeof extra === 'object' && !Array.isArray(extra)) {
    for (const [key, value] of Object.entries(extra)) {
      const label = sentenceCase(key);
      const shown = toText(value);
      if (!shown || IDENTITY_KEYS.has(label.toLowerCase())) continue;
      personalData.push([label, shown]);
    }
  }

  const cv = report.analisis_cv ?? null;
  const cvWithoutText = Boolean(cv?.sin_texto);
  const cvRows: Array<[string, unknown]> = cv
    ? [
        ['Formato', cv.valoraciones?.formato],
        ['Claridad', cv.valoraciones?.claridad],
        ['Coherencia', cv.valoraciones?.coherencia],
        ['Datos clave', cv.valoraciones?.info_clave],
        ['Ortografía', cv.valoraciones?.ortografia],
      ]
    : [];
  const cvStrong = cleanList(cv?.puntos_fuertes);
  const cvImprove = cleanList(cv?.aspectos_mejorar);
  const cvReading = cv ? toText(cv.ats_banda) || atsBand(toNumber(cv.ats_compatibilidad)) : '';
  const cvReadingWhy = cv
    ? clean(cv.ats_explicacion)
        .replace(/\s+(?:del|de un|de)\s+\d+\s*%/g, '')
        .replace(/\d+\s*%/g, '')
        .trim()
    : '';

  const thisWeek = [...cleanList(report.recomendaciones_personalizadas), ...cleanList(report.estrategia_busqueda)];
  const resources: Array<{ nombre: string; tipo: string; texto: string }> = [
    ...list(report.herramientas_recomendadas).map((tool) => ({
      nombre: toText(tool?.nombre),
      tipo: 'Herramienta',
      texto: clean(tool?.para_que_sirve),
    })),
    ...list(report.recursos_adicionales).map((rec) => ({
      nombre: toText(rec?.nombre),
      tipo: toText(rec?.tipo),
      texto: clean(rec?.descripcion),
    })),
  ].filter((item) => item.nombre !== '');
  const activities = list(report.resultados_juegos);
  const plan: Array<[string, string[]]> = [
    ['Primer mes', cleanList(report.plan_accion?.dias_30)],
    ['Segundo mes', cleanList(report.plan_accion?.dias_60)],
    ['Tercer mes', cleanList(report.plan_accion?.dias_90)],
  ];
  const finalMessage = clean(report.mensaje_final);
  const date = formatDate(generatedAt);

  const index: Array<[string, string]> = [
    ...(list(report.en_pocas_palabras).length > 0 ? [['en-pocas-palabras', 'En pocas palabras'] as [string, string]] : []),
    ['resumen', '1. Resumen'],
    ['tus-datos', '2. Tus datos'],
    ['competencias', '3. Tus competencias'],
    ['puntos-fuertes', '4. Tus puntos fuertes'],
    ['reforzar', '5. Qué puedes reforzar'],
    ['curriculum', '6. Tu currículum'],
    ['entornos', '7. Entornos de trabajo que te encajan'],
    ['puestos', '8. Puestos que te pueden encajar'],
    ['plan', '9. Tu plan para 3 meses'],
    ['esta-semana', '10. Qué puedes hacer esta semana'],
    ['recursos', '11. Recursos'],
    ...(activities.length > 0 ? ([['actividades', '12. Detalle por actividad']] as Array<[string, string]>) : []),
    ['como-se-genero', 'Cómo se ha generado este informe'],
  ];

  return (
    <article className="card space-y-8 print:border-0 print:p-0 print:shadow-none">
      <header className="rounded-xl bg-teamworkz-navy p-6 text-center text-white sm:p-10 print:border print:border-gray-300 print:bg-white print:text-black">
        <p className="mb-2 text-base font-semibold">EvalúaTE · Teamworkz</p>
        <h1 tabIndex={-1} className="break-words text-white print:text-black">
          Tu informe de empleabilidad
        </h1>
        <p className="mt-4 break-words text-xl font-bold">{candidateName}</p>
        {date && <p className="mt-1 text-base">{date}</p>}
      </header>

      <nav aria-labelledby="indice-titulo" className="print:hidden">
        <h2 id="indice-titulo" className="mb-3 text-teamworkz-navy">
          Qué hay en este informe
        </h2>
        <ol className="grid list-none gap-x-6 p-0 sm:grid-cols-2">
          {index.map(([id, label]) => (
            <li key={id}>
              <a href={`#${id}`} className="inline-flex min-h-[44px] items-center font-semibold">
                {label}
              </a>
            </li>
          ))}
        </ol>
      </nav>

      {list(report.en_pocas_palabras).length > 0 && (
        <Section id="en-pocas-palabras" title="En pocas palabras">
          <div className="space-y-4 text-lg leading-relaxed text-gray-900">
            {list(report.en_pocas_palabras).map((block, idx) => (
              <div key={idx}>
                <h3 className="mb-1">{toText(block?.titulo)}</h3>
                <ul className="list-disc space-y-1 pl-6">
                  {list(block?.frases).map((line, i) => <li key={i}>{toText(line)}</li>)}
                </ul>
              </div>
            ))}
          </div>
        </Section>
      )}

      <Section id="resumen" title="1. Resumen">
        <div className="space-y-4 text-gray-800">
          {interpretacion && (
            <p>
              <Rich value={interpretacion} />
            </p>
          )}
          {resumen && resumen !== interpretacion && (
            <p>
              <Rich value={resumen} />
            </p>
          )}
          <p className="text-sm text-gray-700">
            Cada competencia se lee por separado. No hay una nota global: son competencias distintas.
          </p>
        </div>
      </Section>

      <Section id="tus-datos" title="2. Tus datos">
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {personalData.map(([label, value]) => (
            <div key={label} className={`${BOX} min-w-0`}>
              <dt className="text-sm font-semibold text-gray-700">{label}</dt>
              <dd className="m-0 text-base text-gray-900"><BreakableText value={String(value)} /></dd>
            </div>
          ))}
        </dl>
      </Section>

      <Section id="competencias" title="3. Tus competencias">
        <p className="mb-4 text-gray-800">
          El nivel observado resume tus respuestas en las 5 situaciones de cada actividad. Describe esas respuestas,
          no a ti como persona.
        </p>
        <SkillsRadar
          skills={list(report.perfil_competencias).flatMap((grupo) =>
            list(grupo?.competencias)
              .filter((comp) => isEvidenceSkill(toText(comp?.nombre)))
              .map((comp) => ({ name: toText(comp?.nombre), score: toNumber(comp?.puntuacion) })),
          )}
        />
        <div className="space-y-6">
          {list(report.perfil_competencias).map((grupo, gIdx) => {
            const categoria = toText(grupo?.categoria);
            return (
              <div key={gIdx}>
                {categoria && <h3 className="mb-3 text-gray-900">{categoria}</h3>}
                <ul className="list-none space-y-3 p-0">
                  {list(grupo?.competencias).map((comp, cIdx) => {
                    const nombre = toText(comp?.nombre);
                    const score = toNumber(comp?.puntuacion);
                    const explanation = isEvidenceSkill(nombre)
                      ? evidenceText(nombre, score)
                      : clean(comp?.explicacion);
                    return (
                      <li key={cIdx} className={BOX}>
                        <p className="mb-1 text-lg font-bold text-gray-900">{nombre}</p>
                        <p className="mb-2 text-base text-gray-800">
                          Nivel observado: <strong>{bandForSkill(score, nombre)}</strong>
                        </p>
                        {explanation && (
                          <p className="text-base text-gray-800">
                            <Rich value={explanation} />
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </div>
      </Section>

      <Section id="puntos-fuertes" title="4. Tus puntos fuertes">
        <ul className="list-none space-y-3 p-0">
          {list(report.fortalezas_principales).map((item, idx) => {
            const nombre = toText(item?.nombre);
            return (
              <li key={idx} className={BOX}>
                <h3 className="mb-1 text-gray-900">{nombre}</h3>
                <p className="text-base text-gray-800">
                  <Rich value={cleanSkill(item?.explicacion_practica, nombre)} />
                </p>
              </li>
            );
          })}
        </ul>
      </Section>

      <Section id="reforzar" title="5. Qué puedes reforzar">
        <ul className="list-none space-y-3 p-0">
          {list(report.areas_mejora).map((item, idx) => {
            const nombre = toText(item?.nombre);
            const why = cleanSkill(item?.porque_afecta, nombre);
            const actions = cleanList(item?.acciones_concretas);
            return (
              <li key={idx} className={BOX}>
                <h3 className="mb-1 text-gray-900">{nombre}</h3>
                {why && (
                  <p className="mb-3 text-base text-gray-800">
                    <Rich value={why} />
                  </p>
                )}
                {actions.length > 0 && (
                  <>
                    <p className="mb-1 text-base font-semibold text-gray-900">Apoyos y próximos pasos</p>
                    <ul className="list-disc space-y-1 pl-6 text-base text-gray-800">
                      {actions.map((action, aIdx) => (
                        <li key={aIdx}>
                          <Rich value={action} />
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      </Section>

      <Section id="curriculum" title="6. Tu currículum">
        {!cv ? (
          <div className="alert alert-info">
            <p className="mb-3">
              Este informe se ha preparado sin tu currículum (CV). Si lo añades, lo analizamos y actualizamos tu
              informe.
            </p>
            <button type="button" className="btn btn-secondary print:hidden" onClick={onAddCv}>
              <FileUp aria-hidden="true" size={20} />
              Añadir mi CV
            </button>
          </div>
        ) : cvWithoutText ? (
          <div className="alert alert-warn">
            <p className="mb-3">
              <Rich
                value={
                  clean(cv.resumen) ||
                  'No hemos podido leer el texto de tu CV. Suele pasar cuando el PDF es una imagen o un escaneado.'
                }
              />
            </p>
            <button type="button" className="btn btn-secondary print:hidden" onClick={onAddCv}>
              <FileUp aria-hidden="true" size={20} />
              Subir otro CV
            </button>
          </div>
        ) : (
          <div className="space-y-6">
            {clean(cv.resumen) && (
              <p className="text-gray-800">
                <Rich value={clean(cv.resumen)} />
              </p>
            )}

            <div>
              <h3 className="mb-2 text-gray-900">Valoración de tu CV</h3>
              <p className="mb-3 text-sm text-gray-700">
                De 1 a 5 estrellas. Es una comprobación automática de tu documento: sirve para saber qué mejorar
                primero, no es una nota oficial.
              </p>
              <ul className="list-none divide-y divide-gray-200 rounded-lg border border-gray-200 p-0">
                {cvRows.map(([label, value]) => (
                  <li key={label} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3">
                    <span className="text-base font-semibold text-gray-900">{label}</span>
                    <Stars value={value} />
                  </li>
                ))}
              </ul>
            </div>

            <div className={BOX}>
              <h3 className="mb-1 text-gray-900">Lectura automática de tu CV</h3>
              <p className="mb-2 text-lg font-bold text-brand-700">{cvReading}</p>
              <p className="text-sm text-gray-700">
                Algunas empresas usan programas que leen los CV antes que una persona. Esto estima lo fácil que
                les resulta leer el tuyo. Es orientativo: cada empresa usa criterios distintos.
              </p>
              {cvReadingWhy && (
                <p className="mt-2 text-base text-gray-800">
                  <Rich value={cvReadingWhy} />
                </p>
              )}
            </div>

            {(
              [
                ['Experiencia', cv.experiencia],
                ['Formación', cv.formacion],
                ['Idiomas', cv.idiomas],
                ['Herramientas y programas', cv.software],
              ] as const
            ).map(([label, items]) =>
              list(items).length > 0 ? (
                <div key={label}>
                  <h3 className="mb-2 text-gray-900">{label}</h3>
                  <ul className="list-disc space-y-1 pl-6 text-base text-gray-800">
                    {list(items).map((item, idx) => (
                      <li key={idx}>{toText(item)}</li>
                    ))}
                  </ul>
                </div>
              ) : null,
            )}

            {cvStrong.length > 0 && (
              <div>
                <h3 className="mb-2 text-gray-900">Lo que ya funciona</h3>
                <ul className="list-disc space-y-1 pl-6 text-base text-gray-800">
                  {cvStrong.map((item, idx) => (
                    <li key={idx}>
                      <Rich value={item} />
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {cvImprove.length > 0 && (
              <div>
                <h3 className="mb-2 text-gray-900">Qué puedes mejorar</h3>
                <ul className="list-disc space-y-1 pl-6 text-base text-gray-800">
                  {cvImprove.map((item, idx) => (
                    <li key={idx}>
                      <Rich value={item} />
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </Section>

      <Section id="entornos" title="7. Entornos de trabajo que te encajan">
        <ul className="list-disc space-y-2 pl-6 text-base text-gray-800">
          {cleanList(report.entornos_ideales).map((item, idx) => (
            <li key={idx}>
              <Rich value={cleanReportText(item)} />
            </li>
          ))}
        </ul>
      </Section>

      <Section id="puestos" title="8. Puestos que te pueden encajar">
        <ul className="list-none space-y-3 p-0">
          {list(report.roles_recomendados).map((rol, idx) => {
            const details = [
              toText(rol?.nivel) ? `Nivel: ${toText(rol?.nivel)}` : '',
              toText(rol?.modalidad) ? `Modalidad: ${toText(rol?.modalidad)}` : '',
            ].filter(Boolean);
            const why = clean(rol?.por_que_encaja);
            return (
              <li key={idx} className={BOX}>
                <h3 className="mb-1 text-gray-900">{toText(rol?.titulo)}</h3>
                {details.length > 0 && <p className="mb-2 text-sm text-gray-700">{details.join(' · ')}</p>}
                {why && (
                  <p className="mb-2 text-base text-gray-800">
                    <strong>Por qué encaja.</strong> <Rich value={why} />
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </Section>

      <Section id="plan" title="9. Tu plan para 3 meses">
        <div className="space-y-4">
          {plan.map(([title, steps]) =>
            steps.length > 0 ? (
              <div key={title} className={BOX}>
                <h3 className="mb-2 text-gray-900">{title}</h3>
                <ul className="list-disc space-y-1 pl-6 text-base text-gray-800">
                  {steps.map((step, idx) => (
                    <li key={idx}>
                      <Rich value={cleanReportText(step)} />
                    </li>
                  ))}
                </ul>
              </div>
            ) : null,
          )}
        </div>
      </Section>

      <Section id="esta-semana" title="10. Qué puedes hacer esta semana">
        <ul className="list-disc space-y-2 pl-6 text-base text-gray-800">
          {thisWeek.map((item, idx) => (
            <li key={idx}>
              <Rich value={cleanReportText(item)} />
            </li>
          ))}
        </ul>
      </Section>

      <Section id="recursos" title="11. Recursos">
        <ul className="list-none space-y-3 p-0">
          {resources.map((item, idx) => (
            <li key={idx} className={BOX}>
              <p className="mb-1 text-base font-bold text-gray-900">
                {item.nombre}
                {item.tipo && <span className="font-normal text-gray-700"> · {item.tipo}</span>}
              </p>
              {item.texto && (
                <p className="text-base text-gray-800">
                  <Rich value={item.texto} />
                </p>
              )}
            </li>
          ))}
        </ul>
      </Section>

      {activities.length > 0 && (
        <Section id="actividades" title="12. Detalle por actividad">
          <ul className="list-none space-y-3 p-0">
            {activities.map((juego, idx) => {
              const nombre = gameName(juego?.juego);
              const score = scoreFor(nombre);
              const observed = evidenceDefinition(nombre) || clean(juego?.que_mide);
              const meaning =
                isEvidenceSkill(nombre) && score !== undefined
                  ? `${bandForSkill(score, nombre)} en las situaciones de esta competencia. ${evidenceText(nombre, score)}`
                  : clean(juego?.interpretacion);
              const interview = cleanSkill(juego?.aplicacion_entrevista, nombre);
              return (
                <li key={idx} className={BOX}>
                  <h3 className="mb-2 text-gray-900">{nombre}</h3>
                  {observed && (
                    <p className="mb-2 text-base text-gray-800">
                      <strong>Qué se observa.</strong> <Rich value={observed} />
                    </p>
                  )}
                  {meaning && (
                    <p className="mb-2 text-base text-gray-800">
                      <strong>Qué significa.</strong> <Rich value={meaning} />
                    </p>
                  )}
                  {interview && (
                    <p className="text-base text-gray-800">
                      <strong>Cómo contarlo en una entrevista.</strong> <Rich value={interview} />
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </Section>
      )}

      {finalMessage && (
        <Section id="para-terminar" title="Para terminar">
          <p className="text-lg text-gray-800">
            <Rich value={finalMessage} />
          </p>
        </Section>
      )}

      <Section id="como-se-genero" title="Cómo se ha generado este informe">
        <div className="space-y-3 text-base text-gray-800">
          <p>
            Este informe se ha generado de forma automática a partir de tus respuestas en las actividades
            {cv && !cvWithoutText ? ' y de tu CV' : ''}
            {', con reglas fijas de redacción (sin inteligencia artificial generativa)'}
            .
          </p>
          <p>
            Es una orientación para tu búsqueda de empleo. No es una prueba médica ni psicológica, no predice
            si conseguirás un trabajo y ninguna empresa decide solo con este informe.
          </p>
          <p>
            Si algo no te representa, escríbenos a <a href="mailto:hola@teamworkz.co">hola@teamworkz.co</a> y lo
            revisará una persona. Tu informe es tuyo: compártelo solo con quien tú decidas.
          </p>
        </div>
      </Section>
    </article>
  );
}
