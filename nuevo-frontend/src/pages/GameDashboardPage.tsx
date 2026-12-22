// src/pages/GameDashboardPage.tsx
import React from 'react';
import { useNavigate } from 'react-router-dom';
import { games } from '../data/games';
import GameCard from '../components/GameCard';
import { useAppSelector, useAppDispatch } from '../app/hooks';
import { useGameController } from '../features/games/useGameController';
import { clearCurrentGame } from '../features/games/gameSlice';
import DeleteDeviceDataButton from '../components/DeleteDeviceDataButton';
import { usePageTitle } from '../hooks/usePageTitle';

const GameDashboardPage: React.FC = () => {
  usePageTitle('Tus actividades · EvaluaTE');
  const navigate = useNavigate();
  const game = useAppSelector((state) => state.game);
  const { isGameAvailable } = useGameController();
  const dispatch = useAppDispatch();

  // Eliminar o comentar los console.log
  // console.log('GameDashboardPage - Renderizando versión con games importado');
  // console.log('GameDashboardPage - Total de juegos:', games.length);
  // console.log('GameDashboardPage - Componente montado correctamente');

  // Accesibilidad (puedes adaptar según tu lógica real)
  const accessibility = {
    contrastLevel: 'normal' as const,
    fontScale: 100,
    audioEnabled: true,
    visualHelp: false,
    timeExtensions: false,
  };

  // Lógica real de desbloqueo y completado
  const isUnlocked = (gameId: string, idx: number) => {
    if (idx === 0) return true;
    return isGameAvailable(gameId);
  };
  const isCompleted = (gameId: string) => game.completedGames.includes(gameId);
  const isCurrent = (gameId: string, idx: number) => {
    // El primer juego no completado y desbloqueado es el actual
    if (!isCompleted(gameId) && isUnlocked(gameId, idx)) return true;
    return false;
  };

  // El botón de resultados solo está activo si todos los juegos están completados
  const allCompleted = game.completedGames.length === games.length;

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900 py-8 transition-colors">
      <div className="container mx-auto px-4 max-w-6xl">
        {/* Header */}
        <div className="text-center mb-8">
          <h1 className="text-4xl font-bold text-gray-800 dark:text-gray-100 mb-4">
            EvalúaTE · Actividades de competencias
          </h1>
          <p className="text-lg text-gray-600 dark:text-gray-300 mb-6">
            10 competencias laborales, una actividad por competencia
          </p>
        </div>

        {/* Contexto general de los minijuegos */}
        <div className="bg-blue-50 dark:bg-blue-900/30 p-4 rounded-lg mb-8 no-max-width">
          <h2 className="font-bold text-xl mb-2 dark:text-gray-100">Te damos la bienvenida a tus actividades</h2>
          <p className="text-gray-700 dark:text-gray-200">
            Cada actividad presenta situaciones reales de trabajo: primero un ejemplo de práctica que no puntúa y después 5 escenas. No hay temporizadores y puedes pausar y retomar cuando quieras. El informe describe la evidencia observada en cada competencia, con estrategias y ajustes útiles para el puesto.
          </p>
        </div>

        {/* Grid de minijuegos - DINÁMICO */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-6">
          {(Array.isArray(games) ? games : []).map((g, idx) => (
            <GameCard
              key={g.id}
              game={g}
              isUnlocked={isUnlocked(g.id, idx)}
              isCurrent={isCurrent(g.id, idx)}
              isCompleted={isCompleted(g.id)}
              accessibility={accessibility}
              onClick={() => {
                // Actividad completada: modo lectura, nunca reiniciar.
                if (isCompleted(g.id)) {
                  navigate(`/games/${g.id}/respuestas`);
                } else if (isUnlocked(g.id, idx)) {
                  dispatch(clearCurrentGame());
                  navigate(`/games/${g.id}`);
                }
              }}
            />
          ))}
        </div>



        {/* Botones de acción */}
        <div className="mt-8 flex justify-center space-x-4">
          <button
            onClick={() => navigate('/register/contact')}
            className="px-6 py-3 min-h-[44px] bg-gray-500 text-white rounded-lg hover:bg-gray-600 transition-colors"
          >
            ← Datos Personales
          </button>
          <button
            onClick={() => allCompleted && navigate('/upload-cv')}
            className={`px-6 py-3 min-h-[44px] rounded-lg transition-colors font-semibold ${allCompleted
                ? 'bg-[#374ba6] text-white shadow-md hover:bg-[#2d3f96] hover:shadow-lg'
                : 'bg-gray-300 text-gray-600 cursor-not-allowed'
              }`}
            disabled={!allCompleted}
          >
            Ir a adjuntar currículum →
          </button>
        </div>

        <div className="mt-10 flex justify-center">
          <DeleteDeviceDataButton />
        </div>
      </div>
    </div>
  );
};

export default GameDashboardPage;