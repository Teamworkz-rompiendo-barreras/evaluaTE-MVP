/**
 * Forma de un correo: algo@dominio.tld, sin espacios ni los signos que
 * pueden alterar una cabecera de correo. Es la misma regla del servidor.
 */
export const EMAIL_PATTERN = /^[^\s@,;:<>()[\]\\"]+@[^\s@,;:<>()[\]\\"]+\.[^\s@,;:<>()[\]\\".]{2,}$/;

/** Quita espacios de los extremos y los repetidos por dentro. */
export const cleanName = (value: string): string => value.trim().replace(/\s+/g, ' ');
