import { useCallback, useEffect, useState } from 'react';

/** Segundos que pide esperar el servidor (429 con Retry-After), o 0. */
export function retryAfter(response: Response): number {
  if (response.status !== 429) return 0;
  const seconds = Number(response.headers.get('Retry-After'));
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : 0;
}

/** Cuenta atrás en segundos. Se calcula sobre el reloj, así no se atrasa
 *  si el navegador deja la pestaña en segundo plano. */
export function useCountdown() {
  const [until, setUntil] = useState(0);
  const [left, setLeft] = useState(0);
  const start = useCallback((seconds: number) => {
    setUntil(seconds > 0 ? Date.now() + seconds * 1000 : 0);
    setLeft(Math.max(0, Math.ceil(seconds)));
  }, []);

  useEffect(() => {
    if (!until) return;
    const timer = window.setInterval(() => {
      const rest = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      setLeft(rest);
      if (!rest) setUntil(0);
    }, 250);
    return () => window.clearInterval(timer);
  }, [until]);

  return { left, start };
}
