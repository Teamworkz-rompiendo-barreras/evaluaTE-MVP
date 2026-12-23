// En el rastro de clics, Sentry describe el elemento pulsado con sus
// atributos. En esta aplicación esos atributos pueden llevar lo que la
// persona escribió o eligió (nombre, respuesta, archivo), así que se
// quitan antes de enviar nada.
const TEXT_ATTRIBUTES = /\[(aria-label|title|alt|name|placeholder|value)="[^"]*"\]/g;

/** Quita de la descripción de un elemento los atributos con texto. */
export function scrubBreadcrumbMessage(message: string): string {
  return message.replace(TEXT_ATTRIBUTES, '');
}
