import type { Vec3 } from './worldConfig';

export interface WheelSpec {
  id: 'fl' | 'fr' | 'rl' | 'rr';
  isFront: boolean;
  isSteer: boolean;
  isDrive: boolean;
  /** Fraction of chassis half-width (negative = left, positive = right). */
  xFactor: number;
  /** Vertical offset relative to rigid body center (meters). */
  yOffset: number;
  /** Fraction of chassis half-length (negative = front toward -Z, positive = rear toward +Z). */
  zFactor: number;
}

export interface CarTuningConfig {
  /** Display name shown in the on-screen HUD readout. */
  name: string;
  /** Total vehicle chassis mass in kilograms. */
  mass: number;
  /** Wheel radius in meters. */
  wheelRadius: number;
  /** Suspension spring rest length in meters. */
  suspensionRestLength: number;
  /** Maximum suspension travel in meters. */
  maxSuspensionTravel: number;
  /** Suspension spring stiffness coefficient (Rapier mass-normalized). */
  suspensionStiffness: number;
  /** Suspension compression damping coefficient. */
  suspensionCompression: number;
  /** Suspension rebound/relaxation damping coefficient. */
  suspensionRelaxation: number;
  /** Maximum suspension impulse force. */
  maxSuspensionForce: number;
  /** Longitudinal grip for front tires. */
  frontTireFriction: number;
  /** Longitudinal grip for rear tires (high by default for predictable grip). */
  rearTireFriction: number;
  /** Longitudinal grip for rear tires while DRIFT toggle is active. */
  driftRearTireFriction?: number;
  /** Lateral friction stiffness multiplier for front tires. */
  frontSideFrictionStiffness: number;
  /** Lateral friction stiffness multiplier for rear tires. */
  rearSideFrictionStiffness: number;
  /** Lateral friction stiffness multiplier for rear tires while DRIFT toggle is active. */
  driftRearSideFrictionStiffness?: number;
  /** Forward drive force applied per driven wheel (N). */
  engineForce: number;
  /** Reverse drive force applied per driven wheel (N). */
  reverseForce: number;
  /** Service braking force applied per wheel (N). */
  brakeForce: number;
  /** Handbrake locking force applied to rear wheels (N). */
  handbrakeForce: number;
  /** Maximum front wheel steering angle in radians. */
  maxSteeringAngle: number;
  /** Steering input ramp speed (rad/s equivalent factor). */
  steeringResponse: number;
  /** Steering input ramp time in seconds to reach ~95% of full lock. */
  steeringRampSeconds?: number;
  /** Per-fixed-step (60 Hz) analog steering lerp factor (0.1 = smooth). */
  steeringLerpFactor?: number;
  /** Aerodynamic downforce coefficient (N per (m/s)^2). */
  downforce: number;
  /** Linear air drag damping on the chassis rigid body. */
  linearDamping: number;
  /** Angular yaw/pitch/roll damping on the chassis rigid body. */
  angularDamping: number;
  /** Center-of-mass offset relative to chassis geometric center (meters) for collider placement. */
  centerOfMassOffset: Vec3;
  /** Low physics center-of-mass override in rigid-body local space (keeps collider safely lifted). */
  physicsCenterOfMassOffset?: Vec3;
  /** Relative layout of the 4 wheels derived from the loaded GLB bounding box. */
  wheelPositions: WheelSpec[];
  /** Chase camera offset behind and above the car (in car local space). */
  chaseCameraOffset: Vec3;
  /** Chase camera look-ahead offset relative to car position. */
  chaseLookOffset: Vec3;
  /** Chase camera exponential follow responsiveness (position drag). */
  chaseFollowSpeed: number;
  /** Chase camera look-target follow responsiveness. */
  chaseLookFollowSpeed?: number;
  /** SpringArm drag factor per 60 Hz frame (0.1 default; lower to 0.05 for heavier drag). */
  chaseDragFactor?: number;
  /** SpringArm distance behind the car (meters). */
  springArmDistance?: number;
  /** SpringArm height above the car pivot (meters). */
  springArmHeight?: number;
  /** Base field of view (degrees) for chase camera. */
  baseFov: number;
  /** Extra FOV added at high speed (degrees). */
  maxSpeedFovBoost: number;
  /** Speed (km/h) at which maximum FOV kick is reached. */
  maxFovSpeedKmh?: number;
  /** Degrees added to FOV per km/h of speed (60 + speedKmh * 0.1). */
  fovKickPerKmh?: number;
  /** Absolute maximum chase camera FOV (degrees). */
  maxFov?: number;
}

