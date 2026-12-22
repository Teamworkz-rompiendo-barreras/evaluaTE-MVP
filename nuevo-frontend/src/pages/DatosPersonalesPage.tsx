// src/pages/DatosPersonalesPage.tsx
import React, { useEffect, useRef, useState } from "react";
import logo from "../assets/Logo_teamworkz.png";
import { useForm, SubmitHandler } from 'react-hook-form';
import { useStore } from 'react-redux';
import { useAppDispatch, useAppSelector } from '../app/hooks';
import type { RootState } from '../app/store';
import { saveContact, startSession, resetPersonalState } from '../features/personal/personalSlice';
import { resetGameState } from '../features/games/gameSlice';
import { resetProgressState } from '../features/progress/progressSlice';
import { useNavigate, Link } from 'react-router-dom';
import ProgressBar from '../components/ProgressBar';
import { API_CONFIG } from '../config/api';
import { contactKeyFor, contactsContradict, contactsMatch, newSessionId, markSessionActive, storeToken, getStoredToken, getTokenInfo, clearDeviceEvaluationData, clearWhatsAppVerification, clearToken } from '../utils/session';
import { persistor } from '../app/store';
import { buildSnapshot } from '../utils/progressSync';
import { contactFormResetAction, isOwnSessionResubmit, shouldKeepLocalStateOnResubmit, shouldShowPreviousSessionBanner, latchPreviousSessionBanner } from '../utils/registrationIdentity';
import { hasRegistrationContact } from '../utils/registrationResume';
import { usePageTitle } from '../hooks/usePageTitle';
import LoginLink from '../components/LoginLink';
import DeleteDeviceDataButton from '../components/DeleteDeviceDataButton';
import { useAuth } from '../context/AuthContext';

