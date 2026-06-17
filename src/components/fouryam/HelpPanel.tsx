'use client';

/**
 * HelpPanel
 * ---------
 * In-game help overlay. Lists all controls and a short description of
 * every block type. Closes on Esc or by clicking outside the card.
 */

import { useEffect } from 'react';
import { BLOCKS, HOTBAR } from '@/lib/fouryam/Blocks';

interface HelpPanelProps {
  onClose: () => void;
}

const CONTROL_GROUPS: { group: string; rows: [string, string][] }[] = [
  {
    group: 'Movement',
    rows: [
      ['W A S D', 'Walk around the meadow'],
      ['Arrow keys', 'Alternate movement keys'],
      ['Shift', 'Sprint (small FOV boost for sense of speed)'],
      ['Space', 'Jump — floaty, on purpose'],
      ['Mouse', 'Look around (when pointer is locked)'],
    ],
  },
  {
    group: 'Building',
    rows: [
      ['Left click', 'Place a block at the aimed spot'],
      ['Right click', 'Remove the aimed block'],
      ['1 — 9', 'Pick a block type from the hotbar'],
      ['Mouse wheel', 'Cycle forward / back through the hotbar'],
      ['Crosshair', 'White outline shows where the next block will land'],
    ],
  },
  {
    group: 'Build Tools',
    rows: [
      ['Ctrl + Z', 'Undo the last action'],
      ['Ctrl + Shift + Z', 'Redo (or Ctrl + Y)'],
      ['Enter', 'Mark a selection corner (press twice for A and B)'],
      ['C', 'Copy the selected region into clipboard'],
      ['V', 'Paste clipboard at the aimed position'],
      ['M', 'Toggle X-axis mirror symmetry'],
      ['N', 'Toggle Z-axis mirror symmetry'],
    ],
  },
  {
    group: 'Session',
    rows: [
      ['Esc', 'Pause — release the mouse, freeze the world'],
      ['H', 'Toggle this help panel'],
      ['P', 'Pause / resume (alternative to Esc)'],
      ['F3', 'Toggle debug perf readout'],
      ['Refresh', 'Start a brand new world. There is no save.'],
    ],
  },
];

export function HelpPanel({ onClose }: HelpPanelProps) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.code === 'Escape' || e.code === 'KeyH') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onClose]);

  return (
    <div
      className="absolute inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        className="relative max-h-[88vh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-stone-900/95 p-8 text-white shadow-2xl border border-white/10"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          onClick={onClose}
          className="absolute top-4 right-4 flex h-8 w-8 items-center justify-center rounded-full bg-white/10 hover:bg-white/20 text-white/70"
          aria-label="Close"
        >
          ×
        </button>

        <h2 className="font-serif text-3xl mb-2">Fouryam — Field Guide</h2>
        <p className="text-white/60 text-sm mb-6 italic">
          A meditative builder. No goals, no score, no enemies. Just you, the
          sun, and an endless field.
        </p>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-8">
          {CONTROL_GROUPS.map((g) => (
            <div key={g.group}>
              <h3 className="text-amber-200/80 text-xs uppercase tracking-[0.25em] mb-3">
                {g.group}
              </h3>
              <ul className="space-y-2 text-sm">
                {g.rows.map(([k, d]) => (
                  <li key={k} className="flex flex-col">
                    <span className="font-mono text-white/90 text-xs">{k}</span>
                    <span className="text-white/55 text-xs">{d}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        <h3 className="text-amber-200/80 text-xs uppercase tracking-[0.25em] mb-3">
          Block library
        </h3>
        <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
          {HOTBAR.map((id, i) => {
            const def = BLOCKS[id];
            const hex = '#' + def.color.toString(16).padStart(6, '0');
            return (
              <div
                key={id}
                className="flex items-center gap-3 rounded-lg bg-white/5 p-3"
              >
                <div
                  className="h-8 w-8 rounded shadow-inner"
                  style={{
                    background: `linear-gradient(135deg, ${hex} 0%, rgba(0,0,0,0.45) 130%)`,
                    boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.15)',
                  }}
                />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-white/40 font-mono">{i + 1}</span>
                    <span className="text-sm font-medium">{def.name}</span>
                  </div>
                  <div className="text-xs text-white/50 truncate">{def.description}</div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="mt-8 pt-6 border-t border-white/10 text-xs text-white/40">
          Tip: place lamp blocks (slot 9) around your build so it glows after
          dusk. The day cycle takes 10 minutes — enough time to enjoy both
          morning and night without rushing.
        </div>

        {/* Developer credit — same quiet line as the start screen */}
        <div className="mt-6 pt-4 border-t border-white/5 text-xs text-white/35">
          Built by{' '}
          <a
            href="https://abhishekshah.vercel.app"
            target="_blank"
            rel="noopener noreferrer"
            className="text-white/55 underline-offset-2 hover:text-white/80 hover:underline transition-colors"
          >
            Abhishek Shah
          </a>
          {' · '}
          <a
            href="mailto:abhishek.aimarine@gmail.com"
            className="text-white/55 underline-offset-2 hover:text-white/80 hover:underline transition-colors"
          >
            abhishek.aimarine@gmail.com
          </a>
        </div>
      </div>
    </div>
  );
}
