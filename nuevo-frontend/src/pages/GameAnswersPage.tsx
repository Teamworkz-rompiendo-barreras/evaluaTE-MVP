import React, { useMemo } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { Check } from 'lucide-react';
import { useAppSelector } from '../app/hooks';
import { canOpenGame, getGameById } from '../data/games';
import { seededShuffle } from '../utils/shuffle';
import { usePageTitle } from '../hooks/usePageTitle';
import { logsForGame } from '../features/games/gameLogsRecovery';

/**
 * Respuestas de una actividad, solo para leerlas: cada situación con
 * sus opciones (en el mismo orden en que se vieron) y la elegida marcada.
 */
const GameAnswersPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const game = id ? getGameById(id) : undefined;
  // Si faltan las respuestas pero la copia de la competencia las
  // conserva, se muestran desde ahí.
  const gameState = useAppSelector((state) => state.game);
  const logs = useMemo(() => (id ? logsForGame(gameState, id) : []), [gameState, id]);
  const completedGames = useAppSelector((state) => state.game.completedGames);
  const isCompleted = id ? completedGames.includes(id) : false;
  const sessionId = useAppSelector((state) => state.personal.sessionId) ?? '';
  usePageTitle(game ? `Tus respuestas · ${game.title} · EvalúaTE` : 'Tus respuestas · EvalúaTE');

  // Una actividad que no existe o que aún está bloqueada no tiene respuestas.
  if (!game || !canOpenGame(game.id, completedGames)) {
    return <Navigate to="/games" replace />;
  }

  const scenes = game.scenes.filter((s) => s.id !== 'game-complete');
  const scoredTotal = scenes.filter((s) => !s.practice).length;
  let scoredNumber = 0;

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8">
      <h1 className="mb-2 text-gray-900">Tus respuestas · {game.title}</h1>
      <p className="mb-8 text-gray-700">
        {isCompleted
          ? 'Has terminado esta actividad. Estas son tus respuestas guardadas. Desde aquí no se pueden cambiar.'
          : 'Estas son tus respuestas guardadas hasta ahora. Desde aquí no se pueden cambiar.'}
      </p>

      <div className="space-y-6">
        {scenes.map((scene) => {
          const log = logs.find((l) => l.sceneId === scene.id);
          const chosenId = log?.selectedOptionId;
          const options = seededShuffle(scene.options ?? [], `${sessionId}${game.id}${scene.id}`);
          const hasAnswer = options.some((o) => o.id === chosenId);
          if (!scene.practice) scoredNumber += 1;
          const heading = scene.practice
            ? 'Ejemplo de práctica (no cuenta)'
            : `Situación ${scoredNumber} de ${scoredTotal}`;
          return (
            <section key={scene.id} aria-labelledby={`respuestas-${scene.id}`} className="card">
              <h2 id={`respuestas-${scene.id}`} className="mb-2 text-gray-900">
                {heading}
              </h2>
              <p className="mb-4 text-gray-700">{scene.description}</p>
              <p className="mb-2 font-bold text-gray-900">¿Qué harías?</p>
              {hasAnswer ? (
                <ul className="list-none space-y-2 p-0">
                  {options.map((option) => {
                    const isChosen = option.id === chosenId;
                    return (
                      <li
                        key={option.id}
                        className={`rounded-lg border-2 p-4 ${
                          isChosen
                            ? 'border-brand-600 bg-brand-50 dark:border-brand-300'
                            : 'border-gray-200 bg-white'
                        }`}
                      >
                        {isChosen && (
                          <span className="mb-2 inline-flex items-center gap-1 rounded-full bg-brand-100 px-3 py-1 text-sm font-semibold text-brand-800">
                            <Check aria-hidden="true" size={16} />
                            Tu respuesta
                          </span>
                        )}
                        <span className="block text-gray-900">{option.text}</span>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="text-gray-700">No hay respuesta guardada en esta situación.</p>
              )}
            </section>
          );
        })}
      </div>

      <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
        {!isCompleted && (
          <Link to={`/games/${game.id}`} className="btn btn-primary">
            Seguir con la actividad
          </Link>
        )}
        <Link to="/games" className={isCompleted ? 'btn btn-primary' : 'btn btn-secondary'}>
          Volver a mis actividades
        </Link>
      </div>
    </div>
  );
};

export default GameAnswersPage;
