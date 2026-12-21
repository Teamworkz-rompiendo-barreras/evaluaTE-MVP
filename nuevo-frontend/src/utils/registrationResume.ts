/**
 * EV-25: a qué paso del registro vuelve una cuenta con sesión cuyo
 * registro aún no está completo.
 *
 * Con datos de contacto guardados, la reanudación es el paso 2
 * (preferencias): devolver a la persona al paso 1 la hacía repetir
 * un formulario ya enviado y, con snapshots legacy, entrar en un
 * bucle silencioso. Sin datos de contacto, el paso 1 es el inicio.
 */

export interface RegistrationContactLike {
  firstName?: string;
  lastName?: string;
}

export function hasRegistrationContact(personal: RegistrationContactLike): boolean {
  return Boolean(personal.firstName?.trim() && personal.lastName?.trim());
}

export function registrationResumePath(
  personal: RegistrationContactLike,
): '/register/preferences' | '/register/contact' {
  return hasRegistrationContact(personal) ? '/register/preferences' : '/register/contact';
}
