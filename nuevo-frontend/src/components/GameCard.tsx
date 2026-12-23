import React from 'react';
import {
  ArrowRight,
  BookOpen,
  Check,
  Compass,
  Heart,
  Lightbulb,
  ListChecks,
  Lock,
  MessageCircle,
  RefreshCw,
  Scale,
  Search,
  User,
  Users,
  type LucideIcon,
} from 'lucide-react';
import type { Game } from '../types/game';

export type GameCardStatus = 'done' | 'in-progress' | 'next' | 'locked';

interface GameCardProps {
  game: Game;
  /** Posición de la actividad, empezando en 1. */
  number: number;
  total: number;
  status: GameCardStatus;
  onOpen: () => void;
}

/** El campo `icon` de cada actividad es el nombre de un icono de lucide. */
const ICONS: Record<string, LucideIcon> = {
  Compass,
  Search,
  Lightbulb,
  MessageCircle,
  BookOpen,
  RefreshCw,
  User,
  Heart,
  Scale,
  Users,
};

const STATUS_TEXT: Record<GameCardStatus, string> = {
  done: 'Terminada',
  'in-progress': 'En curso',
  next: 'Siguiente',
  locked: 'Bloqueada',
};

const STATUS_CLASSES: Record<GameCardStatus, string> = {
  done: 'bg-green-100 text-green-900',
  'in-progress': 'bg-brand-100 text-brand-800',
  next: 'bg-brand-100 text-brand-800',
  locked: 'bg-gray-200 text-gray-700',
};

const ACTION_TEXT: Record<Exclude<GameCardStatus, 'locked'>, string> = {
  done: 'Ver mis respuestas',
  'in-progress': 'Continuar',
  next: 'Empezar',
};

/**
 * Tarjeta de una actividad en el panel. No es un botón entero: lleva
 * un único botón con texto propio, y la bloqueada explica cuándo se abre.
 */
const GameCard: React.FC<GameCardProps> = ({ game, number, total, status, onOpen }) => {
  const Icon = ICONS[game.icon] ?? ListChecks;
  const StatusIcon = status === 'done' ? Check : status === 'locked' ? Lock : null;

  return (
    <div className="card card-compact flex h-full flex-col">
      <div className="flex flex-wrap items-start gap-4">
        <span
          className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl ${
            status === 'done' ? 'bg-green-100 text-green-900' : status === 'locked' ? 'bg-gray-200 text-gray-700' : 'bg-brand-100 text-brand-800'
          }`}
        >
          <Icon aria-hidden="true" size={26} />
        </span>
        <div className="min-w-0 grow basis-40">
          <p className="text-sm font-semibold text-gray-700">
            Actividad {number} de {total}
          </p>
          <h3 className="text-gray-900">{game.title}</h3>
          <p className="mt-1 text-sm text-gray-700">{game.subtitle}</p>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <span
          className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-sm font-semibold ${STATUS_CLASSES[status]}`}
        >
          {StatusIcon && <StatusIcon aria-hidden="true" size={16} />}
          {STATUS_TEXT[status]}
        </span>

        {status === 'locked' ? (
          <p className="text-sm text-gray-700">Se abre al terminar la anterior</p>
        ) : (
          <button
            type="button"
            onClick={onOpen}
            className={status === 'done' ? 'btn-link' : 'btn btn-secondary'}
          >
            <span>{ACTION_TEXT[status]}<span className="sr-only">: {game.title}</span></span>
            {status !== 'done' && <ArrowRight aria-hidden="true" size={18} />}
          </button>
        )}
      </div>
    </div>
  );
};

export default GameCard;
