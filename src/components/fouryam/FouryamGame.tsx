'use client';

/**
 * FouryamGame
 * ------------
 * Top-level React wrapper that:
 *   - Mounts a <canvas> and instantiates the imperative Game class on it.
 *   - Bridges React state <-> Game callbacks (stats, slot, lock).
 *   - Renders the HUD, hotbar, crosshair and start overlay.
 *
 * The entire Three.js world lives outside React's reconciliation — React
 * only owns the DOM overlay. This keeps re-renders cheap even when the
 * game is rendering 60 FPS.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Game } from '@/lib/fouryam/Game';
import { HOTBAR, BLOCKS } from '@/lib/fouryam/Blocks';
import type { GameStats } from '@/lib/fouryam/types';
import { DEFAULT_SETTINGS, type GameSettings } from '@/lib/fouryam/types';
import { StartScreen } from './StartScreen';
import { HUD } from './HUD';
import { Crosshair } from './Crosshair';
import { Hotbar } from './Hotbar';
import { HelpPanel } from './HelpPanel';

export default function FouryamGame() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gameRef = useRef<Game | null>(null);
  const [started, setStarted] = useState(false);
  const [locked, setLocked] = useState(false);
  const [stats, setStats] = useState<GameStats>({
    blocksPlaced: 0,
    blocksRemoved: 0,
    distanceWalked: 0,
    fps: 0,
    timeOfDay: 0.3,
  });
  const [selectedSlot, setSelectedSlot] = useState(0);
  const [showHelp, setShowHelp] = useState(false);
  const [settings] = useState<GameSettings>({ ...DEFAULT_SETTINGS });

  // Mount the game once on first render
  useEffect(() => {
    if (!canvasRef.current) return;
    const game = new Game({
      onStats: setStats,
      onLockChange: (l) => setLocked(l),
      onSlotChange: (s) => setSelectedSlot(s),
    });
    gameRef.current = game;
    game.setSettings(settings);
    game.mount(canvasRef.current);

    return () => {
      game.dispose();
      gameRef.current = null;
    };
  }, []);

  // Apply settings changes
  useEffect(() => {
    gameRef.current?.setSettings(settings);
  }, [settings]);

  const handleStart = useCallback(() => {
    setStarted(true);
    setShowHelp(false);
    // Must be in a user gesture — requestPointerLock requires it
    gameRef.current?.start();
  }, []);

  const handleResume = useCallback(() => {
    gameRef.current?.start();
  }, []);

  const handleSelectSlot = useCallback((i: number) => {
    gameRef.current?.selectSlot(i);
  }, []);

  const handleToggleHelp = useCallback(() => {
    setShowHelp((s) => !s);
  }, []);

  // Toggle help with H key (only when game is locked)
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.code === 'KeyH' && locked) {
        e.preventDefault();
        setShowHelp((s) => !s);
      } else if (e.code === 'Escape' && showHelp) {
        setShowHelp(false);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [locked, showHelp]);

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-black select-none">
      <canvas
        ref={canvasRef}
        className="block h-full w-full outline-none"
        style={{ touchAction: 'none' }}
      />

      {/* Crosshair only when actually playing */}
      {locked && <Crosshair />}

      {/* HUD only when game has started (even if paused, so stats are visible) */}
      {started && (
        <HUD
          stats={stats}
          selectedSlot={selectedSlot}
          paused={!locked}
          onToggleHelp={handleToggleHelp}
          onResume={handleResume}
        />
      )}

      {/* Hotbar */}
      {started && (
        <Hotbar
          slots={HOTBAR}
          blocks={BLOCKS}
          selected={selectedSlot}
          onSelect={handleSelectSlot}
          visible={locked}
        />
      )}

      {/* Help overlay */}
      {showHelp && <HelpPanel onClose={() => setShowHelp(false)} />}

      {/* Start screen — covers everything until the user clicks Play */}
      {!started && <StartScreen onStart={handleStart} />}

      {/* Pause overlay — shown when the user presses Esc mid-game */}
      {started && !locked && !showHelp && (
        <PauseOverlay onResume={handleResume} onHelp={handleToggleHelp} />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Pause overlay                                                      *
 * ------------------------------------------------------------------ */

function PauseOverlay({ onResume, onHelp }: { onResume: () => void; onHelp: () => void }) {
  return (
    <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-black/55 backdrop-blur-sm text-white">
      <h2 className="font-serif text-5xl tracking-wide mb-3 drop-shadow-lg">Paused</h2>
      <p className="text-white/70 mb-8">Take a breath. The meadow will wait.</p>
      <button
        onClick={onResume}
        className="px-8 py-3 rounded-full bg-white text-stone-900 font-semibold tracking-wide hover:bg-amber-50 transition shadow-lg"
      >
        Resume building
      </button>
      <button
        onClick={onHelp}
        className="mt-4 text-white/70 hover:text-white underline underline-offset-4"
      >
        Controls & help
      </button>
    </div>
  );
}
