import React, { useMemo, useState } from 'react';
import { GameScene, GameOption } from '../../types/game';
import { speak } from '../../utils/speech';

interface ChoiceSceneProps {
  scene: GameScene;
  onComplete: (selectedOptionId: string) => void;
  onHelpRequest: () => void;
  onAdaptation: (adaptation: string) => void;
  accessibility: {
    contrastLevel: 'normal' | 'high';
    fontScale: number;
    audioEnabled: boolean;
    visualHelp: boolean;
    timeExtensions: boolean;
  };
}

/**
 * EV-04: opciones como radios reales dentro de fieldset/legend.
 * Operable solo con teclado (Tab, flechas, Espacio, Enter) y anunciado
 * por lectores de pantalla. Seleccionar no avanza: hay que pulsar
 * «Guardar y seguir», así la respuesta es reversible antes de guardarla.
 */
const ChoiceScene: React.FC<ChoiceSceneProps> = ({
  scene,
  onComplete,
  accessibility
}) => {
  const [selectedOption, setSelectedOption] = useState<string | null>(null);
  const [error, setError] = useState('');

  const handleSave = () => {
    if (!selectedOption) {
      setError('Elige una opción para seguir. No hay respuestas incorrectas.');
      return;
    }
    setError('');
    onComplete(selectedOption);
  };

  const handleAudioPlay = (option: GameOption) => {
    if (accessibility.audioEnabled && option.text) speak(option.text);
  };

  // El orden de las opciones se baraja en cada escena. En los datos la
  // opción con más evidencia suele ir la primera: sin barajar, marcar
  // siempre la primera daba la banda más alta en todas las competencias.
  const options = useMemo(() => {
    const list = Array.isArray(scene.options) ? [...scene.options] : [];
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const a = list[i] as GameOption;
      list[i] = list[j] as GameOption;
      list[j] = a;
    }
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene.id]);

  return (
    <div className="choice-scene">
      <fieldset aria-describedby={error ? 'choice-error' : undefined}>
        <legend className="text-lg font-semibold mb-4 text-gray-900 dark:text-gray-100">
          ¿Qué harías?
        </legend>

        <div className="options-container space-y-4">
          {options.map((option: GameOption) => {
            const inputId = `scene-${scene.id}-option-${option.id}`;
            const checked = selectedOption === option.id;
            return (
              <div
                key={option.id}
                className={`option-card rounded-lg border-2 transition-all duration-200 ${
                  checked
                    ? 'border-blue-600 bg-blue-50 dark:bg-slate-700 dark:border-blue-400'
                    : 'border-gray-300 hover:border-blue-300 hover:bg-gray-50 dark:border-gray-600 dark:hover:bg-slate-700'
                } ${accessibility.contrastLevel === 'high' ? 'bg-white border-black dark:bg-black dark:border-white' : ''}`}
              >
                <label htmlFor={inputId} className="flex items-center gap-3 p-4 cursor-pointer min-h-[44px]">
                  <input
                    id={inputId}
                    type="radio"
                    name={`scene-${scene.id}`}
                    value={option.id}
                    checked={checked}
                    onChange={() => { setSelectedOption(option.id); setError(''); }}
                    className="w-6 h-6 min-w-6 shrink-0"
                  />
                  {option.icon && <span className="text-2xl" aria-hidden="true">{option.icon}</span>}
                  <span
                    className="text-lg font-medium text-gray-900 dark:text-gray-100"
                    style={{ fontSize: `${accessibility.fontScale}%` }}
                  >
                    {option.text}
                  </span>
                  {accessibility.audioEnabled && (
                    <button
                      type="button"
                      onClick={(e) => { e.preventDefault(); handleAudioPlay(option); }}
                      className="ml-auto min-w-[44px] min-h-[44px] rounded-full bg-gray-200 hover:bg-gray-300 dark:bg-slate-600 dark:hover:bg-slate-500 focus:outline-none focus:ring-4 focus:ring-blue-300 shrink-0"
                      aria-label={`Escuchar la opción: ${option.text}`}
                    >
                      <span aria-hidden="true">🔊</span>
                    </button>
                  )}
                </label>

                {checked && option.feedback && (
                  <div className="mx-4 mb-4 p-3 bg-green-100 dark:bg-emerald-900 border border-green-300 dark:border-emerald-600 rounded">
                    <p className="text-green-800 dark:text-emerald-100">{option.feedback}</p>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </fieldset>

      {error && (
        <p id="choice-error" role="alert" className="mt-4 text-red-700 dark:text-red-300 font-semibold">
          {error}
        </p>
      )}

      <div className="mt-6 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
        <button
          type="button"
          onClick={handleSave}
          className="bg-blue-700 hover:bg-blue-800 text-white font-semibold py-3 px-8 rounded-lg focus:outline-none focus:ring-4 focus:ring-blue-300 transition-colors"
        >
          Guardar y seguir
        </button>
        <p className="text-sm text-gray-600 dark:text-gray-300">
          Puedes cambiar tu elección antes de guardar. No hay tiempo límite.
        </p>
      </div>

      {accessibility.visualHelp && (
        <div className="mt-4 p-3 bg-blue-100 dark:bg-slate-800 border border-blue-300 dark:border-slate-600 rounded">
          <p className="text-blue-800 dark:text-blue-200 text-sm">
            <span aria-hidden="true">💡</span> Elige la opción que mejor represente lo que harías en esta situación.
          </p>
        </div>
      )}
    </div>
  );
};

export default ChoiceScene;
