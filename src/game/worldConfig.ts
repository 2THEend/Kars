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

export type CameraPresetId = 'chase' | 'overview' | 'low' | 'top';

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
  /** Served URL for the Mercedes C63 AMG GLB placed under public/models/. */
  carModelUrl: 'models/mercedes_benz_c63_amg.glb',
  /** Target real-world car length in meters used for Box3 scale normalization. */
  carTargetLength: 4.6,
  /** Initial spawn world position for the car model (clear of origin gizmo). */
  carPosition: { x: 0, y: 0, z: -12 } as Vec3,
  /** Timeout threshold (ms) before showing an on-screen slow-load warning. */
  carLoadWarningMs: 5000,
} as const;

export const CAMERA_PRESETS: Record<CameraPresetId, CameraPreset> = {
  chase: {
    id: 'chase',
    label: 'Chase',
    position: { x: 0, y: 1.25, z: -5.9 },
    target: { x: 0, y: 1.05, z: -16.5 },
  },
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

export interface CarNormalization {
  scale: number;
  offset: Vec3;
  normalizedSize: Vec3;
}

/**
 * Computes uniform scale and inner-model translation offset from a raw Box3
 * so the longest horizontal axis equals `targetLength` (default 4.6 m),
 * horizontal center sits at local (0, 0), and min.y (wheel-contact line) sits at y = 0.
 */
export function computeCarNormalization(
  min: Vec3,
  max: Vec3,
  targetLength = WORLD_CONFIG.carTargetLength,
): CarNormalization {
  const sizeX = max.x - min.x;
  const sizeY = max.y - min.y;
  const sizeZ = max.z - min.z;
  const currentLength = Math.max(sizeX, sizeZ);

  if (!Number.isFinite(currentLength) || currentLength <= 0) {
    return {
      scale: 1,
      offset: { x: 0, y: 0, z: 0 },
      normalizedSize: { x: 0, y: 0, z: 0 },
    };
  }

  const scale = targetLength / currentLength;
  const centerX = ((min.x + max.x) / 2) * scale;
  const centerZ = ((min.z + max.z) / 2) * scale;
  const bottomY = min.y * scale;

  return {
    scale,
    offset: {
      x: -centerX,
      y: -bottomY,
      z: -centerZ,
    },
    normalizedSize: {
      x: sizeX * scale,
      y: sizeY * scale,
      z: sizeZ * scale,
    },
  };
}

