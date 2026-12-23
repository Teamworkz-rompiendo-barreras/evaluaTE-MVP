import { useEffect, type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAppSelector } from '../app/hooks';
import { useAuth } from '../context/AuthContext';
import { isCvStepResolved } from '../features/personal/personalSlice';
import { allGamesCompleted } from '../config/gameNames';
import { hasRegistrationContact, registrationResumePath } from '../utils/registrationResume';
import { getTokenInfo, isLocalStateOfAccount } from '../utils/session';
import { withSentryLoaded } from '../sentry';

/** «Añadir mi CV» desde el informe llega con esta marca de ruta. */
function wantsToAddCv(state: unknown): boolean {
  return typeof state === 'object' && state !== null && (state as { addCv?: unknown }).addCv === true;
}

interface Props {
  step: 'preferences' | 'games' | 'uploadCV' | 'resultados';
  children: ReactNode;
}

export default function ProtectedRoute({ step, children }: Props) {
  const location = useLocation();
  const personal = useAppSelector((state) => state.personal);
  const completedGames = useAppSelector((state) => state.game.completedGames);
  const {
    token, account, loading: authLoading, syncPending, syncFailed, retrySync, identityVerified, recoveryNeeded,
  } = useAuth();

  const hasContactData = hasRegistrationContact(personal);
  const registrationDone = personal.completed;
  const allGamesDone = allGamesCompleted(completedGames);
  const cvStepResolved = isCvStepResolved(personal);

  // Contexto para los errores que lleguen a Sentry: solo en qué punto
  // del recorrido estaba la persona, ningún dato suyo.
  useEffect(() => {
    withSentryLoaded((sentry) => sentry.setContext('protectedRoute', {
      step,
      pathname: location.pathname,
      hasContactData,
      registrationDone,
      allGamesDone,
      cvStepResolved,
    }));
  }, [step, location.pathname, hasContactData, registrationDone, allGamesDone, cvStepResolved]);

  const redirectTo = (path: string) => <Navigate to={path} replace state={{ from: location }} />;

  const tokenInfo = getTokenInfo(token);
  const isAccountSession = Boolean(tokenInfo?.isAccount && !tokenInfo.expired);
  // EV-29/EV-34: con sesión de cuenta no se decide la ruta ni se
  // pinta nada de la evaluación hasta probar que el estado local es
  // de esta cuenta (token, cuenta cargada e identidad verificada
  // deben coincidir). El estado rehidratado tras recargar podría ser
  // de otra cuenta.
  if (authLoading || (isAccountSession && (syncPending || !identityVerified || !account || account.id !== tokenInfo?.sub))) {
    // EV-35/EV-36: agotados los reintentos, la espera termina en un
    // error con reintento manual, nunca en una espera sin salida.
    // Ningún dato de la evaluación se muestra sin verificar.
    if (isAccountSession && syncFailed) {
      return (
        <div className="mx-auto max-w-xl px-4 py-10">
          <div className="card">
            <h1 className="mb-4">No hemos podido comprobar tu sesión</h1>
            <div className="alert alert-error" role="alert">
              <p>
                Tu sesión sigue abierta, pero todavía no hemos podido recuperar tu evaluación.
                Lo que tienes guardado no se ha perdido. Revisa tu conexión y vuelve a intentarlo.
              </p>
            </div>
            <button type="button" onClick={retrySync} className="btn btn-primary mt-6">
              Volver a intentarlo
            </button>
          </div>
        </div>
      );
    }
    return (
      <div className="mx-auto max-w-xl px-4 py-10">
        <div className="card flex flex-col items-center gap-4 text-center" role="status">
          <span className="spinner" aria-hidden="true" />
          <h1 className="text-xl">Comprobando tu sesión…</h1>
        </div>
      </div>
    );
  }

  // EV-15: sin sesión no se entra en la evaluación: se va al acceso
  // por código, que enlaza al registro para quien aún no tiene cuenta.
  if (!token) {
    return redirectTo('/acceso');
  }

  if (isAccountSession && account) {
    // EV-34: en recuperación la evaluación se retoma en el paso 1, y
    // el estado local debe ser exactamente el de la cuenta. Si no lo
    // es, no se pinta: en el paso 1 la sincronización lo descarta o
    // lo sustituye por el propio.
    if (recoveryNeeded || !isLocalStateOfAccount(personal, account)) {
      return redirectTo('/register/contact');
    }
  }

  switch (step) {
    case 'preferences':
      if (!hasContactData) return redirectTo('/register/contact');
      return <>{children}</>;

    case 'games':
      // EV-25: con el contacto guardado se reanuda en el paso 2; el
      // paso 1 solo cuando faltan los datos.
      if (!registrationDone) return redirectTo(registrationResumePath(personal));
      return <>{children}</>;

    case 'uploadCV':
      if (!registrationDone) return redirectTo(registrationResumePath(personal));
      if (!allGamesDone) return redirectTo('/games');
      // Con el paso ya resuelto (documento en este dispositivo,
      // informe generado o «seguir sin currículum») se va al informe.
      // Un nombre de archivo sin contenido no lo resuelve: se entra
      // para volver a elegir el documento.
      // Salvo que se llegue desde el informe para añadir o cambiar el
      // documento: el informe actual sigue ahí hasta que haya otro.
      if (cvStepResolved && !wantsToAddCv(location.state)) return redirectTo('/resultados');
      return <>{children}</>;

    case 'resultados':
      if (!registrationDone) return redirectTo(registrationResumePath(personal));
      if (!allGamesDone) return redirectTo('/games');
      if (!cvStepResolved) return redirectTo('/upload-cv');
      return <>{children}</>;

    default:
      return redirectTo('/register/contact');
  }
}
