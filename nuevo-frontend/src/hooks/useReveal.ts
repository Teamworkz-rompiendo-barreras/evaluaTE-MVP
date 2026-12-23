import { useEffect, useRef } from 'react';

/**
 * Hace aparecer con suavidad, al llegar con el scroll, los elementos
 * `.reveal` del contenedor. Solo si la persona no ha pedido menos
 * movimiento; sin JavaScript o sin soporte, todo se ve desde el principio.
 */
export function useReveal<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const root = ref.current;
    if (!root || typeof IntersectionObserver === 'undefined') return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const items = Array.from(root.querySelectorAll<HTMLElement>('.reveal'));
    root.classList.add('reveal-on');
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        }
      },
      { rootMargin: '0px 0px -8% 0px' },
    );
    items.forEach((item) => observer.observe(item));
    return () => {
      observer.disconnect();
      root.classList.remove('reveal-on');
    };
  }, []);
  return ref;
}
