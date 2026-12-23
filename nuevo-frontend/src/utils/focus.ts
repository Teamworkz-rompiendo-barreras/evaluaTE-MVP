/**
 * Para `ref`: lleva el foco al elemento en cuanto aparece. Al ser una
 * función fija, React solo la llama al montar y al desmontar.
 */
export function focusOnMount(element: HTMLElement | null): void {
  element?.focus();
}
