import { Fragment } from 'react';

/**
 * Correo o código largo que solo puede partirse por sitios con sentido
 * (tras «@» o «-», antes de un punto): nunca deja una letra suelta.
 */
export function BreakableText({ value }: { value: string }) {
  const parts = value.split(/(?<=[@_-])|(?=\.)/);
  return (
    <span className="[overflow-wrap:anywhere]">
      {parts.map((part, index) => (
        <Fragment key={index}>
          {index > 0 && <wbr />}
          {part}
        </Fragment>
      ))}
    </span>
  );
}