export interface DrivingInputState {
  throttle: boolean;
  brake: boolean;
  left: boolean;
  right: boolean;
  handbrake: boolean;
}

export interface DerivedChassisGeometry {
  colliderHalfExtents: Vec3;
  colliderLocalOffset: Vec3;
  spawnCenterY: number;
  visualOffsetY: number;
  wheelConnections: Array<{
    spec: WheelSpec;
    connectionCs: Vec3;
  }>;
}

export interface DriveCommand {
  engineForce: number;
  frontBrake: number;
  rearBrake: number;
  targetSteering: number;
  directionLabel: 'D' | 'R' | 'N';
}

/**
 * Derives Rapier cuboid collider dimensions, resting spawn height, visual offset,
 * and wheel hardpoints strictly from the loaded car's normalized bounding box.
 */
export function deriveChassisGeometry(
  carSize: Vec3,
  config: CarTuningConfig,
): DerivedChassisGeometry {
  const safeX = carSize.x > 0.5 ? carSize.x : 1.9;
  const safeY = carSize.y > 0.5 ? carSize.y : 1.4;
  const safeZ = carSize.z > 1.0 ? carSize.z : 4.6;

  const halfX = safeX * 0.44;
  const halfY = safeY * 0.28;
  const halfZ = safeZ * 0.45;

  // Estimate static spring compression under gravity (4 wheels sharing chassis weight).
  const gravity = 9.81;
  const rawCompression = gravity / Math.max(1, 4 * config.suspensionStiffness);
  const eqCompression = Math.min(config.suspensionRestLength * 0.45, rawCompression);
  const restingSuspensionLen = config.suspensionRestLength - eqCompression;

  // Place rigid body origin at the wheel hardpoint plane so rays clear the collider.
  const spawnCenterY = config.wheelRadius + restingSuspensionLen;

  // Visual carGroup has its wheel-contact line (min.y) at local y = 0.
  const visualOffsetY = -spawnCenterY;

  // Lift the cuboid collider slightly above the wheel centers to prevent ground dragging.
  const colliderLocalOffset: Vec3 = {
    x: config.centerOfMassOffset.x,
    y: halfY * 0.72 + config.centerOfMassOffset.y,
    z: config.centerOfMassOffset.z,
  };

  const wheelConnections = config.wheelPositions.map((spec) => ({
    spec,
    connectionCs: {
      x: (safeX * 0.5) * spec.xFactor,
      y: spec.yOffset,
      z: (safeZ * 0.5) * spec.zFactor,
    },
  }));

  return {
    colliderHalfExtents: { x: halfX, y: halfY, z: halfZ },
    colliderLocalOffset,
    spawnCenterY,
    visualOffsetY,
    wheelConnections,
  };
}

/**
 * Translates player input + current forward speed (signed along vehicle forward axis)
 * into Rapier DynamicRayCastVehicleController commands.
 *
 * Convention with car front facing -Z (Rapier forward axis = 2, i.e. +Z):
 * forward travel produces negative signed speed along +Z, so `forwardSign` flips
 * engineForce cleanly without scattering sign hacks through the loop.
 */
