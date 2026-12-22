import React, { useEffect, useState } from 'react';
import { GameScene as GameSceneType, GameLog } from '../types/game';
import ChoiceScene from './scenes/ChoiceScene';
import { speak, stopSpeaking } from '../utils/speech';

interface GameSceneProps {
  scene: GameSceneType;
  sceneIndex?: number;
  totalScenes?: number;
  onSceneComplete: (log: GameLog) => void;
  onNextScene: (sceneId: string) => void;
  accessibility: {
    contrastLevel: 'normal' | 'high';
    fontScale: number;
    audioEnabled: boolean;
    visualHelp: boolean;
    timeExtensions: boolean;
  };
}

const GameScene: React.FC<GameSceneProps> = ({
  scene,
  sceneIndex,
  totalScenes,
  onSceneComplete,
  onNextScene,
  accessibility
}) => {
  // console.log('🎮 GameScene - Renderizando escena:', scene.id, scene.title);
  const [startTime] = useState(Date.now());
  const [helpUsed, setHelpUsed] = useState(false);

  // Al cambiar de escena o salir se corta la lectura en voz alta.
  useEffect(() => stopSpeaking, [scene.id]);
  const [adaptations, setAdaptations] = useState<string[]>([]);
  const titleRef = React.useRef<HTMLHeadingElement>(null);

  // Mover el foco al título cuando cambia la escena para usuarios de lector de pantalla
  React.useEffect(() => {
    if (titleRef.current) {
      titleRef.current.focus();
    }
  }, [scene.id]);

  const handleSceneComplete = (selectedOptionId?: string) => {
    const timeSpent = Date.now() - startTime;

    const gameLog: GameLog = {
      sceneId: scene.id,
      selectedOptionId,
      timeSpent,
      helpUsed,
      adaptations,
      timestamp: new Date()
    };

    onSceneComplete(gameLog);

    // Determinar la siguiente escena
    if (selectedOptionId) {
      const selectedOption = scene.options?.find(opt => opt.id === selectedOptionId);
      if (selectedOption?.nextSceneId) {
        onNextScene(selectedOption.nextSceneId);
      } else if (scene.nextSceneId) {
        onNextScene(scene.nextSceneId);
      }
    } else if (scene.nextSceneId) {
      onNextScene(scene.nextSceneId);
    }
  };

  const handleHelpRequest = () => {
    setHelpUsed(true);
    setAdaptations(prev => [...prev, 'help_requested']);
  };

  const handleAdaptation = (adaptation: string) => {
    setAdaptations(prev => [...prev, adaptation]);
  };

  const renderSceneContent = () => {
    const commonProps = {
      scene,
      onComplete: handleSceneComplete,
      onHelpRequest: handleHelpRequest,
      onAdaptation: handleAdaptation,
      accessibility
    };

    switch (scene.type) {
      case 'choice':
        return <ChoiceScene {...commonProps} />;
      default:
        return <div>Escena no soportada</div>;
    }
  };

  return (
    <div
      role="main"
      aria-label={`Escena del juego: ${scene.title}`}
      className={`game-scene p-6 rounded-lg shadow-lg transition-colors ${accessibility.contrastLevel === 'high'
        ? 'bg-white text-black border-2 border-black dark:bg-black dark:text-white'
        : 'bg-gray-50 text-gray-800 dark:bg-slate-800 dark:text-gray-100'
        }`}
      style={{ fontSize: `${accessibility.fontScale}%` }}
    >
      {/* Anuncio de cambio de escena para lectores de pantalla (EV-04) */}
      <p className="sr-only" role="status" aria-live="polite">
        {scene.practice
          ? `Ejemplo de práctica, no puntúa: ${scene.title}`
          : scene.id === 'game-complete'
            ? scene.title
            : typeof sceneIndex === 'number' && totalScenes
              ? `Escena ${sceneIndex + 1} de ${totalScenes}: ${scene.title}`
              : scene.title}
      </p>

      {/* Título de la escena */}
      <h2
        ref={titleRef}
        tabIndex={-1}
        className="text-2xl font-bold mb-4 text-center text-gray-900 dark:text-gray-100 outline-none focus:ring-2 focus:ring-blue-500 rounded px-2"
      >
        {scene.title}
      </h2>

      {/* Descripción */}
      <div className="mb-6 text-center">
        <p className="text-lg leading-relaxed text-gray-700 dark:text-gray-200">
          {scene.description}
        </p>
        {accessibility.audioEnabled && (
          <button
            type="button"
            onClick={() => speak(`${scene.title}. ${scene.description ?? ''}`)}
            className="mt-3 inline-flex items-center gap-2 px-4 min-h-[44px] rounded border-2 border-blue-700 text-blue-800 bg-white hover:bg-blue-50 dark:bg-slate-700 dark:text-blue-100 dark:border-blue-300 font-semibold focus:outline-none focus:ring-4 focus:ring-blue-300"
          >
            <span aria-hidden="true">🔊</span> Escuchar la situación
          </button>
        )}
      </div>

      {/* Contenido de la escena */}
      <div className="scene-content">
        {renderSceneContent()}
      </div>

      {/* Botón de ayuda */}
      {scene.adaptiveHelp && (
        <div className="mt-4 text-center">
          <button
            onClick={handleHelpRequest}
            className="px-4 py-2 bg-blue-700 text-white rounded hover:bg-blue-800 transition-colors"
            disabled={helpUsed}
          >
            {helpUsed ? 'Ayuda ya utilizada' : '¿Necesitas ayuda?'}
          </button>
        </div>
      )}

      {/* Indicador de tiempo (si hay límite) */}
      {scene.timeLimit && (
        <div className="mt-4 text-center text-sm text-gray-600 dark:text-gray-300">
          Tiempo restante: {scene.timeLimit}s
        </div>
      )}
    </div>
  );
};

export default GameScene; 