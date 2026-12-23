import React, { useMemo, useState } from 'react';
import { Volume2 } from 'lucide-react';
import type { GameOption, GameScene } from '../../types/game';
import { speak } from '../../utils/speech';
import { seededShuffle } from '../../utils/shuffle';

interface ChoiceSceneProps {
  scene: GameScene;
  /** Semilla del orden de las opciones: estable para cada persona y situación. */
  seed: string;
  /** Opción que la persona ya había elegido (al volver para cambiarla). */
  initialOptionId?: string;
  /** Muestra los botones «Escuchar» (lectura en voz alta activada). */
  audioEnabled: boolean;
  onComplete: (selectedOptionId: string) => void;
}

/**
 * Opciones como radios reales dentro de fieldset/legend: se responde
 * solo con teclado y lo anuncia un lector de pantalla. Elegir no avanza:
 * hay que pulsar «Guardar y seguir», así se puede cambiar antes de guardar.
 */
const ChoiceScene: React.FC<ChoiceSceneProps> = ({
  scene,
  seed,
  initialOptionId,
  audioEnabled,
  onComplete,
}) => {
  // El orden se baraja (en los datos la opción con más evidencia suele
  // ir la primera), pero con semilla: al volver a una situación las
  // opciones están en el mismo sitio.
  const options = useMemo<GameOption[]>(
    () => seededShuffle(Array.isArray(scene.options) ? scene.options : [], seed),
    [scene.options, seed],
  );

  const [selectedOption, setSelectedOption] = useState<string | null>(() =>
    initialOptionId && (scene.options ?? []).some((o) => o.id === initialOptionId)
      ? initialOptionId
      : null,
  );
  const [error, setError] = useState('');
  const errorId = `scene-${scene.id}-error`;

  const handleSave = () => {
    if (!selectedOption) {
      // Se vacía y se repone: pulsar otra vez vuelve a anunciar el aviso.
      setError('');
      window.setTimeout(() => setError('Elige una opción para seguir. No hay respuestas incorrectas.'), 0);
      return;
    }
    setError('');
    onComplete(selectedOption);
  };

  return (
    <div>
      <fieldset aria-describedby={error ? errorId : undefined}>
        <legend className="mb-3 text-lg font-bold text-gray-900">¿Qué harías?</legend>

        <div className="space-y-3">
          {options.map((option) => {
            const inputId = `scene-${scene.id}-option-${option.id}`;
            const checked = selectedOption === option.id;
            return (
              <div
                key={option.id}
                className={`flex items-stretch gap-2 rounded-2xl border-2 transition-colors ${
                  checked
                    ? 'border-brand-600 bg-brand-50 dark:border-brand-300'
                    : 'border-gray-300 bg-white'
                }`}
              >
                <label htmlFor={inputId} className="flex flex-1 cursor-pointer items-center gap-3 p-4">
                  <input
                    id={inputId}
                    type="radio"
                    name={`scene-${scene.id}`}
                    value={option.id}
                    checked={checked}
                    onChange={() => {
                      setSelectedOption(option.id);
                      setError('');
                    }}
                  />
                  <span className="text-base text-gray-900 sm:text-lg">{option.text}</span>
                </label>
                {audioEnabled && (
                  <button
                    type="button"
                    onClick={() => speak(option.text)}
                    className="btn-link shrink-0 self-center"
                    aria-label={`Escuchar la opción: ${option.text}`}
                  >
                    <Volume2 aria-hidden="true" size={22} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </fieldset>

      {error && (
        <p id={errorId} role="alert" className="field-error text-base">
          {error}
        </p>
      )}

      <div className="mt-6">
        <button type="button" onClick={handleSave} className="btn btn-primary w-full sm:w-auto">
          Guardar y seguir
        </button>
        <p className="mt-3 text-sm text-gray-600">
          Puedes cambiar tu elección antes de guardar. No hay tiempo límite.
        </p>
      </div>
    </div>
  );
};

export default ChoiceScene;