export function computeDriveCommands(
  input: DrivingInputState,
  signedForwardSpeedMs: number,
  config: CarTuningConfig,
  forwardSign: 1 | -1 = -1,
): DriveCommand {
  const speedAlongNose = signedForwardSpeedMs * forwardSign;
  const steerDir = (input.left ? 1 : 0) - (input.right ? 1 : 0);
  const targetSteering = steerDir * config.maxSteeringAngle;

  let engineForce = 0;
  let frontBrake = 0;
  let rearBrake = 0;

  if (input.throttle && !input.brake) {
    if (speedAlongNose < -1.0) {
      // Pressing gas while rolling backwards applies braking before accelerating.
      frontBrake = config.brakeForce;
      rearBrake = config.brakeForce;
    } else {
      engineForce = config.engineForce * forwardSign;
    }
  } else if (input.brake && !input.throttle) {
    if (speedAlongNose > 0.75) {
      // Pressing brake while moving forward decelerates sharply.
      frontBrake = config.brakeForce;
      rearBrake = config.brakeForce * 0.85;
    } else {
      // Once nearly stopped, switch smoothly into reverse drive.
      engineForce = -config.reverseForce * forwardSign;
    }
  } else if (!input.throttle && !input.brake && Math.abs(speedAlongNose) < 0.35) {
    // Gentle rolling hold at standstill so the car sits still on the grid.
    frontBrake = config.brakeForce * 0.12;
    rearBrake = config.brakeForce * 0.12;
  }

  if (input.handbrake) {
    rearBrake = Math.max(rearBrake, config.handbrakeForce);
    // Kill rear drive power while locking the rear axle with the handbrake.
    engineForce = 0;
  }

  let directionLabel: 'D' | 'R' | 'N' = 'N';
  if (input.brake && speedAlongNose <= 0.75) {
    directionLabel = 'R';
  } else if (speedAlongNose < -0.5) {
    directionLabel = 'R';
  } else if (input.throttle || speedAlongNose > 0.5) {
    directionLabel = 'D';
  }

  return {
    engineForce,
    frontBrake,
    rearBrake,
    targetSteering,
    directionLabel,
  };
}

/**
 * Computes downward aerodynamic force magnitude proportional to speed squared.
 */
export function computeDownforceMagnitude(speedMs: number, downforceCoeff: number): number {
  if (!Number.isFinite(speedMs) || !Number.isFinite(downforceCoeff) || downforceCoeff <= 0) {
    return 0;
  }
  return speedMs * speedMs * downforceCoeff;
}

/**
 * Converts speed in m/s to rounded display km/h magnitude.
 */
export function formatSpeedKmh(speedMs: number): number {
  if (!Number.isFinite(speedMs)) return 0;
  return Math.round(Math.abs(speedMs) * 3.6);
}

/**
 * Smoothly lerps current steering angle toward targetSteering so turning from
 * center to full lock settles smoothly (~95%) over `rampSeconds` (default 0.2s).
 */
export function smoothSteering(
  currentSteering: number,
  targetSteering: number,
  dt: number,
  rampSeconds = 0.2,
): number {
  if (!Number.isFinite(dt) || dt <= 0) return currentSteering;
  const safeRamp = Math.max(0.05, Number.isFinite(rampSeconds) ? rampSeconds : 0.2);
  // 1 - exp(-3) ~= 0.9502 reached at t === rampSeconds
  const alpha = 1 - Math.exp((-3 / safeRamp) * dt);
  return currentSteering + (targetSteering - currentSteering) * alpha;
}

/**
 * Computes frame-rate-independent lerp factor for weighted chase camera drag.
 */
export function computeCameraFollowAlpha(followSpeed: number, dt: number): number {
  if (!Number.isFinite(dt) || dt <= 0) return 0;
  if (!Number.isFinite(followSpeed) || followSpeed <= 0) return 0;
  return Math.min(1, 1 - Math.exp(-followSpeed * dt));
}

/**
 * Maps current speed (km/h) to a dynamic chase camera FOV between baseFov (e.g. 60)
 * and baseFov + maxFovBoost (capped at 80 deg for distortion-free speed kick).
 */
