'use client';

/**
 * Crosshair
 * ---------
 * Tiny center-screen crosshair drawn with pure CSS. Uses mix-blend-mode:
 * difference so it stays visible against any background (sky, grass,
 * shadow, lamp glow).
 */

export function Crosshair() {
  return (
    <div
      className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center"
      aria-hidden
    >
      <div className="relative" style={{ width: 22, height: 22, mixBlendMode: 'difference' }}>
        <div
          className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 bg-white"
          style={{ width: 2, height: 14, opacity: 0.9 }}
        />
        <div
          className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 bg-white"
          style={{ width: 14, height: 2, opacity: 0.9 }}
        />
      </div>
    </div>
  );
}
