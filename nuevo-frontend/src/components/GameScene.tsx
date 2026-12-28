import React, { useState } from 'react';
import type { GameLog, GameScene as GameSceneType } from '../types/game';
import ChoiceScene from './scenes/ChoiceScene';

interface GameSceneProps {
  scene: GameSceneType;
  /** Encabezado visible: «Situación 2 de 5» o «Ejemplo de práctica (no cuenta)». */
  heading: string;
  /** La página mueve aquí el foco al pasar de una situación a otra. */
  headingRef: React.RefObject<HTMLHeadingElement>;
  seed: string;
  initialOptionId?: string;
  onSceneComplete: (log: GameLog) => void;
}

/** Una situación: encabezado, texto y opciones. */
const GameScene: React.FC<GameSceneProps> = ({
  scene,
  heading,
  headingRef,
  seed,
  initialOptionId,
  onSceneComplete,
}) => {
  const [startTime] = useState(() => Date.now());

  const handleComplete = (selectedOptionId: string) => {
    onSceneComplete({
      sceneId: scene.id,
      selectedOptionId,
      timeSpent: Date.now() - startTime,
      helpUsed: false,
      adaptations: [],
      timestamp: new Date(),
    });
  };

  return (
    <section className="card" aria-labelledby={`situacion-${scene.id}`}>
      <h2 id={`situacion-${scene.id}`} ref={headingRef} tabIndex={-1} className="mb-3 text-gray-900">
        {heading}
      </h2>

      <p className="mb-2 text-lg text-gray-900">{scene.description}</p>

      <div className="mt-5">
        {scene.type === 'choice' ? (
          <ChoiceScene
            scene={scene}
            seed={seed}
            initialOptionId={initialOptionId}
            onComplete={handleComplete}
          />
        ) : (
          <p className="alert alert-warn">Esta situación no se puede mostrar.</p>
        )}
      </div>
    </section>
  );
};

export default GameScene;
