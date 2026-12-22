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
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  whatsapp?: string | null;
}

export function hasRegistrationContact(personal: RegistrationContactLike): boolean {
  return Boolean(personal.firstName?.trim() && personal.lastName?.trim());
}

export function registrationResumePath(
  personal: RegistrationContactLike,
): '/register/preferences' | '/register/contact' {
  return hasRegistrationContact(personal) ? '/register/preferences' : '/register/contact';
}

/**
 * EV-41: contacto de la cuenta para sembrar el estado local.
 *
 * La cuenta guarda nombre, apellidos y correo desde el registro,
 * pero el paso 1 solo prerrellenaba desde el estado local del
 * dispositivo. En un navegador sin ese estado (dispositivo nuevo,
 * estado reiniciado o snapshot apartado en recuperación), una
 * sesión válida volvía al paso 1 en blanco y pedía otra vez datos
 * ya dados. Con la identidad verificada, los huecos locales se
 * completan desde la propia cuenta; nunca se pisa un dato local
 * presente ni se mezcla un contacto que contradiga el de la
 * cuenta.
 */
export function accountContactToSeed(
  personal: RegistrationContactLike,
  account: RegistrationContactLike,
): { firstName: string; lastName: string; email: string; whatsapp: string } | null {
  const local = {
    firstName: personal.firstName?.trim() ?? '',
    lastName: personal.lastName?.trim() ?? '',
    email: personal.email?.trim() ?? '',
    whatsapp: personal.whatsapp?.trim() ?? '',
  };
  const own = {
    firstName: account.firstName?.trim() ?? '',
    lastName: account.lastName?.trim() ?? '',
    email: account.email?.trim() ?? '',
    whatsapp: account.whatsapp?.trim() ?? '',
  };
  const digits = (value: string) => value.replace(/\D/g, '').replace(/^00/, '');
  if (local.email && own.email && local.email.toLowerCase() !== own.email.toLowerCase()) return null;
  if (local.whatsapp && own.whatsapp && digits(local.whatsapp) !== digits(own.whatsapp)) return null;

  // El nombre solo se completa si falta entero o si la parte
  // presente ya es la de la cuenta: no se mezcla el nombre de una
  // persona con los apellidos de otra.
  const namesCompatible =
    (!local.firstName || !own.firstName || local.firstName === own.firstName) &&
    (!local.lastName || !own.lastName || local.lastName === own.lastName);
  const seeded = {
    firstName: local.firstName || (namesCompatible ? own.firstName : ''),
    lastName: local.lastName || (namesCompatible ? own.lastName : ''),
    email: local.email || own.email,
    whatsapp: local.whatsapp || own.whatsapp,
  };
  // Sin canal de contacto no hay identidad que sembrar: el nombre
  // solo no prueba de quién es el estado local.
  if (!seeded.email && !seeded.whatsapp) return null;
  const changed =
    seeded.firstName !== local.firstName ||
    seeded.lastName !== local.lastName ||
    seeded.email !== local.email ||
    seeded.whatsapp !== local.whatsapp;
  return changed ? seeded : null;
}
