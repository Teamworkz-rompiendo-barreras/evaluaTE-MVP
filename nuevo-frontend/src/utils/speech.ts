// Lectura en voz alta con la voz del propio dispositivo (Web Speech API).
// No envía el texto a ningún servicio externo.

export function canSpeak(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

/** Trozos cortos: Chrome corta en silencio las lecturas largas de una vez. */
export function chunks(text: string, max = 180): string[] {
  const sentences = text.replace(/\s+/g, ' ').trim().match(/[^.!?…]+[.!?…]*\s*/g) ?? [];
  const out: string[] = [];
  let current = '';
  for (const sentence of sentences) {
    for (const piece of sentence.match(new RegExp(`.{1,${max}}(\\s|$)|\\S+`, 'g')) ?? []) {
      if (current && current.length + piece.length > max) {
        out.push(current.trim());
        current = '';
      }
      current += piece;
    }
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

/** Lee `text` en castellano. Corta cualquier lectura anterior. */
export function speak(text: string): void {
  if (!canSpeak() || !text.trim()) return;
  window.speechSynthesis.cancel();
  for (const part of chunks(text)) {
    const utterance = new SpeechSynthesisUtterance(part);
    utterance.lang = 'es-ES';
    utterance.rate = 0.95;
    window.speechSynthesis.speak(utterance);
  }
}

export function stopSpeaking(): void {
  if (canSpeak()) window.speechSynthesis.cancel();
}

const BLOCK = 'h1,h2,h3,h4,p,li,label,legend,button,a,dt,dd,th,td,figcaption,caption,summary,div';

/** Lo que se ve dentro de `root`, en orden, como frases que se pueden leer. */
export function screenText(root: Element | null): string {
  if (!root) return '';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  let block: Element | null = null;
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const parent = node.parentElement;
    const text = node.textContent?.replace(/\s+/g, ' ') ?? '';
    if (!parent || !text.trim()) continue;
    if (parent.closest('[aria-hidden="true"], [role="status"].sr-only, script, style, option, [data-no-read]')) continue;
    const style = window.getComputedStyle(parent);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    const owner = parent.closest(BLOCK);
    if (owner === block && parts.length) parts[parts.length - 1] += text;
    else parts.push(text);
    block = owner;
  }
  return parts
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => (/[.!?…:]$/.test(part) ? part : `${part}.`))
    .join(' ');
}
