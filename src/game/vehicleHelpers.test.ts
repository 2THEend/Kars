import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deriveChassisGeometry,
  computeDriveCommands,
  computeDownforceMagnitude,
  formatSpeedKmh,
  smoothSteering,
  computeTargetFov,
  computeCameraFollowAlpha,
  type CarTuningConfig,
} from './vehicleHelpers';

const TEST_CONFIG: CarTuningConfig = {
  name: 'Test Config',
  mass: 1650,
  wheelRadius: 0.34,
  suspensionRestLength: 0.42,
  maxSuspensionTravel: 0.28,
  suspensionStiffness: 28,
  suspensionCompression: 4.4,
  suspensionRelaxation: 4.8,
  maxSuspensionForce: 18000,
  frontTireFriction: 2.2,
  rearTireFriction: 2.0,
  frontSideFrictionStiffness: 2.1,
  rearSideFrictionStiffness: 1.9,
  engineForce: 4200,
  reverseForce: 2600,
  brakeForce: 140,
  handbrakeForce: 240,
  maxSteeringAngle: 0.52,
  steeringResponse: 8,
  downforce: 2.4,
  linearDamping: 0.08,
  angularDamping: 0.65,
  centerOfMassOffset: { x: 0, y: -0.1, z: 0.08 },
  wheelPositions: [
    { id: 'fl', isFront: true, isSteer: true, isDrive: false, xFactor: -0.82, yOffset: 0, zFactor: -0.6 },
    { id: 'fr', isFront: true, isSteer: true, isDrive: false, xFactor: 0.82, yOffset: 0, zFactor: -0.6 },
    { id: 'rl', isFront: false, isSteer: false, isDrive: true, xFactor: -0.82, yOffset: 0, zFactor: 0.6 },
    { id: 'rr', isFront: false, isSteer: false, isDrive: true, xFactor: 0.82, yOffset: 0, zFactor: 0.6 },
  ],
  chaseCameraOffset: { x: 0, y: 2.6, z: 6.4 },
  chaseLookOffset: { x: 0, y: 0.9, z: -2.8 },
  chaseFollowSpeed: 6.5,
  baseFov: 56,
  maxSpeedFovBoost: 8,
};

test('deriveChassisGeometry computes cuboid extents and 4 wheels from bounding box', () => {
  const geom = deriveChassisGeometry({ x: 2.0, y: 1.4, z: 4.6 }, TEST_CONFIG);

  assert.ok(geom.colliderHalfExtents.x > 0.8 && geom.colliderHalfExtents.x < 1.0);
  assert.ok(geom.colliderHalfExtents.z > 1.9 && geom.colliderHalfExtents.z < 2.3);
  assert.ok(geom.spawnCenterY > TEST_CONFIG.wheelRadius);
  assert.equal(geom.visualOffsetY, -geom.spawnCenterY);
  assert.equal(geom.wheelConnections.length, 4);

  const frontLeft = geom.wheelConnections[0];
  assert.equal(frontLeft.spec.id, 'fl');
  assert.ok(frontLeft.connectionCs.x < 0);
  assert.ok(frontLeft.connectionCs.z < 0); // front sits toward -Z
});

test('computeDriveCommands handles throttle, brake-to-reverse, steering, and handbrake', () => {
  const base = { throttle: false, brake: false, left: false, right: false, handbrake: false };

  // Throttle forward with nose facing -Z (forwardSign = -1)
  const fwd = computeDriveCommands({ ...base, throttle: true }, 0, TEST_CONFIG, -1);
  assert.equal(fwd.engineForce, -TEST_CONFIG.engineForce);
  assert.equal(fwd.directionLabel, 'D');

  // Brake while moving forward (speedAlongNose = +10 -> signed speed = -10)
  const braking = computeDriveCommands({ ...base, brake: true }, -10, TEST_CONFIG, -1);
  assert.equal(braking.engineForce, 0);
  assert.equal(braking.frontBrake, TEST_CONFIG.brakeForce);
  assert.ok(braking.rearBrake > 0);

  // Brake at standstill engages reverse
  const rev = computeDriveCommands({ ...base, brake: true }, 0, TEST_CONFIG, -1);
  assert.equal(rev.engineForce, TEST_CONFIG.reverseForce);
  assert.equal(rev.directionLabel, 'R');

  // Handbrake locks rear wheels and cuts drive force
  const hb = computeDriveCommands({ ...base, throttle: true, handbrake: true }, -8, TEST_CONFIG, -1);
  assert.equal(hb.engineForce, 0);
  assert.equal(hb.rearBrake, TEST_CONFIG.handbrakeForce);

  // Left and right steering angles
  const left = computeDriveCommands({ ...base, left: true }, 0, TEST_CONFIG, -1);
  const right = computeDriveCommands({ ...base, right: true }, 0, TEST_CONFIG, -1);
  assert.equal(left.targetSteering, TEST_CONFIG.maxSteeringAngle);
  assert.equal(right.targetSteering, -TEST_CONFIG.maxSteeringAngle);
});

test('computeDownforceMagnitude scales quadratically and clamps invalid inputs', () => {
  assert.equal(computeDownforceMagnitude(0, 2.4), 0);
  assert.ok(Math.abs(computeDownforceMagnitude(10, 2.4) - 240) < 1e-9);
  assert.ok(Math.abs(computeDownforceMagnitude(-10, 2.4) - 240) < 1e-9);
  assert.equal(computeDownforceMagnitude(Number.NaN, 2.4), 0);
});

test('formatSpeedKmh converts m/s to rounded non-negative km/h', () => {
  assert.equal(formatSpeedKmh(0), 0);
  assert.equal(formatSpeedKmh(10), 36);
  assert.equal(formatSpeedKmh(-27.7778), 100);
  assert.equal(formatSpeedKmh(Number.NaN), 0);
});

test('smoothSteering ramps gradually and settles ~95% in 0.2s', () => {
  let steering = 0;
  const target = 0.52;
  const dt = 1 / 60;

  // One frame should move smoothly, never snap instantaneously
  steering = smoothSteering(steering, target, dt, 0.2);
  assert.ok(steering > 0.05 && steering < 0.2);

  // After 12 frames (0.2s total at 60 Hz), steering should be ~95% of target
  for (let i = 1; i < 12; i++) {
    steering = smoothSteering(steering, target, dt, 0.2);
  }
  assert.ok(steering > target * 0.92 && steering < target);
  assert.equal(smoothSteering(0.25, target, 0, 0.2), 0.25);
});

test('computeTargetFov ramps from 60 deg up to capped high-speed FOV', () => {
  assert.equal(computeTargetFov(0, 60, 18, 140), 60);
  const mid = computeTargetFov(70, 60, 18, 140);
  assert.ok(mid > 68 && mid < 70);
  assert.equal(computeTargetFov(140, 60, 18, 140), 78);
  assert.equal(computeTargetFov(300, 60, 25, 140), 80); // hard cap at 80
});

test('computeCameraFollowAlpha stays bounded between 0 and 1', () => {
  assert.equal(computeCameraFollowAlpha(4.8, 0), 0);
  const alpha = computeCameraFollowAlpha(4.8, 1 / 60);
  assert.ok(alpha > 0.05 && alpha < 0.12);
  assert.ok(computeCameraFollowAlpha(4.8, 10) <= 1);
});