export function computeTargetFov(
  speedKmh: number,
  baseFov = 60,
  maxFovBoost = 18,
  maxSpeedKmh = 140,
): number {
  if (!Number.isFinite(speedKmh) || speedKmh <= 0) return baseFov;
  const safeMaxSpeed = Math.max(10, maxSpeedKmh);
  const t = Math.min(1, Math.max(0, speedKmh / safeMaxSpeed));
  return Math.min(80, baseFov + t * maxFovBoost);
}

/**
 * Exact analog steering step used inside the fixed 60 Hz vehicle update:
 * currentSteeringValue += (targetSteeringValue - currentSteeringValue) * lerpFactor
 */
export function stepAnalogSteering(
  currentSteeringValue: number,
  targetSteeringValue: number,
  lerpFactor = 0.1,
): number {
  const safeFactor = Math.min(1, Math.max(0, Number.isFinite(lerpFactor) ? lerpFactor : 0.1));
  return currentSteeringValue + (targetSteeringValue - currentSteeringValue) * safeFactor;
}

/**
 * Speed-kick FOV formula: clamp(baseFov + speedKmh * fovKickPerKmh, baseFov, maxFov).
 * Default: 60 + speedKmh * 0.1, capped at 85 deg.
 */
export function computeSpeedKmhFov(
  speedKmh: number,
  baseFov = 60,
  fovKickPerKmh = 0.1,
  maxFov = 85,
): number {
  if (!Number.isFinite(speedKmh) || speedKmh <= 0) return baseFov;
  return Math.min(maxFov, Math.max(baseFov, baseFov + speedKmh * fovKickPerKmh));
}

/**
 * Clamps free-look pitch offset (radians) so the SpringArm neither dives into
 * the tarmac nor flips over the roof.
 */
export function clampCameraPitch(
  pitchOffset: number,
  minPitch = -0.18,
  maxPitch = 0.85,
): number {
  if (!Number.isFinite(pitchOffset)) return 0;
  return Math.min(maxPitch, Math.max(minPitch, pitchOffset));
}

/**
 * Computes SpringArm world-space camera target and look-at target relative to the
 * car's yaw heading plus free-look yaw/pitch offsets.
 *
 * Nose faces -Z at carYaw = 0, so behind the car is +Z in local space.
 */
export function computeSpringArmTarget(params: {
  carPos: Vec3;
  carYaw: number;
  yawOffset: number;
  pitchOffset: number;
  distance: number;
  height: number;
  minGroundY?: number;
  pivotYOffset?: number;
  lookAhead?: number;
  lookAtYOffset?: number;
}): { cameraPos: Vec3; lookAtPos: Vec3 } {
  const {
    carPos,
    carYaw,
    yawOffset,
    pitchOffset,
    distance,
    height,
    minGroundY = 0.85,
    pivotYOffset = 0,
    lookAhead = 2.5,
    lookAtYOffset = 0.25,
  } = params;

  const totalYaw = carYaw + yawOffset;
  const clampedPitch = clampCameraPitch(pitchOffset);
  // Base pitch derived from arm height vs horizontal distance
  const basePitch = Math.atan2(height, Math.max(0.5, distance));
  const totalPitch = Math.min(1.25, Math.max(0.02, basePitch + clampedPitch));
  const radius = Math.hypot(distance, height);

  const horizDist = Math.cos(totalPitch) * radius;
  const vertOffset = Math.sin(totalPitch) * radius;

  const pivotY = carPos.y + pivotYOffset;
  const cameraPos: Vec3 = {
    x: carPos.x + Math.sin(totalYaw) * horizDist,
    y: Math.max(minGroundY, pivotY + vertOffset),
    z: carPos.z + Math.cos(totalYaw) * horizDist,
  };

  // Look ahead of the car and slightly above ground so the sedan sits in the lower half
  const lookAtPos: Vec3 = {
    x: carPos.x - Math.sin(totalYaw) * lookAhead,
    y: Math.max(0.25, pivotY + lookAtYOffset),
    z: carPos.z - Math.cos(totalYaw) * lookAhead,
  };

  return { cameraPos, lookAtPos };
}

