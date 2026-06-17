'use client';

import dynamic from 'next/dynamic';

/**
 * Fouryam — entry route
 * ----------------------
 * The whole game lives in <FouryamGame />. We load it dynamically without
 * SSR because Three.js needs the browser's WebGL context.
 *
 * While the dynamic import resolves, the loading screen shows the
 * "Fouryam" title with a blinking animation.
 */

const FouryamGame = dynamic(() => import('@/components/fouryam/FouryamGame'), {
  ssr: false,
  loading: () => (
    <div
      className="flex h-screen w-screen items-center justify-center"
      style={{ background: 'linear-gradient(180deg, #0a1018 0%, #0e1a14 50%, #060a06 100%)' }}
    >
      <style dangerouslySetInnerHTML={{
        __html: `
          @keyframes fouryam-blink-loading {
            0%, 100% { opacity: 1; }
            50% { opacity: 0.2; }
          }
        `
      }} />
      <h1
        style={{
          fontFamily: 'ui-serif, Georgia, "Times New Roman", serif',
          fontSize: 'clamp(2.5rem, 8vw, 5rem)',
          fontWeight: 300,
          letterSpacing: '0.12em',
          color: 'transparent',
          background: 'linear-gradient(180deg, rgba(255,250,235,1) 0%, rgba(210,200,170,0.85) 100%)',
          WebkitBackgroundClip: 'text',
          WebkitTextFillColor: 'transparent',
          backgroundClip: 'text',
          animation: 'fouryam-blink-loading 2.8s ease-in-out infinite',
        }}
      >
        Fouryam
      </h1>
    </div>
  ),
});

export default function Home() {
  return <FouryamGame />;
}
