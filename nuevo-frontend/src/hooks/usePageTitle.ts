import { useEffect } from 'react';

/** EV-05: título de pestaña por pantalla. */
export function usePageTitle(title: string): void {
  useEffect(() => {
    const previous = document.title;
    document.title = title;
    return () => { document.title = previous; };
  }, [title]);
}
