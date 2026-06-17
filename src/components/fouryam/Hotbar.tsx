'use client';

/**
 * Hotbar
 * ------
 * The 9-slot block picker pinned to the bottom of the screen. Each slot
 * shows a small coloured cube preview and the index (1-9). The active
 * slot is highlighted. Clicking a slot selects it (only when the game is
 * not pointer-locked; otherwise the cursor is hidden).
 */

import { BLOCKS, type BlockId, type BlockDef } from '@/lib/fouryam/Blocks';

interface HotbarProps {
  slots: BlockId[];
  blocks: Record<BlockId, BlockDef>;
  selected: number;
  onSelect: (i: number) => void;
  visible: boolean;
}

export function Hotbar({ slots, blocks, selected, onSelect, visible }: HotbarProps) {
  return (
    <div
      className={`pointer-events-auto absolute bottom-6 left-1/2 -translate-x-1/2 z-20 flex gap-2 rounded-2xl bg-black/35 px-3 py-2 backdrop-blur-md border border-white/10 transition-opacity duration-300 ${
        visible ? 'opacity-100' : 'opacity-0'
      }`}
    >
      {slots.map((id, i) => {
        const def = blocks[id];
        const isActive = i === selected;
        return (
          <button
            key={id}
            onClick={() => onSelect(i)}
            title={`${def.name} — ${def.description}`}
            className={`group relative flex h-14 w-14 items-center justify-center rounded-lg transition-all ${
              isActive
                ? 'bg-white/90 ring-2 ring-amber-300 scale-105'
                : 'bg-white/10 hover:bg-white/20'
            }`}
          >
            {/* Mini cube preview */}
            <span
              className="block h-8 w-8 rounded-sm shadow-inner"
              style={{
                background: `linear-gradient(135deg, #${def.color.toString(16).padStart(6, '0')} 0%, rgba(0,0,0,0.45) 130%)`,
                boxShadow: isActive
                  ? 'inset 0 0 0 1px rgba(255,255,255,0.4), 0 4px 12px rgba(0,0,0,0.4)'
                  : 'inset 0 0 0 1px rgba(0,0,0,0.25), 0 2px 4px rgba(0,0,0,0.3)',
              }}
            />
            <span
              className={`absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold ${
                isActive ? 'bg-amber-400 text-stone-900' : 'bg-black/50 text-white/70'
              }`}
            >
              {i + 1}
            </span>
            <span
              className={`absolute -bottom-7 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-md bg-black/80 px-2 py-0.5 text-xs text-white opacity-0 transition-opacity group-hover:opacity-100 pointer-events-none ${
                isActive ? 'opacity-100' : ''
              }`}
            >
              {def.name}
            </span>
          </button>
        );
      })}
    </div>
  );
}
