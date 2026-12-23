import React, { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { isCvStepResolved } from '../features/personal/personalSlice';

import { useAppDispatch, useAppSelector } from '../app/hooks';
import { useGameController } from '../features/games/useGameController';
import { removeLastGameLog } from '../features/games/gameSlice';
import { canOpenGame, games, getGameById } from '../data/games';
import { shouldStartGame } from '../utils/gameNavigation';
import { useAuth } from '../context/AuthContext';
import { usePageTitle } from '../hooks/usePageTitle';
import type { GameLog } from '../types/game';
import ActivityIntro from '../components/ActivityIntro';
import GameScene from '../components/GameScene';
import ProgressBar from '../components/ProgressBar';

const COMPLETE_SCENE_ID = 'game-complete';

/**
 * Una actividad: presentación, ejemplo de práctica, situaciones y cierre.
 * La cabecera ocupa una línea y la situación va justo debajo.
 */
const GameScenePage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();

  const {
    currentGame,
    currentScene,
    startGame,
    completeScene,
    completeGame: markGameComplete,
  } = useGameController();

  const completedGames = useAppSelector((state) => state.game.completedGames);
  const gameLogs = useAppSelector((state) => (id ? state.game.gameLogs[id] : undefined));
  const sessionId = useAppSelector((state) => state.personal.sessionId) ?? '';
  const hasCvStep = useAppSelector(
    (state) => isCvStepResolved(state.personal),
  );
  const audioEnabled = useAppSelector((state) => state.accessibility.audioAssistiveMode);
  const { saveStatus, saveNow } = useAuth();

  const routeGame = id ? getGameById(id) : undefined;
  const allowed = Boolean(id && routeGame && canOpenGame(id, completedGames));
  usePageTitle(routeGame ? `${routeGame.title} · EvalúaTE` : 'Actividad · EvalúaTE');

  // La presentación se descarta por actividad: la página se reutiliza
  // al pasar de una actividad a la siguiente.
  const [introDismissedFor, setIntroDismissedFor] = useState<string | null>(null);
  // Respuesta que la persona tenía antes de volver atrás para cambiarla.
  const [restoredChoice, setRestoredChoice] = useState<
    { gameId: string; sceneId: string; optionId: string } | null
  >(null);

  // La actividad en pantalla es siempre la de la ruta.
  const ready = Boolean(id && currentGame && currentGame.id === id);
  useEffect(() => {
    if (id && allowed && shouldStartGame(id, currentGame?.id)) {
      startGame(id);
    }
  }, [id, allowed, currentGame?.id, startGame]);

  const isCompleted = Boolean(id && completedGames.includes(id));
  const isCompletionScreen =
    ready && (currentScene?.id === COMPLETE_SCENE_ID || (!currentScene && isCompleted));

  // Al terminar la actividad se sube al momento, sin esperar la calma
  // de 2 s: cerrar justo después de la última respuesta no pierde nada.
  useEffect(() => {
    if (isCompletionScreen && isCompleted) saveNow();
  }, [isCompletionScreen, isCompleted, saveNow]);

  // Al responder la última situación la actividad queda terminada
  // ahí mismo, sin más pasos.
  useEffect(() => {
    if (ready && currentScene?.id === COMPLETE_SCENE_ID && !isCompleted) {
      markGameComplete();
    }
  }, [ready, currentScene?.id, isCompleted, markGameComplete]);

  const answeredScenes = gameLogs?.length ?? 0;
  const showIntro = !isCompletionScreen && answeredScenes === 0 && introDismissedFor !== id;
  const view = isCompletionScreen ? 'done' : showIntro ? 'intro' : `scene:${currentScene?.id ?? ''}`;

  // Foco dentro de la misma actividad: al pasar de la presentación a
  // una situación, de una situación a otra o al cierre, el foco va al
  // encabezado de lo nuevo. Al cambiar de ruta lo mueve el armazón.
  const headingRef = useRef<HTMLHeadingElement>(null);
  const lastView = useRef<{ id: string | undefined; view: string } | null>(null);
  useEffect(() => {
    if (!ready) return;
    const previous = lastView.current;
    lastView.current = { id, view };
    if (previous && previous.id === id && previous.view !== view) {
      headingRef.current?.focus();
    }
  }, [id, view, ready]);

  if (!id || !routeGame || !allowed) {
    return <Navigate to="/games" replace />;
  }

  if (!ready || !currentGame) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-8">
        <h1 className="sr-only">Actividad</h1>
        <div role="status" className="flex flex-col items-center gap-4 py-16 text-center">
          <span className="spinner" aria-hidden="true" />
          <p className="text-gray-700">Cargando la actividad…</p>
        </div>
      </div>
    );
  }

  // Estado heredado sin situación que mostrar y sin terminar.
  if (!currentScene && !isCompletionScreen) {
    return <Navigate to="/games" replace />;
  }

  const scoredScenes = currentGame.scenes.filter(
    (s) => !s.practice && s.id !== COMPLETE_SCENE_ID,
  );
  const scoredIndex = currentScene
    ? scoredScenes.findIndex((s) => s.id === currentScene.id)
    : -1;
  const sceneHeading = currentScene?.practice
    ? 'Ejemplo de práctica (no cuenta)'
    : `Situación ${scoredIndex + 1} de ${scoredScenes.length}`;
  // La barra cuenta situaciones ya respondidas: en la práctica, ninguna.
  const scenesDone = isCompletionScreen
    ? scoredScenes.length
    : Math.max(0, scoredIndex);
  const progressText = isCompletionScreen
    ? 'Actividad terminada'
    : showIntro
      ? `Un ejemplo de práctica y ${scoredScenes.length} situaciones`
      : sceneHeading;

  const activityNumber = games.findIndex((g) => g.id === currentGame.id) + 1;
  const nextGame = games[activityNumber];
  const completedCount = new Set([...completedGames, currentGame.id]).size;
  const allDoneAfterThis = completedCount >= games.length;

  const handleSceneComplete = (log: GameLog) => {
    setRestoredChoice(null);
    completeScene(log);
  };

  const handleChangePreviousAnswer = () => {
    const last = gameLogs?.[gameLogs.length - 1];
    setRestoredChoice(
      last?.selectedOptionId
        ? { gameId: id, sceneId: last.sceneId, optionId: last.selectedOptionId }
        : null,
    );
    dispatch(removeLastGameLog(id));
  };

  const initialOptionId =
    currentScene && restoredChoice?.gameId === id && restoredChoice.sceneId === currentScene.id
      ? restoredChoice.optionId
      : undefined;

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8">
      <h1 className="mb-3 text-xl text-gray-900 sm:text-2xl">
        Actividad {activityNumber} de {games.length} · {currentGame.title}
      </h1>
      <ProgressBar
        current={scenesDone}
        total={scoredScenes.length}
        text={progressText}
        showText={false}
      />

      {isCompletionScreen ? (
        <section className="card" aria-labelledby="actividad-terminada">
          <h2 id="actividad-terminada" ref={headingRef} tabIndex={-1} className="mb-3 text-gray-900">
            Actividad terminada
          </h2>
          <p className="mb-6 text-gray-700">
            {allDoneAfterThis
              ? hasCvStep
                ? `Has terminado las ${games.length} actividades. Tu informe está listo.`
                : `Has terminado las ${games.length} actividades. Solo queda un paso para ver tu informe.`
              : `Llevas ${completedCount} de ${games.length} actividades terminadas. Puedes seguir ahora o dejarlo aquí y continuar otro día.`}
          </p>
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            {allDoneAfterThis ? (
              <Link to={hasCvStep ? '/resultados' : '/upload-cv'} className="btn btn-primary">
                {hasCvStep ? 'Ver mi informe' : 'Último paso: tu currículum (CV)'}
                <ArrowRight aria-hidden="true" size={20} />
              </Link>
            ) : nextGame ? (
              <button
                type="button"
                onClick={() => navigate(`/games/${nextGame.id}`)}
                className="btn btn-primary"
              >
                Seguir con «{nextGame.title}»
                <ArrowRight aria-hidden="true" size={20} />
              </button>
            ) : null}
            <Link to={`/games/${currentGame.id}/respuestas`} className="btn btn-secondary">
              Ver mis respuestas
            </Link>
          </div>
        </section>
      ) : showIntro ? (
        <ActivityIntro
          scenario={currentGame.scenario}
          totalScenes={scoredScenes.length}
          full={activityNumber === 1}
          headingRef={headingRef}
          onStart={() => setIntroDismissedFor(id)}
        />
      ) : currentScene ? (
        <GameScene
          key={currentScene.id}
          scene={currentScene}
          heading={sceneHeading}
          headingRef={headingRef}
          seed={`${sessionId}${currentGame.id}${currentScene.id}`}
          initialOptionId={initialOptionId}
          audioEnabled={audioEnabled}
          onSceneComplete={handleSceneComplete}
        />
      ) : null}

      {/* Estado del guardado: solo dice «guardada» cuando lo está. «Guardando…»
          se ve pero no se anuncia, para no pisar la lectura de la situación nueva. */}
      <div className="mt-4 min-h-[1.6rem]">
        {answeredScenes > 0 && saveStatus === 'saving' && (
          <p className="text-sm text-gray-600">Guardando tu respuesta…</p>
        )}
      </div>
      <div role="status">
        {answeredScenes > 0 && saveStatus === 'error' && (
          <p className="alert alert-warn">
            Tus respuestas están guardadas en este dispositivo. Todavía no hemos podido guardarlas en tu cuenta. Lo volveremos a intentar.
          </p>
        )}
        {answeredScenes > 0 && saveStatus === 'saved' && (
          <p className="text-sm font-semibold text-gray-700">Respuesta guardada.</p>
        )}
      </div>

      <div className="mt-4 flex flex-col items-start gap-1">
        {answeredScenes > 0 && (
          <button type="button" onClick={handleChangePreviousAnswer} className="btn-link">
            {isCompletionScreen ? 'Cambiar mi última respuesta' : 'Cambiar mi respuesta anterior'}
          </button>
        )}
        <Link to="/games" className="btn-link">
          {isCompletionScreen ? 'Volver a mis actividades' : 'Pausar y seguir luego'}
        </Link>
      </div>
    </div>
  );
};

export default GameScenePage;
