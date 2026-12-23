import React, { useEffect, useRef, useState } from "react";

import { useForm, SubmitHandler } from 'react-hook-form';
import { useStore } from 'react-redux';
import { useAppDispatch, useAppSelector } from '../app/hooks';
import type { RootState } from '../app/store';
import { saveContact, startSession } from '../features/personal/personalSlice';
import { useNavigate, Link } from 'react-router-dom';
import { LoadingScreen } from '../components/AppShell';
import { EMAIL_PATTERN, cleanName } from '../utils/validation';
import { apiErrorMessage, apiFetch } from '../utils/api';
import { clearFlashNotice, readFlashNotice } from '../utils/flashNotice';
import { contactKeyFor, contactsContradict, contactsMatch, newSessionId, storeToken, getStoredToken, getTokenInfo, clearToken } from '../utils/session';
import { resetEvaluationState, wipeLocalEvaluation } from '../utils/evaluationReset';
import { buildSnapshot } from '../utils/progressSync';
import { contactFormResetAction, isOwnSessionResubmit, shouldKeepLocalStateOnResubmit, shouldShowPreviousSessionBanner, latchPreviousSessionBanner } from '../utils/registrationIdentity';
import { hasRegistrationContact } from '../utils/registrationResume';
import { usePageTitle } from '../hooks/usePageTitle';

import DeleteDeviceDataButton from '../components/DeleteDeviceDataButton';
import { useAuth } from '../context/AuthContext';
import { RecoveryCodeSave } from '../components/RecoveryCodePanel';
import { BreakableText } from '../components/BreakableText';
import { WaitNotice } from '../components/WaitNotice';
import { retryAfter, useCountdown } from '../hooks/useCountdown';

type ContactForm = {
  firstName: string;
  lastName: string;
  email: string;
  whatsapp: string;
  dataConsent: boolean;
};


const TOO_SOON = 'Has pedido un código hace muy poco.';
const CHANNEL_MSG = 'Escribe tu correo electrónico. Lo usamos para enviarte el código con el que entras.';


