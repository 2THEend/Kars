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
  /** Longitudinal grip for rear tires (slightly lower lets rear rotate cleanly). */
  rearTireFriction: number;
  /** Lateral friction stiffness multiplier for front tires. */
  frontSideFrictionStiffness: number;
  /** Lateral friction stiffness multiplier for rear tires. */
  rearSideFrictionStiffness: number;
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
  /** Aerodynamic downforce coefficient (N per (m/s)^2). */
  downforce: number;
  /** Linear air drag damping on the chassis rigid body. */
  linearDamping: number;
  /** Angular yaw/pitch/roll damping on the chassis rigid body. */
  angularDamping: number;
  /** Center-of-mass offset relative to chassis geometric center (meters). */
  centerOfMassOffset: Vec3;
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
  /** Base field of view (degrees) for chase camera. */
  baseFov: number;
  /** Extra FOV added at high speed (degrees). */
  maxSpeedFovBoost: number;
  /** Speed (km/h) at which maximum FOV kick is reached. */
  maxFovSpeedKmh?: number;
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
