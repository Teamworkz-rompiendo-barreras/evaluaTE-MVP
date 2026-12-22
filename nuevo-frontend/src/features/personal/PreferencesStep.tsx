// src/features/personal/components/PreferencesStep.tsx
import { useEffect, useRef, useState } from 'react';
import { useForm, SubmitHandler } from 'react-hook-form'
import { useNavigate } from 'react-router-dom'

// Acciones desde Redux
import { useAppDispatch, useAppSelector } from './../../app/hooks'
import { savePreferences } from './personalSlice'

import RecoveryCodePanel from '../../components/RecoveryCodePanel'
import ProgressBar from '../../components/ProgressBar'
import { useAuth } from '../../context/AuthContext'
import logo from '../../assets/Logo_teamworkz.png'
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

export default function PreferencesStep() {
  usePageTitle('Registro · Paso 2 de 2 · EvaluaTE')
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
    formState: { errors },
  } = useForm<PrefData>({
    mode: 'onChange',
    defaultValues: {
      jobPreferences: typeof current.jobPreferences === 'object' && current.jobPreferences?.areas?.[0]
        ? current.jobPreferences?.areas?.[0]
        : (typeof current.jobPreferences === 'string' ? current.jobPreferences : ''),
      workMode: current.workMode || '',
      availability: current.availability || '',
      startDate: current.startDate || '',
      // EV-07: nunca premarcado. Las respuestas sensibles y el
      // consentimiento se piden de nuevo en cada visita al paso 2.
      willingToRelocate: '',
      hasDisabilityCert: '',
      needsAccommodations: '',
      specificNeeds: '',
      gdprConsent: false,
    },
  })

  // EV-34: si la identidad del estado cambia (otra cuenta en
  // otra pestaña), el formulario se reinicia con las
  // preferencias de la identidad actual: los valores capturados
  // al montar nunca quedan en pantalla bajo otra sesión.
  const ownerRef = useRef<string | undefined>(current.sessionId);
  useEffect(() => {
    if (current.sessionId !== ownerRef.current) {
      ownerRef.current = current.sessionId;
      reset({
        jobPreferences: typeof current.jobPreferences === 'object' && current.jobPreferences?.areas?.[0]
          ? current.jobPreferences?.areas?.[0]
          : (typeof current.jobPreferences === 'string' ? current.jobPreferences : ''),
        workMode: current.workMode || '',
        availability: current.availability || '',
        startDate: current.startDate || '',
        willingToRelocate: '',
        hasDisabilityCert: '',
        needsAccommodations: '',
        specificNeeds: '',
        gdprConsent: false,
      });
    }
  }, [current.sessionId, current.jobPreferences, current.workMode, current.availability, current.startDate, reset]);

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

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900 flex items-center justify-center p-4 transition-colors">
      <form
        onSubmit={handleSubmit(onSubmit)}
        className="max-w-md w-full bg-white dark:bg-gray-800 rounded-lg shadow-lg p-8 space-y-6 relative z-10 transition-colors"
      >
        {/* EV-05: misma cabecera que el paso 1 */}
        <div className="flex justify-center">
          <img src={logo} alt="Teamworkz" className="h-16 bg-teamworkz-navy rounded px-3 py-2" />
        </div>

        <ProgressBar current={2} total={2} />

        <div className="text-center">
          <h1 className="text-2xl font-bold dark:text-gray-100">Paso 2 de 2 – Tus preferencias</h1>
          <p className="text-gray-600 dark:text-gray-400 mb-4">Nos ayudan a adaptar tu informe a lo que buscas.</p>
        </div>

        {(saveError || localSaveError) && (
          <div className="border border-amber-300 dark:border-amber-600 bg-amber-50 dark:bg-slate-900 rounded-lg p-4" role="alert">
            <p className="text-sm text-amber-900 dark:text-amber-100">
              <strong>No hemos podido guardar tu progreso todavía.</strong>{' '}
              Revisa tu conexión: seguiremos intentándolo y tus datos siguen en esta pantalla.
            </p>
          </div>
        )}

        {account?.needsEmailMigration && (
          <div className="border border-amber-300 dark:border-amber-600 bg-amber-50 dark:bg-slate-900 rounded-lg p-4" role="alert">
            <p className="text-sm text-amber-900 dark:text-amber-100">
              <strong>Añade tu correo para poder volver a tu evaluación.</strong>{' '}
              Vuelve al paso 1 y escríbelo: entrarás con un código por correo
              o con tu código de recuperación.
            </p>
          </div>
        )}

        <RecoveryCodePanel hasRecoveryCode={account?.hasRecoveryCode} />

        {/* Campo: Tipo de trabajo */}
        <div>
          <label htmlFor="jobPreferences" className="block font-medium mb-1 dark:text-gray-200">
            ¿Qué tipo de trabajo estás buscando? <span aria-hidden="true">🎯</span>
          </label>
          <input
            id="jobPreferences"
            type="text"
            placeholder="Ej. Atención al cliente, Logística, Desarrollo web…"
            {...register('jobPreferences', {
              required: 'Campo obligatorio',
              minLength: {
                value: 3,
                message: 'Indica al menos 3 caracteres',
              },
            })}
            className={`w-full border rounded px-3 py-2 dark:bg-gray-700 dark:border-gray-600 dark:text-white ${errors.jobPreferences ? 'border-red-500 focus:ring-red-500' : 'focus:ring-blue-500'}`}
          />
          {errors.jobPreferences && (
            <p className="text-red-600 dark:text-red-400 mt-1 text-sm font-medium" role="alert">{errors.jobPreferences.message}</p>
          )}
        </div>

        {/* Campo: Modalidad */}
        <div>
          <label htmlFor="workMode" className="block font-medium mb-1 dark:text-gray-200">
            ¿En qué modalidad prefieres trabajar? <span aria-hidden="true">📡</span>
          </label>
          <select
            id="workMode"
            {...register('workMode', { required: 'Elige una opción' })}
            className={`w-full border rounded px-3 py-2 dark:bg-gray-700 dark:border-gray-600 dark:text-white ${errors.workMode ? 'border-red-500 focus:ring-red-500' : 'focus:ring-blue-500'}`}
          >
            <option value="">Selecciona una opción</option>
            <option value="remoto">Trabajo remoto</option>
            <option value="presencial">Presencial</option>
            <option value="híbrido">Híbrido</option>
          </select>
          {errors.workMode && (
            <p className="text-red-600 dark:text-red-400 mt-1 text-sm font-medium" role="alert">{errors.workMode.message}</p>
          )}
        </div>

        {/* Campo: Disponibilidad horaria */}
        <div>
          <label htmlFor="availability" className="block font-medium mb-1 dark:text-gray-200">
            ¿Cuál es tu disponibilidad horaria? <span aria-hidden="true">⏰</span>
          </label>
          <select
            id="availability"
            {...register('availability', { required: 'Elige una opción' })}
            className={`w-full border rounded px-3 py-2 dark:bg-gray-700 dark:border-gray-600 dark:text-white ${errors.availability ? 'border-red-500 focus:ring-red-500' : 'focus:ring-blue-500'}`}
          >
            <option value="">Selecciona una opción</option>
            <option value="mañana">Mañana</option>
            <option value="tarde">Tarde</option>
            <option value="completa">Completa</option>
          </select>
          {errors.availability && (
            <p className="text-red-600 dark:text-red-400 mt-1 text-sm font-medium" role="alert">{errors.availability.message}</p>
          )}
        </div>

        {/* Campo: Incorporación */}
        <div>
          <label htmlFor="startDate" className="block font-medium mb-1 dark:text-gray-200">
            ¿Cuándo puedes incorporarte? <span aria-hidden="true">📅</span>
          </label>
          <select
            id="startDate"
            {...register('startDate', { required: 'Selecciona una fecha' })}
            className={`w-full border rounded px-3 py-2 dark:bg-gray-700 dark:border-gray-600 dark:text-white ${errors.startDate ? 'border-red-500 focus:ring-red-500' : 'focus:ring-blue-500'}`}
          >
            <option value="">Selecciona una opción</option>
            <option value="inmediata">Inmediatamente</option>
            <option value="15_días">En 15 días</option>
            <option value="1_mes">En 1 mes</option>
            <option value="más_de_1_mes">Más de 1 mes</option>
          </select>
          {errors.startDate && (
            <p className="text-red-600 dark:text-red-400 mt-1 text-sm font-medium" role="alert">{errors.startDate.message}</p>
          )}
        </div>

        {/* EV-07: movilidad con elección explícita y lenguaje neutro */}
        <fieldset>
          <legend className="font-medium mb-2 dark:text-gray-200">
            ¿Estarías en disposición de cambiar de ciudad si el trabajo lo requiere?
          </legend>
          <div className="space-y-2">
            {[
              { value: 'si', label: 'Sí' },
              { value: 'no', label: 'No' },
              { value: 'prefiero-no-decirlo', label: 'Prefiero no decirlo' },
            ].map((opt) => (
              <label key={opt.value} htmlFor={`relocate-${opt.value}`} className="flex items-center gap-3 p-3 border border-gray-300 dark:border-gray-600 rounded cursor-pointer min-h-[44px] hover:bg-gray-50 dark:hover:bg-slate-700">
                <input
                  id={`relocate-${opt.value}`}
                  type="radio"
                  value={opt.value}
                  {...register('willingToRelocate', { required: 'Elige una opción. Puedes elegir «Prefiero no decirlo».' })}
                  className="w-6 h-6 min-w-6 shrink-0 text-blue-700"
                />
                <span className="dark:text-gray-100">{opt.label}</span>
              </label>
            ))}
          </div>
          {errors.willingToRelocate && (
            <p className="text-red-600 dark:text-red-400 mt-1 text-sm font-medium" role="alert">{errors.willingToRelocate.message}</p>
          )}
        </fieldset>

        {/* EV-07: certificado con opción de no decirlo y explicación */}
        <fieldset>
          <legend className="font-medium mb-2 dark:text-gray-200">
            ¿Tienes certificado de discapacidad oficial reconocido?
          </legend>
          <p className="text-sm text-gray-600 dark:text-gray-400 mb-2">
            Algunas ofertas reservan plazas para personas con certificado. Puedes no decirlo:
            no afecta a tu evaluación ni a tu informe.
          </p>
          <div className="space-y-2">
            {[
              { value: 'si', label: 'Sí' },
              { value: 'no', label: 'No' },
              { value: 'prefiero-no-decirlo', label: 'Prefiero no decirlo' },
            ].map((opt) => (
              <label key={opt.value} htmlFor={`cert-${opt.value}`} className="flex items-center gap-3 p-3 border border-gray-300 dark:border-gray-600 rounded cursor-pointer min-h-[44px] hover:bg-gray-50 dark:hover:bg-slate-700">
                <input
                  id={`cert-${opt.value}`}
                  type="radio"
                  value={opt.value}
                  {...register('hasDisabilityCert', { required: 'Elige una opción. Puedes elegir «Prefiero no decirlo».' })}
                  className="w-6 h-6 min-w-6 shrink-0 text-blue-700"
                />
                <span className="dark:text-gray-100">{opt.label}</span>
              </label>
            ))}
          </div>
          {errors.hasDisabilityCert && (
            <p className="text-red-600 dark:text-red-400 mt-1 text-sm font-medium" role="alert">{errors.hasDisabilityCert.message}</p>
          )}
        </fieldset>

        {/* EV-07: adaptaciones con opción de no decirlo */}
        <fieldset>
          <legend className="font-medium mb-2 dark:text-gray-200">
            ¿Necesitas alguna adaptación para trabajar cómodamente?
          </legend>
          <p className="text-sm text-gray-600 dark:text-gray-400 mb-2">
            Por ejemplo, flexibilidad horaria o ajustes en el puesto. Puedes no decirlo:
            no afecta a tu evaluación.
          </p>
          <div className="space-y-2">
            {[
              { value: 'si', label: 'Sí, quiero contarlo' },
              { value: 'no', label: 'No' },
              { value: 'prefiero-no-decirlo', label: 'Prefiero no decirlo' },
            ].map((opt) => (
              <label key={opt.value} htmlFor={`needs-${opt.value}`} className="flex items-center gap-3 p-3 border border-gray-300 dark:border-gray-600 rounded cursor-pointer min-h-[44px] hover:bg-gray-50 dark:hover:bg-slate-700">
                <input
                  id={`needs-${opt.value}`}
                  type="radio"
                  value={opt.value}
                  {...register('needsAccommodations', { required: 'Elige una opción. Puedes elegir «Prefiero no decirlo».' })}
                  className="w-6 h-6 min-w-6 shrink-0 text-blue-700"
                />
                <span className="dark:text-gray-100">{opt.label}</span>
              </label>
            ))}
          </div>
          {errors.needsAccommodations && (
            <p className="text-red-600 dark:text-red-400 mt-1 text-sm font-medium" role="alert">{errors.needsAccommodations.message}</p>
          )}
        </fieldset>

        {watchNeedsAnswer === 'si' && (
          <div>
            <label htmlFor="specificNeeds" className="block font-medium mb-1 dark:text-gray-200">
              Cuéntanos qué adaptación te ayudaría
            </label>
            <textarea
              id="specificNeeds"
              placeholder="Ej. Necesito flexibilidad horaria, adaptaciones en el puesto de trabajo, accesibilidad específica…"
              {...register('specificNeeds')}
              rows={3}
              className="w-full border rounded px-3 py-2 resize-none dark:bg-gray-700 dark:border-gray-600 dark:text-white focus:ring-blue-500"
            />
            <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
              Esta información nos ayudará a encontrar oportunidades laborales más adecuadas para ti.
            </p>
          </div>
        )}

        {/* CORTAFUEGOS LEGAL: Consentimiento explícito condicional */}
        {requiresConsent && (
          <div 
            className="bg-blue-50 dark:bg-slate-800 p-4 rounded-lg border border-blue-100 dark:border-slate-700" 
            role="region" 
            aria-live="polite"
          >
             <p className="text-xs text-gray-700 dark:text-slate-300 mb-3">
               <strong>Transparencia:</strong> Usaremos esta información solo para adaptar tu informe y recomendarte entornos laborales que respeten tus necesidades. Tu informe se genera de forma automática a partir de tus respuestas y de tu CV. No se compartirá con empresas sin tu permiso.
             </p>
             <div className="flex items-start space-x-2">
               <input
                 id="gdprConsent"
                 type="checkbox"
                 {...register('gdprConsent', {
                   required: requiresConsent ? 'Marca esta casilla solo si consientes el tratamiento de estos datos para adaptar tu informe.' : false
                 })}
                 className="w-6 h-6 min-w-6 text-blue-600 mt-0.5 rounded border-gray-300 dark:border-gray-600 dark:bg-gray-700"
               />
               <label htmlFor="gdprConsent" className="text-sm font-medium text-gray-800 dark:text-slate-200 cursor-pointer">
                 Consiento explícitamente el tratamiento de mis datos de salud y adaptación para generar mi informe, según la <a href="/privacidad" target="_blank" rel="noopener noreferrer" className="text-blue-600 dark:text-blue-400 hover:underline">Política de Privacidad</a>.
               </label>
             </div>
             {errors.gdprConsent && (
               <p className="text-red-600 dark:text-red-400 mt-2 text-sm font-medium" role="alert">{errors.gdprConsent.message}</p>
             )}
          </div>
        )}

        {/* Botones de navegación */}
        <div className="flex justify-between items-center pt-4">
          <button
            type="button"
            onClick={() => navigate('/register/contact')}
            className="text-gray-600 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-200 font-medium flex items-center gap-1"
          >
            <span aria-hidden="true">←</span> Volver atrás
          </button>
          <button
            type="submit"
            disabled={saving}
            className="bg-blue-600 text-white py-2 px-6 rounded hover:bg-blue-700 transition-colors focus:ring-4 focus:ring-blue-300 dark:focus:ring-blue-800 font-medium disabled:opacity-60"
          >
            {saving ? 'Guardando…' : 'Continuar'}
          </button>
        </div>
      </form>
    </div>
  )
}