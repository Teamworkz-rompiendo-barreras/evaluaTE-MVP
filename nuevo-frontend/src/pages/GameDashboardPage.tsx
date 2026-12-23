import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { canOpenGame, games } from '../data/games';
import GameCard, { type GameCardStatus } from '../components/GameCard';
import ProgressBar from '../components/ProgressBar';
import DeleteDeviceDataButton from '../components/DeleteDeviceDataButton';
import NewRecoveryCode from '../components/NewRecoveryCode';
import { useAppDispatch, useAppSelector } from '../app/hooks';
import { clearCurrentGame } from '../features/games/gameSlice';
import { useAuth } from '../context/AuthContext';
import { usePageTitle } from '../hooks/usePageTitle';
import { isCvStepResolved } from '../features/personal/personalSlice';

/**
 * Panel de actividades: cuánto llevas, qué toca ahora (un único botón
 * principal) y las diez actividades con su estado.
 */
const GameDashboardPage: React.FC = () => {
  usePageTitle('Tus actividades · EvalúaTE');
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const completedGames = useAppSelector((state) => state.game.completedGames);
  const gameLogs = useAppSelector((state) => state.game.gameLogs);
  const hasCvStep = useAppSelector(
    (state) => isCvStepResolved(state.personal),
  );
  const { saveStatus } = useAuth();

  const total = games.length;
  const doneCount = games.filter((g) => completedGames.includes(g.id)).length;
  const allDone = doneCount >= total;
  const nextGame = games.find((g) => !completedGames.includes(g.id));
  const hasStarted = doneCount > 0 || games.some((g) => (gameLogs[g.id]?.length ?? 0) > 0);

  const statusFor = (gameId: string): GameCardStatus => {
    if (completedGames.includes(gameId)) return 'done';
    if (!canOpenGame(gameId, completedGames)) return 'locked';
    return (gameLogs[gameId]?.length ?? 0) > 0 ? 'in-progress' : 'next';
  };

  const openGame = (gameId: string) => {
    if (completedGames.includes(gameId)) {
      // Actividad hecha: se ven las respuestas, nunca se reinicia.
      navigate(`/games/${gameId}/respuestas`);
      return;
    }
    if (!canOpenGame(gameId, completedGames)) return;
    dispatch(clearCurrentGame());
    navigate(`/games/${gameId}`);
  };

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-8">
      <h1 className="mb-2 text-gray-900">Tus actividades</h1>
      <p className="mb-6 max-w-3xl text-gray-700">
        Son {total} actividades cortas. Cada una tiene un ejemplo de práctica y 5 situaciones de
        trabajo. No hay tiempo límite ni respuestas incorrectas, y puedes hacerlas hoy o en
        varios días.
      </p>

      <section aria-labelledby="progreso-titulo" className="surface-navy mb-8 rounded-[22px] p-5 sm:p-8">
        <h2 id="progreso-titulo" className="sr-only">Tu progreso</h2>
        <ProgressBar
          current={doneCount}
          total={total}
          text={`${doneCount} de ${total} actividades terminadas`}
          onNavy
        />

        {allDone ? (
          <>
            <p className="mb-4">
              {hasCvStep
                ? `Has terminado las ${total} actividades. Tu informe está listo.`
                : `Has terminado las ${total} actividades. Solo queda un paso para ver tu informe.`}
            </p>
            <Link to={hasCvStep ? '/resultados' : '/upload-cv'} className="btn btn-accent w-full sm:w-auto">
              {hasCvStep ? 'Ver mi informe' : 'Último paso: tu currículum (CV)'}
              <ArrowRight aria-hidden="true" size={20} />
            </Link>
          </>
        ) : nextGame ? (
          <button
            type="button"
            onClick={() => openGame(nextGame.id)}
            className="btn btn-accent w-full sm:w-auto"
          >
            {hasStarted ? `Continuar con «${nextGame.title}»` : 'Empezar la primera actividad'}
            <ArrowRight aria-hidden="true" size={20} />
          </button>
        ) : null}

        {saveStatus === 'error' && (
          <p role="status" className="alert alert-warn mt-4">
            Tus respuestas están guardadas en este dispositivo. Todavía no hemos podido guardarlas en tu cuenta. Lo volveremos a intentar.
          </p>
        )}
      </section>

      <h2 className="mb-4 text-gray-900">Las {total} actividades</h2>
      <ul className="grid list-none grid-cols-1 gap-4 p-0 md:grid-cols-2">
        {games.map((g, index) => (
          <li key={g.id}>
            <GameCard
              game={g}
              number={index + 1}
              total={total}
              status={statusFor(g.id)}
              onOpen={() => openGame(g.id)}
            />
          </li>
        ))}
      </ul>

      <div className="mt-10 flex flex-col items-start gap-2 border-t border-gray-200 pt-6">
        <Link to="/register/contact" className="btn-link">
          Cambiar mis datos
        </Link>
        <NewRecoveryCode />
        <DeleteDeviceDataButton />
      </div>
    </div>
  );
};

export default GameDashboardPage;