type ContactForm = {
  firstName: string;
  lastName: string;
  email: string;
  whatsapp: string;
  dataConsent: boolean;
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const E164_PATTERN = /^\+[1-9]\d{7,14}$/;
const CHANNEL_MSG = 'Deja al menos un medio de contacto: correo o WhatsApp.';

const normalizeWhatsapp = (value: string) => value.replace(/[\s-]/g, '');

const DatosPersonalesPage: React.FC = () => {
  usePageTitle('Registro · Paso 1 de 2 · EvaluaTE');
  const dispatch = useAppDispatch();
  const store = useStore<RootState>();
  const navigate = useNavigate();
  const current = useAppSelector(state => state.personal);
  const completedGames = useAppSelector(state => state.game.completedGames);
  const [submitting, setSubmitting] = useState(false);
  const [existingAccount, setExistingAccount] = useState(false);
  // EV-23: los datos guardados solo son «de esta persona» si hay un
  // token válido cuyo titular es la sesión guardada. Sin eso, son de
  // una sesión anterior (quizá de otra persona en este dispositivo)
  // y el formulario no debe prerrellenarse con ellos.
  // EV-29: además, el contacto guardado no debe contradecir el de
  // la cuenta: un sessionId sellado sobre campos de otra persona
  // no convierte esos campos en propios.
  const tokenInfo = getTokenInfo(getStoredToken());
  const { recoveryNeeded, syncPending, syncFailed, retrySync, identityVerified, loading: authLoading, saveError, syncNow, adoptAccount, account } = useAuth();
  // EV-30/EV-34: identidad válida para prerrellenar exige
  // prueba completa con sesión de cuenta: la cuenta cargada es
  // la del token, la sincronización probó la identidad y el
  // contacto guardado coincide con un canal de la cuenta sin
  // contradecir ninguno. El sessionId sellado sobre campos de
  // otra persona no prerrellena nada (fallo 7.4: tras recargar,
  // C vio el nombre y el WhatsApp de A en este formulario).
  const accountContacts = { email: account?.email ?? '', whatsapp: account?.whatsapp ?? '' };
  const localContacts = { email: current.email ?? '', whatsapp: current.whatsapp ?? '' };
  const contactProven = Boolean(
    account && tokenInfo && account.id === tokenInfo.sub &&
    contactsMatch(localContacts, accountContacts) &&
    !contactsContradict(localContacts, accountContacts),
  );
  const hasValidIdentity = Boolean(
    tokenInfo && !tokenInfo.expired && current.sessionId && tokenInfo.sub === current.sessionId &&
    (tokenInfo.isAccount ? (identityVerified && contactProven) : true),
  );
  const hasPreviousSessionData =
    !hasValidIdentity &&
    (completedGames.length > 0 || Boolean(current.cvFile) || (current.softSkills?.length ?? 0) > 0 ||
      (current.logs?.length ?? 0) > 0 || Boolean(current.report) ||
      Boolean(current.firstName || current.lastName || current.email || current.whatsapp ||
        current.contactKey || current.jobPreferences));
  const [previousSessionDismissed, setPreviousSessionDismissed] = useState(false);
  // EV-28: con sesión de cuenta válida y snapshot ajeno en el
  // servidor, la sesión es de esta persona: el aviso correcto es
  // el de recuperación, no el de «sesión anterior» (que le pedía
  // empezar de nuevo y la devolvía a este paso en bucle).
  const showRecoveryNotice = Boolean(
    recoveryNeeded && identityVerified && tokenInfo?.isAccount && !tokenInfo.expired,
  );

  // Feedback 2026-12-22: la elección «Empezar de nuevo / Continuar»
  // desaparecía sola al completar la sincronización de sesión.
  // Una vez mostrada queda fijada hasta que la persona elige, con
  // el foco en la ventana para teclado y lector de pantalla.
  const shouldShowBannerNow = shouldShowPreviousSessionBanner({
    hasAccountToken: Boolean(tokenInfo?.isAccount && !tokenInfo.expired),
    hasPreviousSessionData,
    dismissed: previousSessionDismissed,
    recoveryNeeded: showRecoveryNotice,
  });
  const [previousSessionBannerShown, setPreviousSessionBannerShown] = useState(shouldShowBannerNow);
  useEffect(() => {
    setPreviousSessionBannerShown((prev) =>
      latchPreviousSessionBanner(prev, shouldShowBannerNow, previousSessionDismissed));
  }, [shouldShowBannerNow, previousSessionDismissed]);
  const bannerRef = useRef<HTMLDivElement>(null);
  const bannerFocusedRef = useRef(false);
  useEffect(() => {
    if (previousSessionBannerShown && !previousSessionDismissed && !bannerFocusedRef.current) {
      bannerFocusedRef.current = true;
      bannerRef.current?.focus();
    }
  }, [previousSessionBannerShown, previousSessionDismissed]);

  const handleContinuePrevious = () => {
    setPreviousSessionDismissed(true);
    if (!hasPreviousSessionData && !hasValidIdentity) {
      // La sincronización ya apartó el estado anterior mientras la
      // elección esperaba: continuar es quedarse en el formulario.
      return;
    }
    markSessionActive();
    navigate(current.completed ? '/games' : '/register/preferences');
  };
  const [serverError, setServerError] = useState('');
  const summaryRef = useRef<HTMLDivElement>(null);

  const { register, handleSubmit, setError, getValues, reset, formState: { errors, isDirty } } = useForm<ContactForm>({
    // EV-23: sin identidad válida no se prerrellena con datos guardados.
    defaultValues: hasValidIdentity ? {
      firstName: current.firstName,
      lastName:  current.lastName,
      email:     current.email,
      whatsapp:  current.whatsapp,
      dataConsent: false,
    } : {
      firstName: '',
      lastName:  '',
      email:     '',
      whatsapp:  '',
      dataConsent: false,
    }
  });

  // EV-25/EV-34: el prerrelleno sigue a la identidad probada.
  // Cuando la identidad se vuelve válida (hidratación), el
  // formulario se prerrellena con los datos de esa cuenta; si
  // la identidad probada cambia a otra cuenta o se pierde, el
  // formulario se vacía aunque estuviera tocado: los valores de
  // la cuenta anterior nunca quedan en pantalla bajo la sesión
  // nueva (React Hook Form conserva sus valores si solo cambia
  // Redux).
  const validOwner = hasValidIdentity ? (tokenInfo?.sub ?? null) : null;
  const prefilledOwnerRef = useRef<string | null>(validOwner);
  useEffect(() => {
    if (validOwner !== prefilledOwnerRef.current) {
      // EV-35: perder la identidad probada en un pase transitorio
      // no vacía lo que la persona está escribiendo (en la E2E,
      // C repitió el paso 1 y encontró los campos vacíos otra
      // vez). Solo otra cuenta distinta probada sustituye los
      // valores en pantalla; sin tocar el formulario, ganar la
      // identidad prerrellena y perderla vacía (EV-34).
      const action = contactFormResetAction({
        prevOwner: prefilledOwnerRef.current,
        nextOwner: validOwner,
        isDirty,
      });
      prefilledOwnerRef.current = validOwner;
      if (action === 'reset-prefill') {
        reset({
          firstName: current.firstName,
          lastName: current.lastName,
          email: current.email,
          whatsapp: current.whatsapp,
          dataConsent: false,
        });
      } else if (action === 'reset-empty') {
        reset({
          firstName: '',
          lastName: '',
          email: '',
          whatsapp: '',
          dataConsent: false,
        });
      }
    } else if (validOwner && !isDirty) {
      reset({
        firstName: current.firstName,
        lastName: current.lastName,
        email: current.email,
        whatsapp: current.whatsapp,
        dataConsent: false,
      });
    }
  }, [validOwner, isDirty, current.firstName, current.lastName, current.email, current.whatsapp, reset]);

  // EV-25: reanudación del propio registro incompleto y salida
  // siempre alcanzable con sesión activa.
  const isResumingOwnRegistration = hasValidIdentity && !current.completed;
  const showDeleteData = Boolean((tokenInfo && !tokenInfo.expired) || hasPreviousSessionData);

  const handleStartFresh = async () => {
    dispatch(resetPersonalState());
    dispatch(resetGameState());
    dispatch(resetProgressState());
    clearDeviceEvaluationData();
    clearWhatsAppVerification();
    // EV-29: empezar de nuevo también cierra la sesión de forma
    // explícita (antes el token se borraba en silencio y el
    // estado de autenticación quedaba obsoleto, con subidas y
    // avisos de una sesión que ya no existía).
    clearToken();
    try { await persistor.purge(); persistor.pause(); } catch { /* ignore */ }
    reset({ firstName: '', lastName: '', email: '', whatsapp: '', dataConsent: false });
    setPreviousSessionDismissed(true);
  };

  const focusSummary = () => {
    window.setTimeout(() => summaryRef.current?.focus(), 0);
  };

  const onSubmit: SubmitHandler<ContactForm> = async (data) => {
    setServerError('');
    const email = data.email.trim();
    const whatsapp = normalizeWhatsapp(data.whatsapp.trim());

    // Regla EV-02: al menos un canal de contacto (correo o WhatsApp).
    if (!email && !whatsapp) {
      const msg = 'Deja al menos un medio de contacto: correo o WhatsApp.';
      setError('email', { type: 'manual', message: msg });
      setError('whatsapp', { type: 'manual', message: msg });
      focusSummary();
      return;
    }
    if (email && !EMAIL_PATTERN.test(email)) {
      setError('email', { type: 'manual', message: 'Escribe un correo válido, por ejemplo nombre@correo.com.' });
      focusSummary();
      return;
    }
    if (whatsapp && !E164_PATTERN.test(whatsapp)) {
      setError('whatsapp', { type: 'manual', message: 'Escribe tu WhatsApp en formato internacional, por ejemplo +34 600 000 000.' });
      focusSummary();
      return;
    }

    setSubmitting(true);
    setExistingAccount(false);
    try {
      const baseUrl = (API_CONFIG.BASE_URL ?? 'http://localhost:8080').replace(/\/$/, '');
      const storedToken = getStoredToken();
      const response = await fetch(`${baseUrl}/api/register/contact`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          // EV-23: permite al servidor distinguir un reenvío con
          // sesión propia de un registro con contacto ajeno.
          ...(storedToken ? { Authorization: `Bearer ${storedToken}` } : {}),
        },
        body: JSON.stringify({
          firstName: data.firstName.trim(),
          lastName: data.lastName.trim(),
          email,
          whatsapp,
          dataConsent: data.dataConsent,
        }),
      });

      if (response.status === 422) {
        const payload = await response.json().catch(() => ({}));
        const fieldErrors: Record<string, string> = payload?.detail?.errors ?? {};
        (Object.keys(fieldErrors) as Array<keyof ContactForm>).forEach((field) => {
          if (field in data) setError(field, { type: 'server', message: fieldErrors[field] });
        });
        setServerError(fieldErrors['contact'] || 'Revisa los campos marcados.');
        focusSummary();
        return;
      }
      if (!response.ok) {
        throw new Error('server');
      }

      const result = await response.json().catch(() => ({}));

      // EV-23: el contacto ya tiene cuenta y no hay sesión suya:
      // no se guarda token ni se entra en su evaluación; se accede
      // con el código, como en el login.
      if (result?.existing && !result?.access_token) {
        setExistingAccount(true);
        focusSummary();
        return;
      }

      // EV-01 + EV-23: si la cuenta devuelta no es la de la sesión
      // guardada, es otra persona: su sesión empieza de cero y nunca
      // hereda progreso, CV ni informe. El reinicio va antes de
      // guardar el token para que la sincronización nunca vea el
      // estado anterior con el token nuevo.
      // EV-25: el reenvío con sesión propia no reinicia. Si el
      // servidor emite sesión para la misma cuenta del token
      // guardado, es la misma persona reanudando su registro,
      // aunque el sessionId local venga de un snapshot legacy que
      // no coincide con su id (reiniciar ahí borraba sus
      // preferencias y, con la resincronización, la devolvía a
      // este paso en bucle).
      const contactKey = contactKeyFor(email, whatsapp);
      const newUserId = result?.user_id || newSessionId();
      const ownSession = isOwnSessionResubmit(getTokenInfo(storedToken)?.sub, result ?? {});
      // EV-34: el estado local solo se conserva si es de la
      // identidad enviada (sesión propia confirmada y contacto
      // guardado coincidente). Un estado sellado con el
      // sessionId de la cuenta pero con campos de otra persona
      // se reinicia antes de guardar el contacto: conservarlo
      // cementaba sus actividades y preferencias como propias
      // en la subida inmediata.
      const keepLocalState = shouldKeepLocalStateOnResubmit({
        ownSession,
        currentEmail: current.email,
        currentWhatsapp: current.whatsapp,
        email,
        whatsapp,
      });
      if (!keepLocalState) {
        dispatch(resetGameState());
        dispatch(resetProgressState());
        dispatch(resetPersonalState());
        clearWhatsAppVerification();
      }

      dispatch(saveContact({
        firstName: data.firstName.trim(),
        lastName: data.lastName.trim(),
        email,
        whatsapp,
        dataConsent: data.dataConsent,
      }));
      dispatch(startSession({ sessionId: newUserId, contactKey }));
      if (result?.access_token) {
        // EV-25: el snapshot con el contacto recién guardado sube
        // antes de guardar el token. storeToken dispara la
        // resincronización, que hidrata desde el servidor: si el
        // snapshot viejo aún estuviera allí, sobrescribiría lo
        // recién guardado y la guarda del paso 2 rebotaría aquí.
        // EV-28: el estado HTTP se comprueba (antes un fallo era
        // silencioso y, con un snapshot ajeno en el servidor, la
        // resincronización reiniciaba este contacto en bucle). Si
        // esta subida falla, la sincronización de recuperación
        // del coordinador la reintentará con el estado propio.
        try {
          // EV-34: la subida inmediata solo sale si el snapshot
          // pertenece exactamente a la cuenta del token emitido
          // (sessionId y titular coinciden).
          const snapshotState = store.getState();
          const putTokenSub = getTokenInfo(result.access_token)?.sub;
          if (putTokenSub !== newUserId || snapshotState.personal.sessionId !== newUserId) {
            throw new Error('identidad del snapshot no verificada');
          }
          const putResp = await fetch(`${baseUrl}/api/progress`, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${result.access_token}`,
            },
            body: JSON.stringify(buildSnapshot(snapshotState)),
          });
          if (!putResp.ok) {
            // eslint-disable-next-line no-console
            console.error('[EvaluaTE] La subida inmediata del paso 1 no se guardó; la sincronización verificada lo reintentará.');
          }
        } catch {
          // Sin conexión en la subida inmediata: la verificación
          // posterior decide si se guardó o se muestra el error.
        }
        // EV-39: la respuesta del registro ya trae la cuenta
        // confirmada (canales incluidos, también en doble
        // canal). Adoptarla antes de guardar el token evita el
        // /me duplicado de la ráfaga del paso 1 y garantiza que
        // la puerta del paso 2 puede abrir aunque /me falle:
        // sin cuenta cargada, la recuperación guardaba el
        // progreso pero preferencias quedaba en terminal.
        if (result?.account?.id === result.user_id) {
          adoptAccount(result.account);
        }
        storeToken(result.access_token, result.user_id ?? '');
        // EV-33: antes de avanzar se verifica que el servidor ya
        // guarda el estado propio (la subida inmediata o la
        // sustitución de la sincronización de recuperación). En
        // la E2E 2026-12-21, A completaba el paso 1 y volvía al
        // paso 1 en blanco sin error: la sincronización posterior
        // al token reiniciaba su estado y el paso 2 rebotaba en
        // silencio. Ahora, si la sustitución no se guardó, la
        // persona lo ve aquí, conserva lo escrito y reintenta
        // enviando de nuevo; si se guardó (aunque la subida
        // inmediata hubiera fallado), se avanza sin error falso.
        const verified = await syncNow(result?.account ?? null);
        // La verificación también exige que el estado guardado
        // siga siendo el que la persona acaba de enviar: si la
        // sincronización hidrató un snapshot propio anterior
        // (subida inmediata fallida), avanzar perdería lo escrito
        // en silencio. Los canales enviados deben coincidir; un
        // canal extra de la cuenta (doble canal) no invalida.
        const local = store.getState().personal;
        const digits = (value: string) => value.replace(/\D/g, '').replace(/^00/, '');
        const localMatchesSubmitted =
          local.sessionId === newUserId &&
          local.firstName === data.firstName.trim() &&
          local.lastName === data.lastName.trim() &&
          (!email || (local.email ?? '') === email) &&
          (!whatsapp || digits(local.whatsapp ?? '') === digits(whatsapp));
        if (!verified || !localMatchesSubmitted) {
          setServerError('No hemos podido guardar tus datos. Inténtalo de nuevo: tus datos siguen en el formulario.');
          focusSummary();
          return;
        }
        // Si la subida inmediata falló pero la sincronización
        // verificada sustituyó el snapshot, el fallo quedó
        // resuelto y no debe mostrarse como error.
      }
      markSessionActive();
      navigate('/register/preferences');
    } catch {
      setServerError('No hemos podido conectar con el servidor. Comprueba tu conexión e inténtalo de nuevo: tus datos siguen en el formulario.');
      focusSummary();
    } finally {
      setSubmitting(false);
    }
  };

  const errorEntries = Object.entries(errors) as Array<[keyof ContactForm, { message?: string }]>;
  const fieldLabels: Record<keyof ContactForm, string> = {
    firstName: 'Nombre',
    lastName: 'Apellidos',
    email: 'Correo electrónico',
    whatsapp: 'WhatsApp',
    dataConsent: 'Política de privacidad',
  };

  // EV-29/EV-34: con sesión de cuenta y la identidad aún sin
  // probar no se muestra el formulario ni avisos basados en
  // estado sin verificar (tras recargar, el estado rehidratado
  // podría ser de otra cuenta). Si la persona ya está
  // escribiendo o enviando, el formulario se mantiene: sus
  // valores son los que ella escribió y un fallo de guardado
  // debe verse aquí con el formulario intacto (EV-33).
  if (tokenInfo?.isAccount && !tokenInfo.expired &&
      (authLoading || syncPending || !identityVerified) &&
      !isDirty && !submitting) {
    // EV-35/EV-36: agotada la racha de reintentos, la espera
    // termina en error honesto con reintento manual (antes la
    // sesión podía quedarse cargando para siempre). EV-36: el
    // terminal no espera a authLoading.
    if (syncFailed) {
      return (
        <div className="min-h-screen bg-gray-50 dark:bg-gray-900 flex items-center justify-center p-4 transition-colors">
          <div className="max-w-md w-full bg-white dark:bg-gray-800 rounded-lg shadow-lg p-8 text-center" role="alert">
            <div className="flex justify-center mb-6">
              <img src={logo} alt="Teamworkz" className="h-16 bg-teamworkz-navy rounded px-3 py-2" />
            </div>
            <h1 className="text-xl font-bold dark:text-gray-100 mb-3">No hemos podido comprobar tu sesión</h1>
            <p className="text-sm text-gray-600 dark:text-gray-400 mb-6">
              Tu sesión sigue activa, pero no hemos podido recuperar tu evaluación
              todavía. Revisa tu conexión e inténtalo de nuevo: tus datos guardados
              no se han perdido.
            </p>
            <button
              type="button"
              onClick={retrySync}
              className="bg-blue-600 hover:bg-blue-700 text-white font-semibold py-3 px-6 rounded focus:outline-none focus:ring-4 focus:ring-blue-300 min-h-[44px]"
            >
              Reintentar
            </button>
          </div>
        </div>
      );
    }
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-gray-900 flex items-center justify-center p-4 transition-colors">
        <div className="max-w-md w-full bg-white dark:bg-gray-800 rounded-lg shadow-lg p-8 text-center" role="status" aria-live="polite">
          <div className="flex justify-center mb-6">
            <img src={logo} alt="Teamworkz" className="h-16 bg-teamworkz-navy rounded px-3 py-2" />
          </div>
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mx-auto mb-4" aria-hidden="true" />
          <p className="text-gray-700 dark:text-gray-200 font-medium">Cargando tu evaluación…</p>
          <p className="text-sm text-gray-600 dark:text-gray-400 mt-2">
            Estamos recuperando tus datos guardados. Tardará unos segundos.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900 flex items-center justify-center p-4 transition-colors">
      <form onSubmit={handleSubmit(onSubmit, focusSummary)} className="max-w-md w-full bg-white dark:bg-gray-800 rounded-lg shadow-lg p-8 space-y-6 relative z-10 transition-colors" noValidate>

        <div className="flex justify-center">
          <img src={logo} alt="Teamworkz" className="h-16 bg-teamworkz-navy rounded px-3 py-2" />
        </div>

        <ProgressBar current={1} total={2} />

        {isResumingOwnRegistration && (
          <div className="border border-blue-300 dark:border-blue-600 bg-blue-50 dark:bg-slate-900 rounded-lg p-4" role="status">
            <p className="text-sm text-blue-900 dark:text-blue-100 mb-3">
              <strong>Ya tienes cuenta: completa tu registro.</strong>{' '}
              Tus datos de contacto ya están guardados. Revísalos si quieres cambiarlos
              y continúa con el paso 2 para terminar tu registro y entrar en tu evaluación.
            </p>
            {hasRegistrationContact(current) && (
              <button
                type="button"
                onClick={() => navigate('/register/preferences')}
                className="bg-blue-700 hover:bg-blue-800 text-white font-semibold py-2 px-4 rounded focus:outline-none focus:ring-4 focus:ring-blue-300 min-h-[44px]"
              >
                Continuar al paso 2
              </button>
            )}
          </div>
        )}

        {saveError && !serverError && (
          <div className="border border-amber-300 dark:border-amber-600 bg-amber-50 dark:bg-slate-900 rounded-lg p-4" role="alert">
            <p className="text-sm text-amber-900 dark:text-amber-100">
              <strong>No hemos podido guardar tu progreso todavía.</strong>{' '}
              Revisa tu conexión: seguiremos intentándolo y tus datos siguen en esta pantalla.
            </p>
          </div>
        )}

        {showRecoveryNotice && (
          <div className="border border-blue-300 dark:border-blue-600 bg-blue-50 dark:bg-slate-900 rounded-lg p-4" role="status">
            <p className="text-sm text-blue-900 dark:text-blue-100">
              <strong>Tu cuenta necesita recuperación.</strong>{' '}
              Hemos encontrado un problema en los datos guardados de tu evaluación
              y los hemos apartado para protegerla. Tu sesión es correcta:
              completa tus datos de contacto y tus preferencias para volver a
              entrar en tu evaluación. Si tenías actividades completadas, es
              posible que tengas que repetirlas.
            </p>
          </div>
        )}

        {previousSessionBannerShown && !previousSessionDismissed && (
          <div
            ref={bannerRef}
            tabIndex={-1}
            role="group"
            aria-labelledby="previous-session-title"
            className="border border-amber-300 dark:border-amber-600 bg-amber-50 dark:bg-slate-900 rounded-lg p-4 focus:outline-none focus:ring-4 focus:ring-amber-300"
          >
            <p className="text-sm text-amber-900 dark:text-amber-100 mb-3">
              <strong id="previous-session-title">En este dispositivo hay datos de una sesión anterior.</strong>{' '}
              Si eres otra persona, empieza de nuevo para no mezclar evaluaciones.
            </p>
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={handleStartFresh}
                className="bg-amber-700 hover:bg-amber-800 text-white font-semibold py-2 px-4 rounded focus:outline-none focus:ring-4 focus:ring-amber-300 min-h-[44px]"
              >
                Empezar de nuevo
              </button>
              <button
                type="button"
                onClick={handleContinuePrevious}
                className="border border-amber-700 dark:border-amber-300 text-amber-900 dark:text-amber-100 font-semibold py-2 px-4 rounded focus:outline-none focus:ring-4 focus:ring-amber-300 min-h-[44px]"
              >
                Continuar mi evaluación
              </button>
            </div>
          </div>
        )}

        {existingAccount && (
          <div
            ref={summaryRef}
            tabIndex={-1}
            role="alert"
            className="border border-blue-300 dark:border-blue-600 bg-blue-50 dark:bg-slate-900 rounded-lg p-4 focus:outline-none focus:ring-2 focus:ring-blue-400"
          >
            <p className="text-sm text-blue-900 dark:text-blue-100 mb-3">
              <strong>Este contacto ya tiene una evaluación.</strong>{' '}
              Para protegerla, no la abrimos desde el registro: accede con tu código y la continuarás donde la dejaste.
            </p>
            <Link
              to="/acceso"
              className="inline-block bg-blue-700 hover:bg-blue-800 text-white font-semibold py-2 px-4 rounded focus:outline-none focus:ring-4 focus:ring-blue-300 min-h-[44px]"
            >
              Acceder con mi código
            </Link>
          </div>
        )}

        <h1 className="text-2xl font-bold text-center dark:text-gray-100">
          Paso 1 de 2 – Datos de contacto
        </h1>
        <p className="text-center text-sm text-gray-600 dark:text-gray-400">
          Gratis para ti: tu evaluación y tu informe no tienen coste.
        </p>
        <div className="text-center">
          <LoginLink />
        </div>

        {(errorEntries.length > 0 || serverError) && (
          <div
            ref={summaryRef}
            tabIndex={-1}
            role="alert"
            className="border-l-4 border-red-500 bg-red-50 dark:bg-slate-900 p-4 rounded focus:outline-none focus:ring-2 focus:ring-red-400"
          >
            <h2 className="font-bold text-red-800 dark:text-red-200 mb-2">Hay un problema</h2>
            {serverError && <p className="text-sm text-red-700 dark:text-red-300 mb-2">{serverError}</p>}
            <ul className="list-disc list-inside text-sm space-y-1">
              {errorEntries
                .filter(([, err], i, arr) => !(err.message === CHANNEL_MSG && arr.findIndex(([, e2]) => e2.message === CHANNEL_MSG) !== i))
                .map(([field, err]) => (
                <li key={field}>
                  <a href={`#${field}`} className="text-red-700 dark:text-red-300 underline">
                    {err.message === CHANNEL_MSG ? 'Medio de contacto' : fieldLabels[field]}: {err.message}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div>
          <label htmlFor="firstName" className="block font-medium dark:text-gray-200">
            Nombre
          </label>
          <input
            id="firstName"
            type="text"
            autoComplete="given-name"
            placeholder="Ej. Juan"
            {...register('firstName', { required: 'El nombre es obligatorio' })}
            className={`input mt-1 w-full dark:bg-gray-700 dark:border-gray-600 dark:text-white ${errors.firstName ? 'border-red-500' : ''}`}
            aria-invalid={errors.firstName ? "true" : "false"}
            aria-describedby={errors.firstName ? "firstName-error" : undefined}
          />
          {errors.firstName && (
            <p id="firstName-error" className="text-red-600 dark:text-red-400 mt-1 text-sm font-medium">{errors.firstName.message}</p>
          )}
        </div>

        <div>
          <label htmlFor="lastName" className="block font-medium dark:text-gray-200">
            Apellidos
          </label>
          <input
            id="lastName"
            type="text"
            autoComplete="family-name"
            placeholder="Ej. García Pérez"
            {...register('lastName', { required: 'Los apellidos son obligatorios' })}
            className={`input mt-1 w-full dark:bg-gray-700 dark:border-gray-600 dark:text-white ${errors.lastName ? 'border-red-500' : ''}`}
            aria-invalid={errors.lastName ? "true" : "false"}
            aria-describedby={errors.lastName ? "lastName-error" : undefined}
          />
          {errors.lastName && (
            <p id="lastName-error" className="text-red-600 dark:text-red-400 mt-1 text-sm font-medium">{errors.lastName.message}</p>
          )}
        </div>

        <fieldset className="border border-gray-200 dark:border-gray-600 rounded-lg p-4 space-y-4">
          <legend className="font-medium px-1 dark:text-gray-200">¿Cómo quieres recibir tu informe?</legend>
          <p className="text-sm text-gray-600 dark:text-gray-400">
            Deja al menos un medio de contacto: correo o WhatsApp. Solo lo usaremos para enviarte tu informe y ayudarte a volver a tu evaluación.
          </p>

          <div>
            <label htmlFor="email" className="block font-medium dark:text-gray-200">
              Correo electrónico
            </label>
            <input
              id="email"
              type="email"
              autoComplete="email"
              inputMode="email"
              placeholder="nombre@correo.com"
              {...register('email', {
                validate: (v) => {
                  if (!v.trim() && !getValues('whatsapp')?.trim()) return CHANNEL_MSG;
                  return !v.trim() || EMAIL_PATTERN.test(v.trim()) || 'Escribe un correo válido, por ejemplo nombre@correo.com.';
                },
              })}
              className={`input mt-1 w-full dark:bg-gray-700 dark:border-gray-600 dark:text-white ${errors.email ? 'border-red-500' : ''}`}
              aria-invalid={errors.email ? "true" : "false"}
              aria-describedby={errors.email ? "email-error" : "email-help"}
            />
            <p id="email-help" className="text-sm text-gray-600 dark:text-gray-400 mt-1">
              Te enviaremos tu informe y el enlace para volver a tu evaluación.
            </p>
            {errors.email && (
              <p id="email-error" className="text-red-600 dark:text-red-400 mt-1 text-sm font-medium">{errors.email.message}</p>
            )}
          </div>

          <div>
            <label htmlFor="whatsapp" className="block font-medium dark:text-gray-200">
              WhatsApp
            </label>
            <input
              id="whatsapp"
              type="tel"
              autoComplete="tel"
              inputMode="tel"
              placeholder="+34 600 000 000"
              {...register('whatsapp', {
                validate: (v) => {
                  if (!v.trim() && !getValues('email')?.trim()) return CHANNEL_MSG;
                  return !v.trim() || E164_PATTERN.test(normalizeWhatsapp(v.trim())) || 'Escribe tu WhatsApp en formato internacional, por ejemplo +34 600 000 000.';
                },
              })}
              className={`input mt-1 w-full dark:bg-gray-700 dark:border-gray-600 dark:text-white ${errors.whatsapp ? 'border-red-500' : ''}`}
              aria-invalid={errors.whatsapp ? "true" : "false"}
              aria-describedby={errors.whatsapp ? "whatsapp-error" : "whatsapp-help"}
            />
            <p id="whatsapp-help" className="text-sm text-gray-600 dark:text-gray-400 mt-1">
              Te enviaremos tu informe por WhatsApp. Formato: +34 600 000 000.
            </p>
            {errors.whatsapp && (
              <p id="whatsapp-error" className="text-red-600 dark:text-red-400 mt-1 text-sm font-medium">{errors.whatsapp.message}</p>
            )}
          </div>
        </fieldset>

        <div className="flex items-start mt-2">
          <input
            id="dataConsent"
            type="checkbox"
            {...register('dataConsent', { required: 'Debes aceptar la política de privacidad.' })}
            className="mt-1 mr-2 w-6 h-6 min-w-6 text-blue-600 bg-gray-100 border-gray-300 rounded focus:ring-blue-500 dark:focus:ring-blue-600 dark:ring-offset-gray-800 dark:bg-gray-700 dark:border-gray-600"
            aria-invalid={errors.dataConsent ? "true" : "false"}
            aria-describedby={errors.dataConsent ? "dataConsent-error" : undefined}
          />
          <label htmlFor="dataConsent" className="text-sm select-none dark:text-gray-300">
            He leído y acepto la{' '}
            <Link
              to="/privacidad"
              className="text-blue-600 dark:text-blue-400 underline hover:text-blue-800 dark:hover:text-blue-300 focus:outline-none focus:ring-2 focus:ring-blue-500 rounded"
            >
              política de privacidad y el uso de mis datos personales
            </Link>.
          </label>
        </div>
        {errors.dataConsent && (
          <p id="dataConsent-error" className="text-red-600 dark:text-red-400 text-xs font-bold mt-1">{errors.dataConsent.message}</p>
        )}

        <button
          type="submit"
          disabled={submitting}
          aria-busy={submitting}
          className="w-full bg-blue-600 hover:bg-blue-700 disabled:opacity-60 disabled:cursor-not-allowed text-white py-3 mt-6 text-lg font-semibold rounded transition-colors focus:outline-none focus:ring-4 focus:ring-blue-300"
        >
          {submitting ? 'Enviando…' : 'Continuar al paso 2'}
        </button>
        <p aria-live="polite" className="sr-only">{submitting ? 'Enviando tus datos…' : ''}</p>

        {showDeleteData && (
          <div className="text-center">
            <DeleteDeviceDataButton
              onDeleted={() => {
                reset({ firstName: '', lastName: '', email: '', whatsapp: '', dataConsent: false });
                setExistingAccount(false);
                setPreviousSessionDismissed(true);
              }}
            />
          </div>
        )}
      </form>
    </div>
  );
}

export default DatosPersonalesPage;