/**
 * Computes the shortest signed angle difference (radians) wrapped to [-PI, PI].
 */
export function shortestAngleDelta(fromRad: number, toRad: number): number {
  let diff = (toRad - fromRad) % (Math.PI * 2);
  if (diff > Math.PI) diff -= Math.PI * 2;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

/**
 * Computes camera distance from the reference vertical face so an object of
 * `carHeight` fills `screenFraction` of viewport height at `fovDeg` vertical FOV.
 * Formula: distance = carHeight / (screenFraction * 2 * tan(FOV / 2))
 */
export function computeCarCameraDistance(
  carHeight: number,
  fovDeg = 60,
  screenFraction = 0.4,
): number {
  const safeHeight = Math.max(0.5, Number.isFinite(carHeight) ? carHeight : 1.4);
  const safeFraction = Math.min(0.85, Math.max(0.15, screenFraction));
  const halfFovRad = ((Math.min(110, Math.max(20, fovDeg)) * Math.PI) / 180) * 0.5;
  return safeHeight / (safeFraction * 2 * Math.tan(halfFovRad));
}

export interface SpringDamperState {
  value: number;
  velocity: number;
}

/**
 * Advances a semi-implicit Euler spring-damper toward `target` (never overshoots unstably).
 */
export function stepSpringDamper(
  state: SpringDamperState,
  target: number,
  dt: number,
  stiffness = 68,
  damping = 12,
): SpringDamperState {
  const safeDt = Math.min(Math.max(dt, 0), 0.05);
  if (safeDt <= 0) return state;
  const force = stiffness * (target - state.value) - damping * state.velocity;
  const nextVel = state.velocity + force * safeDt;
  const nextVal = state.value + nextVel * safeDt;
  return { value: nextVal, velocity: nextVel };
}

/**
 * Returns the chase camera's target yaw following the car's VELOCITY direction
 * ONLY when speed > 5 km/h (1.39 m/s), clamped relative to chassis heading so the
 * camera never swings beside the car during drifts.
 */
export function computeVelocityAlignedYaw(params: {
  headingYaw: number;
  linvel: { x: number; z: number };
  forwardWorld: { x: number; z: number };
  minBlendSpeedMs?: number;
  fullBlendSpeedMs?: number;
  maxYawLagRad?: number;
}): number {
  const {
    headingYaw,
    linvel,
    forwardWorld,
    minBlendSpeedMs = 5 / 3.6, // 5 km/h threshold
    fullBlendSpeedMs = 9.0,
    maxYawLagRad = 0.36, // ~20.6 deg cap so camera never swings beside car
  } = params;

  const vx = Number.isFinite(linvel.x) ? linvel.x : 0;
  const vz = Number.isFinite(linvel.z) ? linvel.z : 0;
  const horizSpeed = Math.hypot(vx, vz);
  if (horizSpeed <= minBlendSpeedMs) {
    return headingYaw;
  }

  // Only align to velocity when moving forward (never flip 180 deg in reverse)
  const fwdDot = vx * forwardWorld.x + vz * forwardWorld.z;
  if (fwdDot <= 0.4) {
    return headingYaw;
  }

  const velocityYaw = Math.atan2(-vx, -vz);
  const t = Math.min(
    1,
    Math.max(
      0,
      (horizSpeed - minBlendSpeedMs) / Math.max(0.5, fullBlendSpeedMs - minBlendSpeedMs),
    ),
  );
  const rawDelta = shortestAngleDelta(headingYaw, velocityYaw) * (t * 0.72);
  const clampedDelta = Math.max(-maxYawLagRad, Math.min(maxYawLagRad, rawDelta));
  return headingYaw + clampedDelta;
}

/**
 * Computes speed-driven chase distance pullback (strictly capped to <= 5-8%)
 * and constant vertical FOV (~60 deg) so apparent car size stays ~40% at rest
 * and never drops below ~35% at top speed.
 */
export function computeDynamicChaseParams(params: {
  speedKmh: number;
  baseDistance: number;
  maxPullbackRatio?: number;
  baseFov?: number;
  highSpeedKmh?: number;
}): {
  distance: number;
  fov: number;
} {
  const {
    speedKmh,
    baseDistance,
    maxPullbackRatio = 0.06, // +6% max pullback (strictly within 5-8%)
    baseFov = 60,
    highSpeedKmh = 180,
  } = params;

  const safeSpeed = Number.isFinite(speedKmh) ? Math.max(0, speedKmh) : 0;
  const safeRatio = Math.min(0.08, Math.max(0, maxPullbackRatio));
  const speedRatio = Math.min(1, safeSpeed / Math.max(20, highSpeedKmh));
  const eased = speedRatio * (2 - speedRatio);

  return {
    distance: baseDistance * (1 + eased * safeRatio),
    fov: baseFov,
  };
}

/**
 * Computes visual body-only pitch (X) and roll (Z) targets:
 * - Roll clamped to +/- 3.5 deg
 * - Pitch clamped to +/- 2.0 deg
 * - Acceleration = slight nose-up MAX 1.0 deg (no rear squat)
 * - Braking = slight nose-dive down to -2.0 deg
 */
export function computeBodyTiltTargets(params: {
  steeringNormalized: number;
  forwardSpeedMs: number;
  forwardAccelMs2: number;
  yawRateRadS?: number;
  maxRollRad?: number;
  maxAccelPitchRad?: number;
  maxBrakePitchRad?: number;
}): { rollZ: number; pitchX: number } {
  const DEG = Math.PI / 180;
  const {
    steeringNormalized,
    forwardSpeedMs,
    forwardAccelMs2,
    yawRateRadS = 0,
    maxRollRad = 3.5 * DEG,
    maxAccelPitchRad = 1.0 * DEG, // max 1 deg nose-up (no heavy squat)
    maxBrakePitchRad = 2.0 * DEG, // max 2 deg nose-dive
  } = params;

  const speedFactor = Math.min(1, Math.abs(forwardSpeedMs) / 14);
  const lateralCue =
    steeringNormalized * speedFactor * 0.72 +
    Math.max(-1, Math.min(1, yawRateRadS / 2.2)) * 0.45;
  const rollZ = Math.max(-maxRollRad, Math.min(maxRollRad, -lateralCue * maxRollRad));

  // Positive forwardAccel = accelerating (nose-up up to +1 deg)
  // Negative forwardAccel = braking (nose-dive down to -2 deg)
  let pitchX = 0;
  if (forwardAccelMs2 >= 0) {
    pitchX = Math.min(maxAccelPitchRad, (forwardAccelMs2 / 9) * maxAccelPitchRad);
  } else {
    pitchX = Math.max(-maxBrakePitchRad, (forwardAccelMs2 / 10) * maxBrakePitchRad);
  }
  const hardClamp = 2.0 * DEG;
  pitchX = Math.max(-hardClamp, Math.min(hardClamp, pitchX));

  return { rollZ, pitchX };
}

/**
 * Computes anti-roll restoring torque (local X pitch, local Z roll) so the
 * chassis resists tipping onto two wheels or flipping during aggressive drifts.
 */
export function computeAntiRollTorque(params: {
  rollRad: number;
  pitchRad: number;
  angvelX: number;
  angvelZ: number;
  rollStiffness?: number;
  rollDamping?: number;
  pitchStiffness?: number;
  pitchDamping?: number;
}): { x: number; z: number } {
  const {
    rollRad,
    pitchRad,
    angvelX,
    angvelZ,
    rollStiffness = 28000,
    rollDamping = 6500,
    pitchStiffness = 14000,
    pitchDamping = 4000,
  } = params;

  return {
    x: -pitchRad * pitchStiffness - angvelX * pitchDamping,
    z: -rollRad * rollStiffness - angvelZ * rollDamping,
  };
}
