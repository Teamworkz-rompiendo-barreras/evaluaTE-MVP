import React from 'react';

interface ProgressBarProps {
  /** Posición actual: «Paso 1 de 2», «Situación 3 de 5». */
  current: number;
  total: number;
  /** Texto visible completo, si no sirve «Paso {current} de {total}». */
  text?: string;
  /** Cuánto se rellena la barra (de 0 a `total`). Por defecto, `current`. */
  value?: number;
  /** Muestra el texto encima de la barra. Por defecto, sí. */
  showText?: boolean;
  /** Sobre fondo marino: texto blanco y relleno amarillo. */
  onNavy?: boolean;
}

/**
 * Barra de progreso en el violeta de marca. El texto visible es también
 * lo que oye un lector de pantalla (`aria-valuetext`).
 */
const ProgressBar: React.FC<ProgressBarProps> = ({
  current,
  total,
  text,
  value,
  showText = true,
  onNavy = false,
}) => {
  const safeTotal = total > 0 ? total : 1;
  const filled = Math.max(0, Math.min(safeTotal, value ?? current));
  const percent = Math.round((filled / safeTotal) * 100);
  const visibleText = text ?? `Paso ${current} de ${total}`;

  return (
    <div className="mb-4 w-full">
      {showText && (
        <p className={`mb-2 text-base font-semibold ${onNavy ? 'text-white' : 'text-gray-700'}`} aria-hidden="true">
          {visibleText}
        </p>
      )}
      <div
        role="progressbar"
        aria-label="Progreso"
        aria-valuemin={0}
        aria-valuemax={safeTotal}
        aria-valuenow={filled}
        aria-valuetext={visibleText}
        className={`h-3 w-full overflow-hidden rounded-full ${onNavy ? 'bg-white/25' : 'bg-gray-200'}`}
      >
        <div
          className={`h-3 rounded-full transition-all duration-300 ease-in-out ${onNavy ? 'bg-teamworkz-yellow' : 'bg-brand-600 dark:bg-brand-400'}`}
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
};

export default ProgressBar;
