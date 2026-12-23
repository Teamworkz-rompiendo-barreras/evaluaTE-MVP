/** Forma mínima de un correo: algo@dominio.tld. */
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Quita espacios de los extremos y los repetidos por dentro. */
export const cleanName = (value: string): string => value.trim().replace(/\s+/g, ' ');
