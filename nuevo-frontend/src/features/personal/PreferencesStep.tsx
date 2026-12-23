
import { useEffect, useRef, useState } from 'react';
import { useForm, SubmitHandler } from 'react-hook-form'
import { Link, useNavigate } from 'react-router-dom'

// Acciones desde Redux
import { useAppDispatch, useAppSelector } from '../../app/hooks'
import type { RootState } from '../../app/store'
import { hasJobPreferences, savePreferences } from './personalSlice'

import { useAuth } from '../../context/AuthContext'
import { usePageTitle } from '../../hooks/usePageTitle'

// EV-07: las preguntas sensibles se responden con elección explícita
// (sí / no / prefiero no decirlo), nunca con casillas premarcadas.
type SensitiveAnswer = 'si' | 'no' | 'prefiero-no-decirlo' | ''

type PrefData = {
  jobPreferences: string
  workMode: 'remoto' | 'presencial' | 'híbrido' | ''
  availability: 'mañana' | 'tarde' | 'completa' | ''
  startDate: 'inmediata' | '15_días' | '1_mes' | 'más_de_1_mes' | ''
  willingToRelocate: SensitiveAnswer
  hasDisabilityCert: SensitiveAnswer
  needsAccommodations: SensitiveAnswer
  specificNeeds: string
  gdprConsent?: boolean // Campo virtual para control legal
}

const isAnswer = (value: unknown): value is Exclude<SensitiveAnswer, ''> =>
  value === 'si' || value === 'no' || value === 'prefiero-no-decirlo'

/**
 * Lo que la persona ya contestó, para no pedírselo dos veces. El
 * permiso sobre los datos de salud nunca viene marcado: se da cada vez.
 */
function savedAnswers(personal: RootState['personal']): PrefData {
  const saved = personal.jobPreferences
  const prefs = (typeof saved === 'object' && saved !== null ? saved : {}) as Record<string, unknown>
  const areas = Array.isArray(prefs['areas']) ? prefs['areas'] : []
  const needs = Array.isArray(prefs['needs']) ? prefs['needs'] : []
  const answered = hasJobPreferences(saved)
  const answer = (key: string): SensitiveAnswer => (isAnswer(prefs[key]) ? prefs[key] : '')
  return {
    jobPreferences: typeof areas[0] === 'string' ? areas[0] : typeof saved === 'string' ? saved : '',
    // El estado trae valores de fábrica: solo cuentan si ya se guardó el paso.
    workMode: (answered && personal.workMode) || '',
    availability: (answered && personal.availability) || '',
    startDate: (answered && personal.startDate) || '',
    willingToRelocate: answer('relocationAnswer'),
    hasDisabilityCert: answer('disabilityCertAnswer'),
    needsAccommodations: answer('needsAccommodations'),
    specificNeeds: typeof needs[0] === 'string' ? needs[0] : '',
    gdprConsent: false,
  }
}

// Lo escrito y aún sin guardar, para no perderlo al volver al paso 1.
// Solo en memoria: hay datos de salud y no se escriben en el dispositivo.
let draft: { owner: string | undefined; values: PrefData } | null = null

