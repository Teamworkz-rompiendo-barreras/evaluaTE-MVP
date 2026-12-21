// src/components/ProtectedRoute.tsx
import React, { useMemo } from 'react';
import { useSelector } from 'react-redux';
import { Navigate, useLocation } from 'react-router-dom';
import type { RootState } from '@/app/store';
import { useSentry } from '../hooks/useSentry';
import { useAuth } from '../context/AuthContext';
import { hasRegistrationContact, registrationResumePath } from '../utils/registrationResume';
import { contactsContradict, contactsMatch, getTokenInfo } from '../utils/session';

interface Props {
  step: 'contact' | 'preferences' | 'games' | 'uploadCV' | 'resultados';
  children: React.ReactNode;
}

export default function ProtectedRoute({ step, children }: Props) {
  const location = useLocation();
  const personal = useSelector((state: RootState) => state.personal);
  const game = useSelector((state: RootState) => state.game);
  const { captureMessage, addContext } = useSentry();
  const { token, account, loading: authLoading, syncPending, identityVerified, recoveryNeeded } = useAuth();

  // Memoizar las verificaciones para evitar recálculos innecesarios
  const routeChecks = useMemo(() => {
    const hasContactData = hasRegistrationContact(personal);
    const hasPreferences = Boolean(
      personal.jobPreferences &&
      (
        typeof personal.jobPreferences === 'string'
          ? personal.jobPreferences.trim() !== ''
          : Array.isArray(personal.jobPreferences?.areas)
            ? personal.jobPreferences?.areas?.length > 0 && personal.jobPreferences?.areas?.[0]?.trim() !== ''
            : false
      )
    );
    const hasPersonalData = personal.completed;
    const hasCompletedAllGames = game.completedGames && game.completedGames.length >= 10;
    const hasCV = Boolean(personal.cvFile && personal.cvFile.fileName);

    return {
      hasContactData,
      hasPreferences,
      hasPersonalData,
      hasCompletedAllGames,
      hasCV,
      completedGames: game.completedGames.length,
    };
  }, [personal, game]);

  // Agregar contexto a Sentry solo cuando sea necesario
  React.useEffect(() => {
    if (import.meta.env.PROD) {
      addContext('protectedRoute', {
        step,
        pathname: location.pathname,
        ...routeChecks,
      });
    }
  }, [step, location.pathname, routeChecks, addContext]);

  // Función de redirección optimizada
  const redirectTo = React.useCallback((path: string) => {
    // Solo reportar redirecciones importantes en producción
    if (import.meta.env.PROD) {
      captureMessage(`Redirección de acceso: ${step} → ${path}`, 'info');
    }
    return <Navigate to={path} replace state={{ from: location }} />;
  }, [step, location, captureMessage]);

  // EV-15: sin sesión (cuenta o temporal) no se entra en la
  // evaluación: se va al acceso por código, que enlaza al registro
  // para quien aún no tiene cuenta.
  if (step !== 'contact') {
    const tokenInfo = getTokenInfo(token);
    const isAccountSession = Boolean(tokenInfo?.isAccount && !tokenInfo.expired);
    // EV-29/EV-34: con sesión de cuenta no se decide la ruta ni
    // se renderiza nada de la evaluación hasta probar que el
    // estado local es de esta cuenta (token, cuenta cargada e
    // identidad verificada deben coincidir). El estado
    // rehidratado tras recargar podría ser de otra cuenta.
    if (authLoading || (isAccountSession && (syncPending || !identityVerified || !account || account.id !== tokenInfo?.sub))) {
      return (
        <div className="flex items-center justify-center min-h-screen" role="status" aria-live="polite">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
          <span className="sr-only">Comprobando tu sesión…</span>
        </div>
      );
    }
    if (!token) {
      return <Navigate to="/acceso" replace state={{ from: location }} />;
    }
    if (isAccountSession && account) {
      // EV-34: en recuperación, la evaluación se retoma en el
      // paso 1; ninguna otra pantalla muestra estado local.
      if (recoveryNeeded) {
        return redirectTo('/register/contact');
      }
      // EV-34: el estado local debe ser exactamente el de la
      // cuenta (sessionId y contacto). Si no lo es, no se
      // renderiza: se vuelve al paso 1, donde la sincronización
      // lo descarta o lo sustituye con estado propio.
      const accountContacts = { email: account.email ?? '', whatsapp: account.whatsapp ?? '' };
      const localContacts = { email: personal.email ?? '', whatsapp: personal.whatsapp ?? '' };
      const contactProven = !routeChecks.hasContactData ||
        (contactsMatch(localContacts, accountContacts) && !contactsContradict(localContacts, accountContacts));
      if (personal.sessionId !== account.id || !contactProven) {
        return redirectTo('/register/contact');
      }
    }
  }

  // Lógica de protección por paso
  switch (step) {
    case 'contact':
      return <>{children}</>;

    case 'preferences':
      if (!routeChecks.hasContactData) {
        return redirectTo('/register/contact');
      }
      return <>{children}</>;

    case 'games':
      if (!routeChecks.hasPersonalData) {
        // EV-25: con sesión y contacto guardado, la reanudación es
        // el paso 2; el paso 1 solo cuando faltan los datos.
        return redirectTo(registrationResumePath(personal));
      }
      return <>{children}</>;

    case 'uploadCV':
      if (!routeChecks.hasPersonalData) {
        return redirectTo(registrationResumePath(personal));
      }
      if (!routeChecks.hasCompletedAllGames) {
        return redirectTo('/games');
      }
      if (routeChecks.hasCV) {
        return redirectTo('/resultados');
      }
      return <>{children}</>;

    case 'resultados':
      if (!routeChecks.hasPersonalData) {
        return redirectTo(registrationResumePath(personal));
      }
      if (!routeChecks.hasCompletedAllGames) {
        return redirectTo('/games');
      }
      if (!routeChecks.hasCV) {
        return redirectTo('/upload-cv');
      }
      return <>{children}</>;

    default:
      return redirectTo('/register/contact');
  }
}