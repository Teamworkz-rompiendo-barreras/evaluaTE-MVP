// src/components/ProgressBar.tsx
import React from 'react';

interface ProgressBarProps {
  /** Posición actual: «Paso 1 de 2», «Situación 3 de 5». */
  current: number;
  total: number;
  /** Nombre de la unidad. Por defecto, «Paso». */
  label?: string;
  /** Texto visible completo, si no sirve «{label} {current} de {total}». */
  text?: string;
  /** Cuánto se rellena la barra (de 0 a `total`). Por defecto, `current`. */
  value?: number;
  /** Muestra el texto encima de la barra. Por defecto, sí. */
  showPercentage?: boolean;
}

/**
 * Barra de progreso en el violeta de marca. El texto visible es también
 * lo que oye un lector de pantalla (`aria-valuetext`).
 */
const ProgressBar: React.FC<ProgressBarProps> = ({
  current,
  total,
  label,
  text,
  value,
  showPercentage = true,
}) => {
  const safeTotal = total > 0 ? total : 1;
  const filled = Math.max(0, Math.min(safeTotal, value ?? current));
  const percent = Math.round((filled / safeTotal) * 100);
  const noun = label && label.trim() ? label.trim() : 'Paso';
  const visibleText = text ?? `${noun} ${current} de ${total}`;

  return (
    <div className="mb-4 w-full">
      {showPercentage && (
        <p className="mb-2 text-base font-semibold text-gray-700" aria-hidden="true">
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
        className="h-3 w-full overflow-hidden rounded-full bg-gray-200"
      >
        <div
          className="h-3 rounded-full bg-brand-600 transition-all duration-300 ease-in-out dark:bg-brand-400"
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
};

export default ProgressBar;
