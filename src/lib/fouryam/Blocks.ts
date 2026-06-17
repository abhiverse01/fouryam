/**
 * Fouryam — block type catalogue
 * ------------------------------
 * Each entry drives both the visual look (color, emissive, transparency)
 * and the gameplay behaviour (fluid, light source) of a cube the player
 * can place in the world. New blocks can be added here without touching
 * the rest of the engine — the instanced-mesh pipeline picks them up
 * automatically.
 */

import type { BlockDef, BlockId } from './types';

export const BLOCKS: Record<BlockId, BlockDef> = {
  grass: {
    id: 'grass',
    name: 'Grass',
    color: 0x6aa84f,
    roughness: 0.95,
    metalness: 0.0,
    normalStrength: 0.6,
    atlasTile: 'grass',
    description: 'Soft tufted grass. The default skin of the world.',
  },
  dirt: {
    id: 'dirt',
    name: 'Dirt',
    color: 0x8b6f47,
    roughness: 1.0,
    metalness: 0.0,
    normalStrength: 0.8,
    atlasTile: 'dirt',
    description: 'Rich, dark soil perfect for foundations.',
  },
  stone: {
    id: 'stone',
    name: 'Stone',
    color: 0x8a8d92,
    roughness: 0.85,
    metalness: 0.0,
    normalStrength: 0.7,
    atlasTile: 'stone',
    description: 'Cool grey stone. Strong and weather-proof.',
  },
  sand: {
    id: 'sand',
    name: 'Sand',
    color: 0xe6d6a8,
    roughness: 0.9,
    metalness: 0.0,
    normalStrength: 0.4,
    atlasTile: 'sand',
    description: 'Warm beach sand. Shifts underfoot.',
  },
  wood: {
    id: 'wood',
    name: 'Wood Log',
    color: 0x6b4f2a,
    roughness: 0.8,
    metalness: 0.0,
    normalStrength: 0.7,
    atlasTile: 'wood',
    description: 'A sturdy tree trunk. Stack to build cabins.',
  },
  leaves: {
    id: 'leaves',
    name: 'Leaves',
    color: 0x4a7a3a,
    transparent: true,
    roughness: 0.9,
    metalness: 0.0,
    normalStrength: 0.5,
    atlasTile: 'leaves',
    description: 'Rustling green canopy.',
  },
  brick: {
    id: 'brick',
    name: 'Brick',
    color: 0xa8472b,
    roughness: 0.9,
    metalness: 0.0,
    normalStrength: 0.6,
    atlasTile: 'brick',
    description: 'Fired clay brick. Classic wall material.',
  },
  road: {
    id: 'road',
    name: 'Road',
    color: 0x2b2b30,
    roughness: 0.7,
    metalness: 0.0,
    normalStrength: 0.5,
    atlasTile: 'road',
    description: 'Smooth asphalt for paving highways.',
  },
  cobble: {
    id: 'cobble',
    name: 'Cobblestone',
    color: 0x6f6f78,
    roughness: 0.9,
    metalness: 0.0,
    normalStrength: 0.9,
    atlasTile: 'cobble',
    description: 'Old-world cobblestone for paths and walls.',
  },
  planks: {
    id: 'planks',
    name: 'Planks',
    color: 0xb88a4d,
    roughness: 0.75,
    metalness: 0.0,
    normalStrength: 0.6,
    atlasTile: 'planks',
    description: 'Planed timber planks. Floors and fences.',
  },
  glass: {
    id: 'glass',
    name: 'Glass',
    color: 0xa9d8f0,
    transparent: true,
    roughness: 0.05,
    metalness: 0.0,
    normalStrength: 0.1,
    atlasTile: 'glass',
    description: 'Transparent pane. Lets the sunshine in.',
  },
  water: {
    id: 'water',
    name: 'Water',
    color: 0x2a6f97,
    transparent: true,
    fluid: true,
    roughness: 0.05,
    metalness: 0.0,
    normalStrength: 0.5,
    atlasTile: 'water',
    description: 'Rippling water. Reflects the sky.',
  },
  snow: {
    id: 'snow',
    name: 'Snow',
    color: 0xf4f8ff,
    roughness: 0.6,
    metalness: 0.0,
    normalStrength: 0.3,
    atlasTile: 'snow',
    description: 'Crisp packed snow. For winter scenes.',
  },
  lamp: {
    id: 'lamp',
    name: 'Lamp',
    color: 0xf7d774,
    emissive: 0xffcc55,
    roughness: 0.3,
    metalness: 0.6,
    normalStrength: 0.4,
    atlasTile: 'lamp',
    description: 'Warm glowing block. Glows at night via emissive material.',
  },
};

/**
 * Hotbar ordering — the 9 slots reachable via keys 1-9 and the mouse wheel.
 * Order matters for player ergonomics: building materials first, decorative
 * blocks last.
 */
export const HOTBAR: BlockId[] = [
  'grass',
  'dirt',
  'stone',
  'cobble',
  'planks',
  'brick',
  'wood',
  'glass',
  'lamp',
];

/** Quick lookup for "is this block solid" (i.e. blocks player movement). */
export function isSolid(id: BlockId | undefined): boolean {
  if (!id) return false;
  const def = BLOCKS[id];
  return !def?.fluid;
}

/** Quick lookup for "is this block opaque" (used for face culling later). */
export function isOpaque(id: BlockId | undefined): boolean {
  if (!id) return false;
  const def = BLOCKS[id];
  return !def?.transparent;
}