const DatosPersonalesPage: React.FC = () => {
  usePageTitle('Tus datos · Paso 1 de 2 · EvalúaTE');
  const dispatch = useAppDispatch();
  const store = useStore<RootState>();
  // Se llega aquí con este aviso justo después de borrar los datos.
  const [justDeleted] = useState(() => readFlashNotice() === 'datos-borrados');
  useEffect(() => {
    if (justDeleted) clearFlashNotice();
  }, [justDeleted]);
  const navigate = useNavigate();
  const current = useAppSelector(state => state.personal);
  const completedGames = useAppSelector(state => state.game.completedGames);
  const [submitting, setSubmitting] = useState(false);
  // Registro a la espera del código enviado al correo.
  const [pending, setPending] = useState<{ data: ContactForm; devCode?: string } | null>(null);
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState('');
  const [resent, setResent] = useState(false);
  const resend = useCountdown();
  // Terminada la espera, el aviso de «hace muy poco» ya no es verdad.
  useEffect(() => {
    if (resend.left === 0) setServerError((text) => (text === TOO_SOON ? '' : text));
  }, [resend.left]);
  const codeRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (pending) codeRef.current?.focus();
  }, [pending]);
  const { signIn } = useAuth();
  // Código de recuperación recién emitido: mientras se muestra, la persona
  // acaba de registrarse aquí y los avisos de «sesión anterior» y de
  // «ya tienes cuenta» no le corresponden.
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  const [afterCode, setAfterCode] = useState('/register/preferences');
  const justRegistered = submitting || Boolean(recoveryCode);
  // EV-23: los datos guardados solo son «de esta persona» si hay un
  // token válido cuyo titular es la sesión guardada. Sin eso, son de
  // una sesión anterior (quizá de otra persona en este dispositivo)
  // y el formulario no debe prerrellenarse con ellos.
  // EV-29: además, el contacto guardado no debe contradecir el de
  // la cuenta: un sessionId sellado sobre campos de otra persona
  // no convierte esos campos en propios.
  const tokenInfo = getTokenInfo(getStoredToken());
  const { recoveryNeeded, syncPending, syncFailed, retrySync, identityVerified, loading: authLoading, saveError, syncNow, adoptAccount, account } = useAuth();
  const signedIn = Boolean(tokenInfo && !tokenInfo.expired);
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
      Boolean(current.report) ||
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
    hasPreviousSessionData: hasPreviousSessionData && !justRegistered,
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
    navigate(current.completed ? '/games' : '/register/preferences');
  };
  const [serverError, setServerError] = useState('');
  const summaryRef = useRef<HTMLDivElement>(null);

  const { register, handleSubmit, setError, reset, formState: { errors, isDirty } } = useForm<ContactForm>({
    // El foco va al resumen de errores, que enlaza a cada campo.
    shouldFocusError: false,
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
    resetEvaluationState(dispatch);
    // EV-29: empezar de nuevo también cierra la sesión de forma
    // explícita (antes el token se borraba en silencio y el
    // estado de autenticación quedaba obsoleto, con subidas y
    // avisos de una sesión que ya no existía).
    clearToken();
    await wipeLocalEvaluation();
    reset({ firstName: '', lastName: '', email: '', whatsapp: '', dataConsent: false });
    setPreviousSessionDismissed(true);
    // El aviso desaparece con el botón dentro: el foco sigue al formulario.
    window.setTimeout(() => document.getElementById('firstName')?.focus(), 50);
  };

  const focusSummary = () => {
    window.setTimeout(() => summaryRef.current?.focus(), 50);
  };

  const onSubmit: SubmitHandler<ContactForm> = async (data) => {
    setServerError('');
    const email = data.email.trim();
    // Sin WhatsApp (2026-12-22): el correo es el canal de acceso.
    // El número antiguo, si la cuenta lo tenía, se conserva solo
    // para reconocer la identidad local durante la migración; no
    // se pide, no se muestra y no se envía como canal nuevo.
    const whatsapp = hasValidIdentity ? (current.whatsapp || '') : '';

    if (!email) {
      setError('email', { type: 'manual', message: CHANNEL_MSG });
      focusSummary();
      return;
    }
    if (!EMAIL_PATTERN.test(email)) {
      setError('email', { type: 'manual', message: 'Escribe un correo válido, por ejemplo nombre@correo.com.' });
      focusSummary();
      return;
    }

    setSubmitting(true);
    try {
      const storedToken = getStoredToken();
      // Con límite de tiempo: si el servidor no responde, el botón no
      // se queda en «Guardando…» sin salida.
      const response = await apiFetch('/api/register/contact', {
        method: 'POST',
        // EV-23: permite al servidor distinguir un reenvío con
        // sesión propia de un registro con contacto ajeno.
        token: storedToken,
        body: JSON.stringify({
          firstName: cleanName(data.firstName),
          lastName: cleanName(data.lastName),
          email,
          dataConsent: data.dataConsent,
        }),
      });

      if (response.status === 422) {
        const payload = await response.json().catch(() => ({}));
        const fieldErrors: Record<string, string> = payload?.errors ?? {};
        (Object.keys(fieldErrors) as Array<keyof ContactForm>).forEach((field) => {
          if (field in data) setError(field, { type: 'server', message: fieldErrors[field] });
        });
        setServerError(fieldErrors['contact'] || 'Revisa los campos marcados.');
        focusSummary();
        return;
      }
      const wait = retryAfter(response);
      if (wait) {
        resend.start(wait);
        setServerError(TOO_SOON);
        focusSummary();
        return;
      }
      if (response.status === 429) {
        setServerError(await apiErrorMessage(response, 'Has hecho demasiados intentos. Espera un rato y vuelve a probar.'));
        focusSummary();
        return;
      }
      if (!response.ok) {
        throw new Error('server');
      }

      const result = await response.json().catch(() => ({}));

      if (result?.status === 'codigo_enviado') {
        setPending({ data, devCode: result.dev_code });
        resend.start(60);
        setCode('');
        setCodeError('');
        return;
      }

      await finishRegistration(result, data, storedToken, whatsapp);
    } catch {
      setServerError('No hemos podido conectar con el servidor. Comprueba tu conexión e inténtalo de nuevo: tus datos siguen en el formulario.');
      focusSummary();
    } finally {
      setSubmitting(false);
    }
  };

  const finishRegistration = async (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    result: any, data: ContactForm, storedToken: string | null, whatsapp: string,
  ) => {
      const email = data.email.trim();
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
        resetEvaluationState(dispatch);
      }

      dispatch(saveContact({
        firstName: cleanName(data.firstName),
        lastName: cleanName(data.lastName),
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
          const putResp = await apiFetch('/api/progress', {
            method: 'PUT',
            token: result.access_token,
            body: JSON.stringify(buildSnapshot(snapshotState)),
          });
          if (!putResp.ok) {
            console.error('[EvalúaTE] La subida inmediata del paso 1 no se guardó; la sincronización verificada lo reintentará.');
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
        storeToken(result.access_token);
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
          local.firstName === cleanName(data.firstName) &&
          local.lastName === cleanName(data.lastName) &&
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
      if (result?.recovery_code) {
        setRecoveryCode(result.recovery_code);
        return;
      }
      navigate('/register/preferences');
  };

  const confirmCode = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!pending) return;
    const digits = code.replace(/\D/g, '');
    if (digits.length !== 6) {
      setCodeError('Escribe las 6 cifras del código.');
      codeRef.current?.focus();
      return;
    }
    setSubmitting(true);
    setCodeError('');
    try {
      const email = pending.data.email.trim();
      const response = await apiFetch('/api/auth/verify-code', {
        method: 'POST', body: JSON.stringify({ email, code: digits }),
      });
      if (!response.ok) {
        setCodeError(await apiErrorMessage(response, 'El código no es correcto o ha caducado. Pide otro.'));
        codeRef.current?.focus();
        return;
      }
      const session = await response.json();
      // Si la cuenta ya tenía una evaluación, se entra en ella tal
      // como está: lo recién escrito no la pisa.
      const saved = await apiFetch('/api/progress', { token: session.access_token });
      if (!saved.ok) throw new Error('server');
      const stored = await saved.json();
      if ((stored?.version ?? 0) > 0) {
        await signIn(session.access_token, session.account);
        if (session.recovery_code) {
          setPending(null);
          setAfterCode('/games');
          setRecoveryCode(session.recovery_code);
        } else {
          navigate('/games');
        }
        return;
      }
      setPending(null);
      await finishRegistration({ ...session, user_id: session.account.id }, pending.data, null, '');
    } catch {
      setCodeError('No hemos podido conectar con el servidor. Inténtalo de nuevo.');
    } finally {
      setSubmitting(false);
    }
  };

  const resendCode = async () => {
    if (!pending) return;
    setResent(false);
    await onSubmit(pending.data);
    setResent(true);
  };

  const errorEntries = Object.entries(errors) as Array<[keyof ContactForm, { message?: string }]>;
  const fieldLabels: Record<keyof ContactForm, string> = {
    firstName: 'Nombre',
    lastName: 'Apellidos',
    email: 'Correo electrónico',
    whatsapp: 'Correo electrónico',
    dataConsent: 'Privacidad',
  };

  // Código recién emitido: nada puede taparlo, porque solo se enseña una vez.
  if (recoveryCode) {
    return (
      <div className="mx-auto w-full max-w-xl px-4 py-8">
        <p className="kicker">Paso 1 de 2</p>
        <h1 className="mb-4">Tu cuenta está creada</h1>
        <RecoveryCodeSave
          code={recoveryCode}
          onConfirmed={() => navigate(afterCode)}
          confirmLabel={afterCode === '/games' ? 'Ya lo he guardado, ir a mis actividades' : 'Ya lo he guardado, seguir al paso 2'}
        />
      </div>
    );
  }

  // Con sesión de cuenta y la identidad aún sin comprobar no se
  // muestra el formulario (el estado guardado podría ser de otra
  // cuenta). Si la persona ya está escribiendo, se mantiene.
  if (tokenInfo?.isAccount && !tokenInfo.expired &&
      (authLoading || syncPending || !identityVerified) &&
      !isDirty && !submitting) {
    if (syncFailed) {
      return (
        <div className="mx-auto w-full max-w-xl px-4 py-8">
          <div className="card space-y-4" role="alert">
            <h1>No hemos podido comprobar tu sesión</h1>
            <p>
              Tu sesión sigue abierta y tus datos guardados no se han perdido, pero ahora no
              podemos recuperar tu evaluación. Revisa tu conexión e inténtalo otra vez.
            </p>
            <button type="button" onClick={retrySync} className="btn btn-primary">
              Volver a intentarlo
            </button>
          </div>
        </div>
      );
    }
    return <LoadingScreen label="Recuperando tu evaluación…" />;
  }


  if (pending) {
    return (
      <div className="mx-auto w-full max-w-xl px-4 py-8">
        <form onSubmit={confirmCode} className="card space-y-6" noValidate>
          <div>
            <p className="kicker">Paso 1 de 2</p>
            <h1 className="mb-2">Revisa tu correo</h1>
            <p>
              Hemos enviado un código de 6 cifras a <strong><BreakableText value={pending.data.email.trim()} /></strong>.
              Escríbelo aquí. Si no lo ves, mira en la carpeta de correo no deseado.
            </p>
            {pending.devCode && <p className="field-help">Código de desarrollo: <span data-testid="dev-code">{pending.devCode}</span></p>}
          </div>
          {serverError && <p className="alert alert-error" role="alert">{serverError}</p>}
          <div>
            <label htmlFor="codigo" className="field-label">Código de 6 cifras</label>
            <input
              id="codigo" ref={codeRef} type="text" inputMode="numeric" autoComplete="one-time-code"
              maxLength={12} value={code} onChange={(event) => setCode(event.target.value)}
              aria-required="true" aria-invalid={Boolean(codeError)}
              aria-describedby={codeError ? 'codigo-error' : undefined}
            />
            {codeError && <p id="codigo-error" className="field-error" role="alert">{codeError}</p>}
          </div>
          <button type="submit" disabled={submitting} aria-busy={submitting} className="btn btn-primary w-full">
            {submitting ? 'Comprobando…' : 'Comprobar el código'}
          </button>
          <p role="status" className="sr-only">{resent && !serverError ? 'Te hemos enviado otro código.' : ''}</p>
          <div className="flex flex-col gap-3 sm:flex-row sm:justify-between">
            <button type="button" className="btn-link" disabled={submitting || resend.left > 0} onClick={() => void resendCode()}>
              Enviarme otro código
            </button>
            <button type="button" className="btn-link" onClick={() => { setPending(null); setServerError(''); }}>
              Cambiar el correo
            </button>
          </div>
          <WaitNotice left={resend.left} />
        </form>
      </div>
    );
  }

  const invalid = (field: keyof ContactForm) => Boolean(errors[field]);
  const emailLocked = Boolean(hasValidIdentity && account?.email);

  return (
    <div className="mx-auto w-full max-w-xl px-4 py-8">
      <form onSubmit={handleSubmit(onSubmit, focusSummary)} className="card space-y-6" noValidate>
        <div>
          <p className="kicker">Paso 1 de 2</p>
          <h1 tabIndex={-1} className="mb-2">Tus datos de contacto</h1>
          <p>Es gratis. Todos los campos son obligatorios.</p>
          {!signedIn && (
            <p className="mt-2">
              ¿Ya te registraste? <Link to="/acceso" className="font-semibold">Entra con tu correo</Link>
            </p>
          )}
        </div>

        {justDeleted && (
          <p className="alert alert-ok" role="status">
            <strong>Hemos borrado tus datos.</strong> Si quieres, puedes empezar de nuevo.
          </p>
        )}

        {isResumingOwnRegistration && (
          <div className="alert alert-info space-y-3" role="status">
            <p>
              <strong>Ya tienes cuenta.</strong> Tus datos de contacto están guardados. Solo te falta el paso 2.
            </p>
            {hasRegistrationContact(current) && (
              <button type="button" onClick={() => navigate('/register/preferences')} className="btn btn-primary">
                Seguir al paso 2
              </button>
            )}
          </div>
        )}

        {saveError && !serverError && (
          <p className="alert alert-warn" role="alert">
            <strong>Todavía no hemos podido guardar tu progreso en tu cuenta.</strong> Sigue en este
            dispositivo y lo reintentamos solos. Revisa tu conexión.
          </p>
        )}

        {showRecoveryNotice && (
          <p className="alert alert-info" role="status">
            <strong>No hemos podido recuperar lo que tenías guardado.</strong> Tu cuenta sigue
            siendo tuya. Rellena otra vez tus datos y tus preferencias. Puede que tengas que repetir
            alguna actividad.
          </p>
        )}

        {previousSessionBannerShown && !previousSessionDismissed && (
          <div ref={bannerRef} tabIndex={-1} role="group" aria-labelledby="previous-session-title" className="alert alert-warn space-y-3">
            <p>
              <strong id="previous-session-title">En este dispositivo hay datos de una sesión anterior.</strong>{' '}
              Si eres otra persona, empieza de nuevo para no mezclar evaluaciones.
            </p>
            <div className="flex flex-col gap-3 sm:flex-row">
              <button type="button" onClick={handleStartFresh} className="btn btn-primary">
                Empezar de nuevo
              </button>
              <button type="button" onClick={handleContinuePrevious} className="btn btn-secondary">
                Seguir con mi evaluación
              </button>
            </div>
          </div>
        )}

        {account?.needsEmailMigration && (
          <p className="alert alert-warn" role="status">
            <strong>Añade tu correo para poder volver a tu evaluación.</strong> Escríbelo abajo y
            guarda. Tu evaluación se conserva y entrarás con un código que te enviamos por correo.
          </p>
        )}

        {(errorEntries.length > 0 || serverError) && (
          <div ref={summaryRef} tabIndex={-1} role="alert" className="alert alert-error">
            <h2 className="mb-1 text-lg">Revisa esto</h2>
            {serverError && <p>{serverError}</p>}
            {errorEntries.length > 0 && (
              <ul className="list-disc space-y-1 pl-5">
                {errorEntries.map(([field, err]) => (
                  <li key={field}>
                    <a href={`#${field === 'whatsapp' ? 'email' : field}`}>{fieldLabels[field]}: {err.message}</a>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div>
          <label htmlFor="firstName" className="field-label">Nombre</label>
          <input
            id="firstName"
            type="text"
            autoComplete="given-name"
            maxLength={100}
            {...register('firstName', { validate: (value) => Boolean(value.trim()) || 'Escribe tu nombre.' })}
            aria-required="true"
            aria-invalid={invalid('firstName')}
            aria-describedby={invalid('firstName') ? 'firstName-error' : undefined}
          />
          {errors.firstName && <p id="firstName-error" className="field-error">{errors.firstName.message}</p>}
        </div>

        <div>
          <label htmlFor="lastName" className="field-label">Apellidos</label>
          <input
            id="lastName"
            type="text"
            autoComplete="family-name"
            maxLength={100}
            {...register('lastName', { validate: (value) => Boolean(value.trim()) || 'Escribe tus apellidos.' })}
            aria-required="true"
            aria-invalid={invalid('lastName')}
            aria-describedby={invalid('lastName') ? 'lastName-error' : undefined}
          />
          {errors.lastName && <p id="lastName-error" className="field-error">{errors.lastName.message}</p>}
        </div>

        <div>
          <label htmlFor="email" className="field-label">Correo electrónico</label>
          <input
            id="email"
            type="email"
            autoComplete="email"
            inputMode="email"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={254}
            readOnly={emailLocked}
            {...register('email', {
              validate: (value) => {
                if (!value.trim()) return CHANNEL_MSG;
                return EMAIL_PATTERN.test(value.trim()) || 'Escribe un correo válido, por ejemplo nombre@correo.com.';
              },
            })}
            aria-required="true"
            aria-invalid={invalid('email')}
            aria-describedby={invalid('email') ? 'email-error email-help' : 'email-help'}
          />
          {errors.email && <p id="email-error" className="field-error">{errors.email.message}</p>}
          <p id="email-help" className="field-help">
            {emailLocked
              ? 'Es el correo de tu cuenta. Para cambiarlo, escríbenos a hola@teamworkz.co.'
              : 'Aquí te enviaremos el código para entrar. No lo usamos para nada más.'}
          </p>
        </div>

        <div>
          <label htmlFor="dataConsent" className="flex cursor-pointer items-start gap-3">
            <input
              id="dataConsent"
              type="checkbox"
              className="mt-0.5"
              {...register('dataConsent', { required: 'Marca la casilla para aceptar la política de privacidad.' })}
              aria-required="true"
              aria-invalid={invalid('dataConsent')}
              aria-describedby={invalid('dataConsent') ? 'dataConsent-error dataConsent-help' : 'dataConsent-help'}
            />
            <span>He leído y acepto la política de privacidad y el uso de mis datos personales.</span>
          </label>
          {errors.dataConsent && <p id="dataConsent-error" className="field-error">{errors.dataConsent.message}</p>}
          <p id="dataConsent-help" className="field-help">
            <a href="/privacidad" target="_blank" rel="noopener noreferrer">
              Leer la política de privacidad (se abre en otra pestaña)
            </a>
          </p>
        </div>

        <WaitNotice left={resend.left} />

        <button type="submit" disabled={submitting} aria-busy={submitting} className="btn btn-primary w-full">
          {submitting ? 'Guardando…' : 'Guardar y seguir al paso 2'}
        </button>
        <p role="status" className="sr-only">{submitting ? 'Guardando tus datos…' : ''}</p>

        {showDeleteData && (
          <div className="border-t border-gray-200 pt-4 text-center">
            <DeleteDeviceDataButton
              onDeleted={() => {
                reset({ firstName: '', lastName: '', email: '', whatsapp: '', dataConsent: false });
                setPreviousSessionDismissed(true);
              }}
            />
          </div>
        )}
      </form>
    </div>
  );
};

export default DatosPersonalesPage;
