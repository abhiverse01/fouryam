'use client';

/**
 * HUD
 * ---
 * Heads-up display: top-left stats, top-right clock + controls hint.
 * Numbers update at 1 Hz from the Game instance. The clock shows the
 * in-game time derived from the day/night phase.
 *
 * Pass 4: when stats includes drawCalls/triangles/chunkCount/lodDistribution
 * (i.e. debugPerf is on, toggled with F3), a perf readout panel appears
 * below the stats card.
 */

import type { GameStats } from '@/lib/fouryam/types';

interface HUDProps {
  stats: GameStats;
  selectedSlot: number;
  paused: boolean;
  onToggleHelp: () => void;
  onResume: () => void;
}

function formatTime(t: number): string {
  // t is 0..1 across the day. 0.0 = midnight, 0.5 = noon.
  const totalMinutes = Math.floor(t * 24 * 60);
  const h = Math.floor(totalMinutes / 60) % 24;
  const m = totalMinutes % 60;
  return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`;
}

function timeLabel(t: number): string {
  if (t < 0.22 || t >= 0.78) return 'Night';
  if (t < 0.30) return 'Dawn';
  if (t < 0.45) return 'Morning';
  if (t < 0.55) return 'Noon';
  if (t < 0.70) return 'Afternoon';
  return 'Dusk';
}

function formatK(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'k';
  return n.toString();
}

export function HUD({ stats, paused, onToggleHelp, onResume }: HUDProps) {
  const showPerf = stats.drawCalls != null;
  return (
    <div className="pointer-events-none absolute inset-0 z-10 font-sans">
      {/* Top-left stats card */}
      <div className="absolute top-4 left-4 rounded-xl bg-black/35 px-4 py-3 text-white text-xs backdrop-blur-md border border-white/10">
        <div className="flex items-center gap-2 mb-1">
          <span className="inline-block h-2 w-2 rounded-full bg-emerald-400" />
          <span className="text-white/70 uppercase tracking-wider text-[10px]">Session</span>
        </div>
        <div className="grid grid-cols-2 gap-x-4 gap-y-1">
          <span className="text-white/50">Placed</span>
          <span className="text-white/90 tabular-nums">{stats.blocksPlaced}</span>
          <span className="text-white/50">Removed</span>
          <span className="text-white/90 tabular-nums">{stats.blocksRemoved}</span>
          <span className="text-white/50">Walked</span>
          <span className="text-white/90 tabular-nums">{stats.distanceWalked.toFixed(1)} m</span>
          <span className="text-white/50">FPS</span>
          <span className="text-white/90 tabular-nums">{Math.round(stats.fps)}</span>
        </div>

        {/* Debug perf readout (Pass 4) — only when debugPerf is on (F3) */}
        {showPerf && (
          <div className="mt-3 pt-3 border-t border-white/10">
            <div className="flex items-center gap-2 mb-1">
              <span className="inline-block h-2 w-2 rounded-full bg-amber-400" />
              <span className="text-amber-200/80 uppercase tracking-wider text-[10px]">Perf (F3)</span>
            </div>
            <div className="grid grid-cols-2 gap-x-4 gap-y-1">
              <span className="text-white/50">Draws</span>
              <span className="text-white/90 tabular-nums">{stats.drawCalls}</span>
              <span className="text-white/50">Tris</span>
              <span className="text-white/90 tabular-nums">{formatK(stats.triangles ?? 0)}</span>
              <span className="text-white/50">Chunks</span>
              <span className="text-white/90 tabular-nums">{stats.chunkCount}</span>
              {stats.lodDistribution && (
                <>
                  <span className="text-white/50">LOD</span>
                  <span className="text-white/90 tabular-nums text-[10px]">
                    {stats.lodDistribution.near}/{stats.lodDistribution.mid}/{stats.lodDistribution.far}
                  </span>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Top-right clock + controls */}
      <div className="absolute top-4 right-4 flex flex-col items-end gap-2">
        <div className="rounded-xl bg-black/35 px-4 py-3 text-white text-right backdrop-blur-md border border-white/10">
          <div className="text-2xl font-light tabular-nums">{formatTime(stats.timeOfDay)}</div>
          <div className="text-[10px] uppercase tracking-[0.25em] text-amber-200/80">
            {timeLabel(stats.timeOfDay)}
          </div>
        </div>
        <button
          onClick={onToggleHelp}
          className="pointer-events-auto rounded-lg bg-black/35 px-3 py-1.5 text-xs text-white/80 hover:bg-black/55 backdrop-blur-md border border-white/10 transition"
        >
          ? Help
        </button>
        {paused && (
          <button
            onClick={onResume}
            className="pointer-events-auto rounded-lg bg-white text-stone-900 px-4 py-2 text-sm font-semibold hover:bg-amber-50 transition shadow-lg"
          >
            Resume
          </button>
        )}
      </div>

      {/* Bottom-left subtle prompt */}
      <div className="absolute bottom-6 left-4 text-white/40 text-xs">
        <kbd className="px-1.5 py-0.5 rounded bg-white/5 border border-white/10 font-mono">Esc</kbd> pause ·{' '}
        <kbd className="px-1.5 py-0.5 rounded bg-white/5 border border-white/10 font-mono">H</kbd> help
        {!showPerf && (
          <>
            {' · '}
            <kbd className="px-1.5 py-0.5 rounded bg-white/5 border border-white/10 font-mono">F3</kbd> perf
          </>
        )}
      </div>
    </div>
  );
}
