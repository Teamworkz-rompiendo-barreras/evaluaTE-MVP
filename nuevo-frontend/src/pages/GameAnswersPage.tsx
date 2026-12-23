// src/pages/GameAnswersPage.tsx
import React from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useAppSelector } from '../app/hooks';
import { getGameById } from '../data/games';
import { usePageTitle } from '../hooks/usePageTitle';
import { logsForGame } from '../features/games/gameLogsRecovery';

/**
 * Modo lectura de una actividad completada (feedback 2026-12-22):
 * ver las escenas y la respuesta elegida en cada una, sin poder
 * cambiarla ni reiniciar la actividad por accidente. No hay
 * radios ni botones de guardado: solo texto y vuelta al menú.
 */
const GameAnswersPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const game = id ? getGameById(id) : undefined;
  // Respaldo caso Aida: si gameLogs está vacío pero la copia de
  // softSkills conserva las respuestas, el modo lectura las muestra.
  const logs = useAppSelector((state) => (id ? logsForGame(state.game, id) : []));
  const isCompleted = useAppSelector((state) =>
    id ? state.game.completedGames.includes(id) : false,
  );
  usePageTitle(game ? `Tus respuestas · ${game.title} · EvaluaTE` : 'Tus respuestas · EvaluaTE');

  if (!game) {
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-gray-900 py-8">
        <div className="container mx-auto px-4 max-w-4xl text-center">
          <h1 className="text-2xl font-bold mb-4 dark:text-gray-100">Actividad no encontrada</h1>
          <button
            type="button"
            onClick={() => navigate('/games')}
            className="bg-blue-700 hover:bg-blue-800 text-white font-semibold py-3 px-8 rounded-lg focus:outline-none focus:ring-4 focus:ring-blue-300 min-h-[44px]"
          >
            Volver al menú de actividades
          </button>
        </div>
      </div>
    );
  }

  const scenes = game.scenes.filter((s) => s.id !== 'game-complete');
  let scoredNumber = 0;

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900 py-8 transition-colors">
      <div className="container mx-auto px-4 max-w-4xl">
        <div className="text-center mb-8">
          <h1 className="text-3xl font-bold dark:text-gray-100" style={{ color: game.color }}>
            {game.title}
          </h1>
          <p className="text-lg text-gray-600 dark:text-gray-300">{game.subtitle}</p>
          <p role="status" className="mt-3 font-semibold text-gray-700 dark:text-gray-200">
            {isCompleted
              ? 'Actividad terminada. Estas son tus respuestas guardadas, en modo lectura.'
              : 'Estas son tus respuestas guardadas hasta ahora, en modo lectura.'}
          </p>
        </div>

        <div className="space-y-6">
          {scenes.map((scene) => {
            const log = logs.find((l) => l.sceneId === scene.id);
            const chosen = scene.options?.find((o) => o.id === log?.selectedOptionId);
            if (!scene.practice) scoredNumber += 1;
            const heading = scene.practice
              ? 'Ejemplo de práctica (no puntúa)'
              : `Escena ${scoredNumber} de ${scenes.filter((s) => !s.practice).length}`;
            return (
              <section
                key={scene.id}
                aria-labelledby={`answers-${scene.id}`}
                className="bg-white dark:bg-slate-800 rounded-lg shadow p-6 transition-colors"
              >
                <h2 id={`answers-${scene.id}`} className="text-lg font-bold mb-2 dark:text-gray-100">
                  {heading}
                </h2>
                <p className="text-gray-700 dark:text-gray-200 mb-4">{scene.description}</p>
                <p className="font-semibold mb-2 dark:text-gray-100">¿Qué harías?</p>
                {chosen ? (
                  <ul className="space-y-2">
                    {(scene.options ?? []).map((option) => {
                      const isChosen = option.id === chosen.id;
                      return (
                        <li
                          key={option.id}
                          aria-current={isChosen ? 'true' : undefined}
                          className={`rounded-lg border-2 p-4 ${
                            isChosen
                              ? 'border-blue-600 bg-blue-50 dark:bg-slate-700 dark:border-blue-400'
                              : 'border-gray-200 dark:border-gray-600'
                          }`}
                        >
                          <span className="dark:text-gray-100">{option.text}</span>
                          {isChosen && (
                            <span className="ml-3 inline-block rounded-full bg-blue-700 text-white text-sm font-semibold px-3 py-1">
                              Tu respuesta
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="text-gray-600 dark:text-gray-300">Sin respuesta guardada en esta escena.</p>
                )}
              </section>
            );
          })}
        </div>

        <div className="mt-8 flex flex-wrap justify-center gap-3">
          {!isCompleted && (
            <button
              type="button"
              onClick={() => navigate(`/games/${game.id}`)}
              className="bg-blue-700 hover:bg-blue-800 text-white font-semibold py-3 px-8 rounded-lg focus:outline-none focus:ring-4 focus:ring-blue-300 min-h-[44px]"
            >
              Seguir con la actividad
            </button>
          )}
          <button
            type="button"
            onClick={() => navigate('/games')}
            className="border border-gray-300 dark:border-gray-500 font-semibold py-3 px-8 rounded-lg focus:outline-none focus:ring-4 focus:ring-blue-300 dark:text-gray-100 min-h-[44px]"
          >
            Volver al menú de actividades
          </button>
        </div>
      </div>
    </div>
  );
};

export default GameAnswersPage;