export default function PreferencesStep() {
  usePageTitle('Qué trabajo buscas · Paso 2 de 2 · EvalúaTE')
  const dispatch = useAppDispatch()
  const navigate = useNavigate()
  const current = useAppSelector((state) => state.personal)
  // EV-33: si una subida de progreso falló, se avisa aquí en vez
  // de dejar que la persona descubra al volver que nada se guardó.
  const { saveError, account, syncNow } = useAuth()
  const [saving, setSaving] = useState(false)
  const [localSaveError, setLocalSaveError] = useState(false)

  const submittedRef = useRef(false);

  const {
    register,
    handleSubmit,
    watch,
    reset,
    getValues,
    formState: { errors },
  } = useForm<PrefData>({
    mode: 'onSubmit',
    defaultValues: draft && draft.owner === current.sessionId ? draft.values : savedAnswers(current),
  })

  const ownerRef = useRef<string | undefined>(current.sessionId);
  useEffect(() => () => {
    // El permiso sobre datos de salud no se conserva: se da cada vez.
    draft = submittedRef.current
      ? null
      : { owner: ownerRef.current, values: { ...getValues(), gdprConsent: false } };
  }, [getValues]);

  // Si la sesión pasa a ser de otra cuenta (otra pestaña), el
  // formulario se rehace con las respuestas de esa cuenta.
  useEffect(() => {
    if (current.sessionId !== ownerRef.current) {
      ownerRef.current = current.sessionId;
      reset(savedAnswers(current));
    }
  }, [current, reset]);

  // Lógica de Divulgación Progresiva: Observamos si hay datos de salud
  const watchDisability = watch('hasDisabilityCert');
  const watchNeedsAnswer = watch('needsAccommodations');
  const watchNeeds = watch('specificNeeds');
  // Siempre requerimos consentimiento explícito para categorías especiales (datos de salud)
  const requiresConsent = (watchDisability === 'si' || watchNeedsAnswer === 'si' || Boolean(watchNeeds && watchNeeds.trim().length > 0));

  const onSubmit: SubmitHandler<PrefData> = async (data) => {
    if (submittedRef.current) return;
    
    if (!data.jobPreferences || data.jobPreferences.trim().length < 3) return;
    if (!data.workMode) return;
    if (!data.availability) return;
    if (!data.startDate) return;
    if (!data.willingToRelocate || !data.hasDisabilityCert || !data.needsAccommodations) return;

    const jobPrefObj = {
      areas: [data.jobPreferences],
      desired_roles: [data.jobPreferences],
      desiredRoles: [data.jobPreferences],
      needs: data.needsAccommodations === 'si' && data.specificNeeds ? [data.specificNeeds] : [],
      workMode: data.workMode,
      work_mode: data.workMode,
      availability: data.availability,
      willingToRelocate: data.willingToRelocate === 'si',
      relocationAnswer: data.willingToRelocate,
      hasDisabilityCert: data.hasDisabilityCert === 'si',
      disabilityCertAnswer: data.hasDisabilityCert,
      needsAccommodations: data.needsAccommodations,
    };

    dispatch(savePreferences({
      jobPreferences: jobPrefObj,
      workMode: data.workMode,
      availability: data.availability,
      startDate: data.startDate,
      willingToRelocate: data.willingToRelocate === 'si',
      hasDisabilityCert: data.hasDisabilityCert === 'si',
      gdprConsent: Boolean(data.gdprConsent),
    }));
    
    submittedRef.current = true;
    setLocalSaveError(false);
    // Feedback 2026-12-22: el tipo de trabajo no se guardaba. Antes
    // se avanzaba al instante y la subida iba con debounce: una
    // recarga o una hidratación con el snapshot del paso 1 podía
    // pisar las preferencias. Como en el paso 1, se espera al
    // guardado verificado en el servidor antes de avanzar; si
    // falla, el error se ve aquí con el formulario intacto.
    if (account) {
      setSaving(true);
      const verified = await syncNow(account);
      setSaving(false);
      if (!verified) {
        submittedRef.current = false;
        setLocalSaveError(true);
        return;
      }
    }
    navigate('/games');
  }

  const invalid = (field: keyof PrefData) => Boolean(errors[field]);
  const errorId = (field: keyof PrefData) => (errors[field] ? `${field}-error` : undefined);
  const fieldError = (field: keyof PrefData) =>
    errors[field] ? <p id={`${field}-error`} className="field-error">{errors[field]?.message}</p> : null;

  const select = (
    field: 'workMode' | 'availability' | 'startDate',
    label: string,
    options: Array<[string, string]>,
  ) => (
    <div>
      <label htmlFor={field} className="field-label">{label}</label>
      <select
        id={field}
        {...register(field, { required: 'Elige una opción.' })}
        aria-required="true"
        aria-invalid={invalid(field)}
        aria-describedby={errorId(field)}
      >
        <option value="">Elige una opción</option>
        {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </select>
      {fieldError(field)}
    </div>
  );

  const choice = (
    field: 'willingToRelocate' | 'hasDisabilityCert' | 'needsAccommodations',
    legend: string,
    help: string | null,
    yesLabel = 'Sí',
  ) => (
    <fieldset
      role="radiogroup"
      aria-labelledby={`${field}-legend`}
      aria-required="true"
      aria-invalid={invalid(field)}
      aria-describedby={[help ? `${field}-help` : '', errorId(field) ?? ''].join(' ').trim() || undefined}>
      <legend id={`${field}-legend`} className="field-label">{legend}</legend>
      {help && <p id={`${field}-help`} className="field-help mb-2 mt-0">{help}</p>}
      <div className="space-y-2">
        {([['si', yesLabel], ['no', 'No'], ['prefiero-no-decirlo', 'Prefiero no decirlo']] as const).map(([value, text]) => (
          <label
            key={value}
            className="flex cursor-pointer items-center gap-3 rounded-xl border border-gray-300 bg-white p-3 hover:bg-gray-50 has-[:checked]:border-brand-600 has-[:checked]:bg-brand-50 dark:has-[:checked]:!border-brand-300 dark:has-[:checked]:!bg-brand-900"
          >
            <input
              type="radio"
              value={value}
              {...register(field, { required: 'Elige una opción. También puedes elegir «Prefiero no decirlo».' })}
            />
            <span>{text}</span>
          </label>
        ))}
      </div>
      {fieldError(field)}
    </fieldset>
  );

  return (
    <div className="mx-auto w-full max-w-xl px-4 py-8">
      <form onSubmit={handleSubmit(onSubmit)} className="card space-y-6" noValidate>
        <div>
          <p className="kicker">Paso 2 de 2</p>
          <h1 className="mb-2">Qué trabajo buscas</h1>
          <p>
            Con esto adaptamos tu informe. Todas las preguntas son obligatorias, pero en las
            personales puedes elegir «Prefiero no decirlo».
          </p>
        </div>

        {(saveError || localSaveError) && (
          <p className="alert alert-warn" role="alert">
            <strong>Todavía no hemos podido guardar tus respuestas en tu cuenta.</strong> Siguen en
            esta pantalla. Revisa tu conexión y vuelve a pulsar el botón.
          </p>
        )}

        {account?.needsEmailMigration && (
          <p className="alert alert-warn" role="status">
            <strong>Añade tu correo para poder volver a tu evaluación.</strong>{' '}
            <Link to="/register/contact">Vuelve al paso 1</Link> y escríbelo.
          </p>
        )}

        <div>
          <label htmlFor="jobPreferences" className="field-label">¿Qué tipo de trabajo buscas?</label>
          <input
            id="jobPreferences"
            type="text"
            maxLength={120}
            {...register('jobPreferences', {
              validate: (value) => value.trim().length >= 3 || 'Escribe qué trabajo buscas, con una palabra basta.',
            })}
            aria-required="true"
            aria-invalid={invalid('jobPreferences')}
            aria-describedby={errors.jobPreferences ? 'jobPreferences-error jobPreferences-help' : 'jobPreferences-help'}
          />
          {fieldError('jobPreferences')}
          <p id="jobPreferences-help" className="field-help">Por ejemplo: atención al cliente, almacén, administración.</p>
        </div>

        {select('workMode', '¿Dónde prefieres trabajar?', [
          ['presencial', 'En el lugar de trabajo (presencial)'],
          ['remoto', 'Desde casa (teletrabajo)'],
          ['híbrido', 'Parte en casa y parte presencial'],
        ])}
        {select('availability', '¿Qué horario te viene bien?', [
          ['mañana', 'Por la mañana'],
          ['tarde', 'Por la tarde'],
          ['completa', 'Jornada completa'],
        ])}
        {select('startDate', '¿Cuándo podrías empezar?', [
          ['inmediata', 'Ya'],
          ['15_días', 'En 15 días'],
          ['1_mes', 'En un mes'],
          ['más_de_1_mes', 'En más de un mes'],
        ])}

        {choice('willingToRelocate', '¿Te mudarías a otra ciudad por un trabajo?', null)}
        {choice(
          'hasDisabilityCert',
          '¿Tienes certificado de discapacidad?',
          'Algunas ofertas reservan plazas para personas con certificado. Tu respuesta no cambia tu evaluación.',
        )}
        {choice(
          'needsAccommodations',
          '¿Necesitas alguna adaptación para trabajar a gusto?',
          'Por ejemplo, horario flexible o cambios en el puesto. Tu respuesta no cambia tu evaluación.',
          'Sí, quiero contarlo',
        )}

        {watchNeedsAnswer === 'si' && (
          <div>
            <label htmlFor="specificNeeds" className="field-label">¿Qué adaptación te ayudaría? (opcional)</label>
            <textarea
              id="specificNeeds"
              rows={3}
              maxLength={500}
              {...register('specificNeeds')}
              aria-describedby="specificNeeds-help"
            />
            <p id="specificNeeds-help" className="field-help">
              Lo usamos para recomendarte entornos de trabajo que te encajen.
            </p>
          </div>
        )}

        {requiresConsent && (
          <div className="alert alert-info space-y-3">
            <p>
              Esto que nos cuentas son datos de salud. Los usamos solo para adaptar tu informe y no
              los compartimos con empresas sin tu permiso.
            </p>
            <label htmlFor="gdprConsent" className="flex cursor-pointer items-start gap-3">
              <input
                id="gdprConsent"
                type="checkbox"
                className="mt-0.5"
                {...register('gdprConsent', {
                  required: requiresConsent ? 'Marca la casilla para que podamos usar estos datos en tu informe.' : false,
                })}
                aria-required="true"
                aria-invalid={invalid('gdprConsent')}
                aria-describedby={errorId('gdprConsent')}
              />
              <span className="font-semibold">Doy mi permiso para usar estos datos de salud en mi informe.</span>
            </label>
            {fieldError('gdprConsent')}
            <p className="text-sm">
              <a href="/privacidad" target="_blank" rel="noopener noreferrer">
                Leer la política de privacidad (se abre en otra pestaña)
              </a>
            </p>
          </div>
        )}

        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
          <Link to="/register/contact" className="btn-link">Volver al paso 1</Link>
          <button type="submit" disabled={saving} aria-busy={saving} className="btn btn-primary w-full sm:w-auto">
            {saving ? 'Guardando…' : 'Guardar y empezar las actividades'}
          </button>
        </div>
        <p role="status" className="sr-only">{saving ? 'Guardando tus respuestas…' : ''}</p>
      </form>
    </div>
  )
}
