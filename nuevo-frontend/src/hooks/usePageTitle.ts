import { useEffect } from 'react';

/** Título de la pestaña de cada pantalla. */
export function usePageTitle(title: string): void {
  useEffect(() => {
    document.title = title;
  }, [title]);
}
