export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

export interface SyncTarget {
  position: { set(x: number, y: number, z: number): unknown };
  quaternion: { set(x: number, y: number, z: number, w: number): unknown };
}

export type CameraPresetId = 'overview' | 'low' | 'top';

export interface CameraPreset {
  id: CameraPresetId;
  label: string;
  position: Vec3;
  target: Vec3;
}

export const WORLD_CONFIG = {
  /** Side length of the square physics & visual ground plane in meters. */
  groundSize: 200,
  /** Half-thickness of the static ground box collider so top sits flush at y = 0. */
  groundHalfThickness: 0.5,
  /** Number of subdivisions drawn by the primary GridHelper. */
  gridDivisions: 40,
  /** Y lift above y = 0 to prevent coplanar Z-fighting with the ground mesh. */
  gridYOffset: 0.05,
  /** Standard Earth gravitational acceleration (m/s^2). */
  gravity: { x: 0, y: -9.81, z: 0 } as Vec3,
  /** Fixed simulation timestep (60 Hz). */
  fixedTimestep: 1 / 60,
  /** Maximum frame delta accepted to prevent spiral-of-death after tab switches. */
  maxFrameDelta: 0.1,
  /** Maximum physics sub-steps executed during a single render frame. */
  maxSubSteps: 4,
  /** Horizon fog & sky clear color (hex). */
  skyColor: 0xdce5ee,
  /** Neutral gray tarmac/concrete surface base color (hex). */
  groundColor: 0x626a75,
} as const;

export const CAMERA_PRESETS: Record<CameraPresetId, CameraPreset> = {
  overview: {
    id: 'overview',
    label: 'Overview',
    position: { x: 26, y: 18, z: 32 },
    target: { x: 0, y: 0, z: 0 },
  },
  low: {
    id: 'low',
    label: 'Track Eye',
    position: { x: 0, y: 2.2, z: 18 },
    target: { x: 0, y: 0.8, z: -20 },
  },
  top: {
    id: 'top',
    label: 'Top Down',
    position: { x: 0, y: 65, z: 0.1 },
    target: { x: 0, y: 0, z: 0 },
  },
};

export interface StepAccumulatorState {
  accumulator: number;
  stepsExecuted: number;
  totalSteps: number;
}

/**
 * Computes the body center Y translation so a box collider's top surface lies at y = 0.
 */
export function getGroundBodyCenterY(halfThickness = WORLD_CONFIG.groundHalfThickness): number {
  return -Math.abs(halfThickness);
}

/**
 * Computes the visual top-surface position from a Rapier rigid body transform.
 */
export function computeSyncedGroundPosition(
  bodyTranslation: Vec3,
  surfaceOffsetY = WORLD_CONFIG.groundHalfThickness,
): Vec3 {
  return {
    x: bodyTranslation.x,
    y: bodyTranslation.y + surfaceOffsetY,
    z: bodyTranslation.z,
  };
}

/**
 * Copies a Rapier rigid body translation and rotation onto a Three.js Object3D.
 */
export function syncObjectTransform(
  target: SyncTarget,
  translation: Vec3,
  rotation: Quat,
  surfaceOffsetY = 0,
): void {
  target.position.set(translation.x, translation.y + surfaceOffsetY, translation.z);
  target.quaternion.set(rotation.x, rotation.y, rotation.z, rotation.w);
}

/**
 * Advances a fixed-timestep accumulator and reports how many physics steps to run.
 */
export function advanceFixedStepAccumulator(
  currentAccumulator: number,
  frameDeltaSeconds: number,
  totalStepsSoFar: number,
  fixedTimestep = WORLD_CONFIG.fixedTimestep,
  maxFrameDelta = WORLD_CONFIG.maxFrameDelta,
  maxSubSteps = WORLD_CONFIG.maxSubSteps,
): StepAccumulatorState {
  const safeDelta = Number.isFinite(frameDeltaSeconds)
    ? Math.max(0, Math.min(frameDeltaSeconds, maxFrameDelta))
    : 0;

  let accumulator = currentAccumulator + safeDelta;
  let stepsExecuted = 0;

  while (accumulator >= fixedTimestep && stepsExecuted < maxSubSteps) {
    accumulator -= fixedTimestep;
    stepsExecuted += 1;
  }

  // Discard excess accumulated time if we hit the sub-step cap.
  if (stepsExecuted === maxSubSteps && accumulator >= fixedTimestep) {
    accumulator = accumulator % fixedTimestep;
  }

  return {
    accumulator,
    stepsExecuted,
    totalSteps: totalStepsSoFar + stepsExecuted,
  };
}

/**
 * Computes a safe camera aspect ratio for arbitrary container dimensions.
 */
export function computeSafeAspect(width: number, height: number): number {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return 16 / 9;
  }
  return width / height;
}
