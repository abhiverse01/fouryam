'use client';

/**
 * StartScreen (Directive VII redesign)
 * ------------------------------------
 * Complete visual overhaul: blinking title, animated mist, refined
 * typography, elegant control hints, and a premium editorial feel.
 */

import { useEffect, useState } from 'react';

interface StartScreenProps {
  onStart: () => void;
}

export function StartScreen({ onStart }: StartScreenProps) {
  const [mounted, setMounted] = useState(false);
  const [titleVisible, setTitleVisible] = useState(false);

  useEffect(() => {
    const t1 = requestAnimationFrame(() => setMounted(true));
    const t2 = setTimeout(() => setTitleVisible(true), 400);
    return () => { cancelAnimationFrame(t1); clearTimeout(t2); };
  }, []);

  return (
    <div
      className={`absolute inset-0 z-40 flex flex-col items-center justify-center text-white transition-all duration-1200 ${
        mounted ? 'opacity-100' : 'opacity-0'
      }`}
      style={{
        background: 'linear-gradient(180deg, #0a1018 0%, #0e1a14 30%, #0a1208 70%, #060a06 100%)',
      }}
    >
      {/* Animated mist layers */}
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          background: 'radial-gradient(ellipse 80% 40% at 50% 60%, rgba(60,90,60,0.06) 0%, transparent 70%)',
        }}
      />
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          background: 'radial-gradient(ellipse 60% 30% at 50% 0%, rgba(120,150,180,0.04) 0%, transparent 60%)',
        }}
      />

      <div className={`relative flex flex-col items-center max-w-2xl px-6 text-center transition-all duration-1000 ${mounted ? 'translate-y-0' : 'translate-y-6'}`}>

        {/* Blinking title */}
        <h1
          className={`text-6xl md:text-7xl lg:text-8xl mb-3 font-light tracking-[0.12em] transition-opacity duration-800 ${
            titleVisible ? '' : 'opacity-0'
          }`}
          style={{
            fontFamily: 'ui-serif, Georgia, "Times New Roman", serif',
            animation: 'fouryam-blink 2.8s ease-in-out infinite',
            textShadow: '0 0 60px rgba(180,200,160,0.15)',
            background: 'linear-gradient(180deg, rgba(255,250,235,1) 0%, rgba(210,200,170,0.85) 100%)',
            WebkitBackgroundClip: 'text',
            WebkitTextFillColor: 'transparent',
            backgroundClip: 'text',
          }}
        >
          Fouryam
        </h1>

        {/* Tagline */}
        <p className="text-amber-100/50 text-[10px] tracking-[0.7em] mb-5 uppercase font-light">
          a quiet building game
        </p>

        {/* Divider */}
        <div className="flex items-center gap-3 mb-8">
          <div className="h-px w-16 bg-gradient-to-r from-transparent to-white/20" />
          <div className="h-1.5 w-1.5 rounded-full bg-amber-200/30" />
          <div className="h-px w-16 bg-gradient-to-l from-transparent to-white/20" />
        </div>

        {/* Description */}
        <p className="text-white/60 text-base leading-relaxed mb-2 max-w-md font-light">
          An endless meadow under a slow sun. Lay roads, raise walls,
          plant lanterns — there are no goals, no enemies, no score.
        </p>
        <p className="text-white/30 text-xs mb-10 italic tracking-wide">
          Refresh the page and the world begins anew.
        </p>

        {/* CTA */}
        <button
          onClick={onStart}
          className="group relative overflow-hidden rounded-full transition-all duration-300 hover:scale-[1.03] active:scale-[0.98]"
          style={{
            background: 'linear-gradient(135deg, rgba(255,252,240,0.95) 0%, rgba(230,225,205,0.9) 100%)',
            boxShadow: '0 8px 32px rgba(0,0,0,0.3)',
          }}
        >
          <span className="block px-12 py-3.5 text-stone-900 font-medium tracking-[0.2em] text-xs uppercase">
            Enter the meadow
          </span>
          <span
            className="absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-500"
            style={{
              background: 'linear-gradient(110deg, transparent 30%, rgba(255,255,255,0.4) 50%, transparent 70%)',
            }}
          />
        </button>

        {/* Control hints — minimal inline */}
        <div className="mt-14 flex flex-wrap items-center justify-center gap-x-5 gap-y-2.5 text-white/35 text-xs">
          {[
            ['WASD', 'walk'],
            ['L-Click', 'place'],
            ['R-Click', 'remove'],
            ['Space', 'jump'],
            ['Shift', 'sprint'],
            ['1–9', 'blocks'],
            ['Ctrl+Z', 'undo'],
          ].map(([key, label]) => (
            <div key={key} className="flex items-center gap-1.5">
              <kbd className="px-2 py-0.5 rounded bg-white/[0.05] border border-white/10 font-mono text-[10px] text-white/50">
                {key}
              </kbd>
              <span className="text-white/30">{label}</span>
            </div>
          ))}
        </div>

        {/* Credit */}
        <p className="mt-12 text-[10px] text-white/20 tracking-[0.2em]">
          Built by{' '}
          <a
            href="https://abhishekshah.vercel.app"
            target="_blank"
            rel="noopener noreferrer"
            className="text-white/35 hover:text-white/60 transition-colors underline-offset-2 hover:underline"
          >
            Abhishek Shah
          </a>
          {' · '}
          <a
            href="mailto:abhishek.aimarine@gmail.com"
            className="text-white/35 hover:text-white/60 transition-colors underline-offset-2 hover:underline"
          >
            abhishek.aimarine@gmail.com
          </a>
        </p>
      </div>

      {/* Blinking animation keyframes */}
      <style jsx>{`
        @keyframes fouryam-blink {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.3; }
        }
      `}</style>
    </div>
  );
}
