// src/pages/GameScenePage.tsx
import React, { useEffect, useRef, useState } from 'react'

import { useParams, useNavigate } from 'react-router-dom'
import { useSelector, useDispatch } from 'react-redux'

// Importamos datos del juego
import { useGameController } from '../features/games/useGameController'
import GameScene from '../components/GameScene'
import ProgressBar from '../components/ProgressBar'

import { RootState } from '../app/store'
import { GameLog } from '../types/game';
import { games } from '../data/games'
import { usePageTitle } from '../hooks/usePageTitle'
import ActivityIntro from '../components/ActivityIntro'
import { removeLastGameLog } from '../features/games/gameSlice'
import { shouldStartGame } from '../utils/gameNavigation'
import { useAuth } from '../context/AuthContext'

const GameScenePage: React.FC = () => {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()

  // Estado del juego — una sola llamada al hook
  const {
    currentGame,
    currentScene,
    startGame,
    completeScene,
    goToScene,
    completeGame: markGameComplete,
  } = useGameController()

  usePageTitle(currentGame ? `${currentGame.title} · EvaluaTE` : 'Actividad · EvaluaTE')

  // Estado de accesibilidad
  const accessibility = useSelector((state: RootState) => state.accessibility)
  const completedGames = useSelector((state: RootState) => state.game.completedGames)
  const personal = useSelector((state: RootState) => state.personal)
  const { saveNow } = useAuth()
  // Guardado verificado al terminar: 'saving' hasta que el
  // servidor confirma; si falla, error visible con reintento.
  // No se afirma «guardadas» antes de esa confirmación.
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const saveAttemptedFor = useRef<string | null>(null)
  const currentGameLogs = useSelector((state: RootState) => (id ? state.game.gameLogs[id] : undefined))
  const gameLogsRef = useRef(currentGameLogs)
  gameLogsRef.current = currentGameLogs

  // Variables auxiliares para la UI
  const allGamesCount = 10;
  const allGamesCompleted = completedGames.length >= allGamesCount;
  const hasCv = Boolean(personal.cvFile);

  // EV-42: la actividad en pantalla es la de la ruta. Antes solo
  // se arrancaba si no había ninguna, y al pasar a la siguiente
  // actividad la anterior se reabría en el render intermedio y
  // bloqueaba el arranque de la nueva: hacían falta dos clics.
  useEffect(() => {
    if (shouldStartGame(id, currentGame?.id)) {
      startGame(id!)
    }
  }, [id, currentGame, startGame])

  useEffect(() => {
    const hasContactData = Boolean(personal?.firstName && personal?.lastName);
    const hasPreferences = personal?.jobPreferences && (
      typeof personal.jobPreferences === 'string'
        ? personal.jobPreferences.trim() !== ''
        : personal.jobPreferences?.areas && personal.jobPreferences?.areas?.length > 0
    );
    const hasPersonalData = hasContactData && (hasPreferences || personal.completed);

    if (!hasPersonalData) {
      navigate('/register/contact');
    }
  }, [personal, navigate]);

  // Feedback 2026-12-22: al responder la última escena se llega a
  // la pantalla de cierre y la actividad queda marcada como
  // terminada ahí mismo, sin tener que «responder» un radio falso
  // de «Volver al menú» ni pulsar «Guardar y seguir» otra vez.
  const isCompletionScreen = Boolean(
    currentGame && (
      currentScene?.id === 'game-complete' ||
      (!currentScene && completedGames.includes(currentGame.id))
    ),
  );
  useEffect(() => {
    if (currentGame && currentScene?.id === 'game-complete' &&
        !completedGames.includes(currentGame.id)) {
      markGameComplete();
    }
  }, [currentGame, currentScene, completedGames, markGameComplete]);

  // Al llegar al cierre con la actividad marcada terminada, el
  // guardado se verifica en el servidor en el acto (no solo el
  // debounce de 2 s: cerrar rápido tras la última escena podía
  // perder la subida y la actividad quedaba sin respuestas).
  const completionSaveKey = currentGame && completedGames.includes(currentGame.id)
    ? `${currentGame.id}:${(gameLogsRef.current ?? []).length}`
    : null
  useEffect(() => {
    if (!isCompletionScreen || !completionSaveKey) return
    if (saveAttemptedFor.current === completionSaveKey) return
    saveAttemptedFor.current = completionSaveKey
    setSaveState('saving')
    let cancelled = false
    saveNow().then((ok) => {
      if (!cancelled) setSaveState(ok ? 'saved' : 'error')
    })
    return () => { cancelled = true }
  }, [isCompletionScreen, completionSaveKey, saveNow])

  const retrySave = () => {
    saveAttemptedFor.current = null
    setSaveState('saving')
    saveNow().then((ok) => setSaveState(ok ? 'saved' : 'error'))
  }

  // Sin escenas y sin completar (estado heredado): volver al menú,
  // salvo que toque mostrar el aviso de "falta adjuntar CV". Una
  // actividad completada muestra su pantalla de cierre, no salta sola.
  useEffect(() => {
    if (currentGame && !currentScene && !completedGames.includes(currentGame.id) &&
        !(allGamesCompleted && !hasCv)) {
      navigate('/games');
    }
  }, [currentGame, currentScene, completedGames, allGamesCompleted, hasCv, navigate]);

  const handleSceneComplete = (log: GameLog) => {
    completeScene(log)
  }

  const handleNextScene = (sceneId: string) => {
    goToScene(sceneId)
  }

  const dispatch = useDispatch()
  const gameLogs = useSelector((state: RootState) => (id ? state.game.gameLogs[id] : undefined))
  const answeredScenes = gameLogs?.length ?? 0
  const [introDismissed, setIntroDismissed] = useState(false)
  // EV-42: cada actividad muestra su presentación; la página se
  // reutiliza entre actividades y sin esto la siguiente heredaba
  // la presentación ya descartada de la anterior.
  useEffect(() => {
    setIntroDismissed(false)
  }, [id])
  const showIntro = answeredScenes === 0 && !introDismissed

  const handleChangePreviousAnswer = () => {
    if (id) dispatch(removeLastGameLog(id))
    // Al re-completar, el guardado debe verificarse otra vez.
    saveAttemptedFor.current = null
    setSaveState('idle')
  }

  // Detectar si es la primera escena
  const isFirstScene = currentGame && currentScene && currentGame.scenes[0]?.id === currentScene.id;

  // Contador honesto: la práctica no es una escena puntuable y la
  // pantalla final tampoco. «Ejemplo» y luego «Escena 1 de 5»…«5 de 5».
  const scoredScenes = currentGame
    ? currentGame.scenes.filter((s) => !s.practice && s.id !== 'game-complete')
    : [];
  const scoredIndex = currentScene
    ? scoredScenes.findIndex((s) => s.id === currentScene.id)
    : -1;
  const sceneLabel = currentScene?.practice
    ? 'Ejemplo de práctica (no puntúa)'
    : isCompletionScreen
      ? 'Actividad terminada'
      : `Escena ${scoredIndex + 1} de ${scoredScenes.length}`;
  const progressCurrent = currentScene?.practice
    ? 0
    : isCompletionScreen
      ? scoredScenes.length
      : scoredIndex + 1;

  const currentGameIndex = games.findIndex(g => g.id === currentGame?.id);
  const nextGame = currentGameIndex >= 0 ? games[currentGameIndex + 1] : undefined;
  const effectiveCompletedCount = new Set([
    ...completedGames,
    ...(currentGame ? [currentGame.id] : []),
  ]).size;
  const allDoneAfterThis = effectiveCompletedCount >= games.length;

  if (!currentGame) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-center">
          <h2 className="text-2xl font-bold mb-4">Cargando juego...</h2>
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-500 mx-auto"></div>
        </div>
      </div>
    )
  }

  if (!currentScene && !isCompletionScreen) {
    if (allGamesCompleted && !hasCv) {
      return (
        <div className="flex items-center justify-center min-h-screen">
          <div className="text-center">
            <h2 className="text-2xl font-bold mb-4">¡Falta adjuntar el CV!</h2>
  
            <p className="mb-4">
              Has completado todas las actividades. Para generar el informe de empleabilidad, necesitas adjuntar tu CV.
            </p>
  
            <button
              onClick={() => navigate('/upload-cv')}
              className="px-6 py-3 bg-[#5137e4] text-white rounded-lg hover:bg-[#2d3f96]"
            >
              Ir a adjuntar CV
            </button>
          </div>
        </div>
      );
    }
  
    return null;
  }

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900 py-8 transition-colors">
      <div className="container mx-auto px-4 max-w-4xl">
        {/* Header del juego */}
        <div className="mb-8 text-center">
          <div className="flex items-center justify-center mb-4">
            <span className="text-4xl mr-4" aria-hidden="true">{currentGame.icon}</span>
            <div>
              <h1 className="text-3xl font-bold text-gray-900 dark:text-gray-100">
                {currentGame.title}
              </h1>
              <p className="text-lg text-gray-600 dark:text-gray-300">{currentGame.subtitle}</p>
            </div>
          </div>
          {/* EV-05: posición en la evaluación siempre visible */}
          <p className="text-sm font-semibold text-gray-700 dark:text-gray-200 mb-2">
            Actividad {games.findIndex(g => g.id === currentGame.id) + 1} de {games.length} · {sceneLabel}
          </p>

          {/* Barra de progreso */}
          <div className="mb-4">
            <ProgressBar
              current={progressCurrent}
              total={scoredScenes.length}
              label="Escena"
            />
          </div>

          {/* Información general solo en la PRIMERA escena */}
          {isFirstScene && (
            <div className="bg-white dark:bg-slate-800 rounded-lg p-4 shadow-sm transition-colors">
              <p className="text-sm text-gray-600 dark:text-gray-300 mb-2">
                <strong>Día:</strong> {currentGame.day} | <strong>Escenario:</strong> {currentGame.scenario}
              </p>
              <p className="text-gray-700 dark:text-gray-200">{currentGame.description}</p>
            </div>
          )}
        </div>

        {answeredScenes > 0 && !isCompletionScreen && (
          <p role="status" className="text-center text-sm font-semibold text-gray-700 dark:text-gray-200 mb-2">
            Respuesta guardada
          </p>
        )}

        {/* EV-06: pausa visible y respuesta reversible */}
        {!isCompletionScreen && (
        <div className="flex flex-wrap justify-center gap-3 mb-4">
          <button
            type="button"
            onClick={() => navigate('/games')}
            className="border border-gray-300 dark:border-gray-500 font-semibold py-2 px-5 rounded-lg focus:outline-none focus:ring-4 focus:ring-blue-300 dark:text-gray-100 min-h-[44px]"
          >
            Pausar y volver luego
          </button>
          {answeredScenes > 0 && (
            <button
              type="button"
              onClick={handleChangePreviousAnswer}
              className="border border-gray-300 dark:border-gray-500 font-semibold py-2 px-5 rounded-lg focus:outline-none focus:ring-4 focus:ring-blue-300 dark:text-gray-100 min-h-[44px]"
            >
              Cambiar mi respuesta anterior
            </button>
          )}
        </div>
        )}

        {/* Cierre claro de actividad (feedback 2026-12-22): qué ha
            pasado y qué sigue, con botones. Sin radio falso ni
            «Guardar y seguir». Tono adulto. */}
        {isCompletionScreen ? (
          <div className="bg-white dark:bg-slate-800 rounded-lg shadow-lg p-8 text-center transition-colors">
            <h2 className="text-2xl font-bold mb-3 dark:text-gray-100" tabIndex={-1} autoFocus>
              Actividad terminada
            </h2>
            <p role="status" className="text-lg text-gray-700 dark:text-gray-200 mb-2">
              {saveState === 'saved'
                ? 'Tus respuestas están guardadas.'
                : saveState === 'error'
                  ? 'No hemos podido guardar tus respuestas en tu cuenta todavía. Siguen en este dispositivo: pulsa «Reintentar guardado» antes de salir.'
                  : 'Guardando tus respuestas en tu cuenta…'}
            </p>
            {saveState === 'error' && (
              <button
                type="button"
                onClick={retrySave}
                className="mb-4 bg-blue-700 hover:bg-blue-800 text-white font-semibold py-3 px-8 rounded-lg focus:outline-none focus:ring-4 focus:ring-blue-300 min-h-[44px]"
              >
                Reintentar guardado
              </button>
            )}
            <p className="text-gray-600 dark:text-gray-300 mb-6">
              {allDoneAfterThis
                ? 'Has completado las 10 actividades. El siguiente paso es adjuntar tu currículum para generar tu informe.'
                : `Llevas ${effectiveCompletedCount} de ${games.length} actividades completadas. Puedes seguir con la siguiente o volver al menú y continuar cuando quieras.`}
            </p>
            <div className="flex flex-col sm:flex-row flex-wrap justify-center gap-3">
              {allDoneAfterThis ? (
                <button
                  type="button"
                  onClick={() => navigate('/upload-cv')}
                  className="bg-blue-700 hover:bg-blue-800 text-white font-semibold py-3 px-8 rounded-lg focus:outline-none focus:ring-4 focus:ring-blue-300 min-h-[44px]"
                >
                  Adjuntar mi currículum
                </button>
              ) : nextGame ? (
                <button
                  type="button"
                  onClick={() => navigate(`/games/${nextGame.id}`)}
                  className="bg-blue-700 hover:bg-blue-800 text-white font-semibold py-3 px-8 rounded-lg focus:outline-none focus:ring-4 focus:ring-blue-300 min-h-[44px]"
                >
                  Siguiente actividad: {nextGame.title}
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => navigate(`/games/${currentGame.id}/respuestas`)}
                className="border border-gray-300 dark:border-gray-500 font-semibold py-3 px-8 rounded-lg focus:outline-none focus:ring-4 focus:ring-blue-300 dark:text-gray-100 min-h-[44px]"
              >
                Ver mis respuestas
              </button>
              <button
                type="button"
                onClick={() => navigate('/games')}
                className="border border-gray-300 dark:border-gray-500 font-semibold py-3 px-8 rounded-lg focus:outline-none focus:ring-4 focus:ring-blue-300 dark:text-gray-100 min-h-[44px]"
              >
                Volver al menú de actividades
              </button>
            </div>
            {answeredScenes > 0 && (
              <button
                type="button"
                onClick={handleChangePreviousAnswer}
                className="mt-5 text-gray-600 hover:text-gray-800 dark:text-gray-300 dark:hover:text-gray-100 underline min-h-[44px]"
              >
                Cambiar mi última respuesta
              </button>
            )}
          </div>
        ) : showIntro ? (
          <ActivityIntro
            activityTitle={currentGame.title}
            activityNumber={games.findIndex(g => g.id === currentGame.id) + 1}
            totalActivities={games.length}
            totalScenes={scoredScenes.length}
            hasPracticeScene={currentGame.scenes.some((s) => s.practice)}
            onStart={() => setIntroDismissed(true)}
            onPause={() => navigate('/games')}
          />
        ) : (
        <div className="bg-white dark:bg-slate-800 rounded-lg shadow-lg overflow-hidden transition-colors">
          <GameScene
            key={currentScene!.id}
            scene={currentScene!}
            sceneIndex={Math.max(0, progressCurrent - 1)}
            totalScenes={scoredScenes.length}
            onSceneComplete={handleSceneComplete}
            onNextScene={handleNextScene}
            accessibility={{
              contrastLevel: accessibility.contrastLevel === 'alto' || accessibility.contrastLevel === 'muy-alto' ? 'high' : 'normal',
              fontScale: accessibility.fontScale,
              audioEnabled: accessibility.audioAssistiveMode,
              visualHelp: accessibility.showPictograms,
              timeExtensions: true
            }}
          />
        </div>
        )}

        {/* Navegación */}
        <div className="mt-8 flex justify-between">
          <button
            onClick={() => navigate('/games')}
            className="px-4 py-2 text-gray-600 hover:text-gray-800 dark:text-gray-300 dark:hover:text-gray-100"
          >
            ← Volver al menú
          </button>
        </div>
      </div>
    </div>
  )
}

export default GameScenePage
