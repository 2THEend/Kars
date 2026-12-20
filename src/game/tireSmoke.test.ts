import test from 'node:test';
import assert from 'node:assert/strict';
import { computeDriftSlipIntensity } from './tireSmoke';
import {
  computeCarCameraDistance,
  stepSpringDamper,
  computeVelocityAlignedYaw,
  computeDynamicChaseParams,
  computeBodyTiltTargets,
  computeAntiRollTorque,
  shortestAngleDelta,
} from './vehicleHelpers';

test('computeDriftSlipIntensity stays zero when stopped or rolling straight, rises on slip/handbrake', () => {
  const fwd = { x: 0, y: 0, z: -1 };
  const right = { x: 1, y: 0, z: 0 };

  assert.equal(
    computeDriftSlipIntensity({ linvel: { x: 0, y: 0, z: 0 }, forwardWorld: fwd, rightWorld: right, handbrake: true }),
    0,
  );
  assert.equal(
    computeDriftSlipIntensity({ linvel: { x: 0, y: 0, z: -14 }, forwardWorld: fwd, rightWorld: right, handbrake: false }),
    0,
  );
  const hb = computeDriftSlipIntensity({
    linvel: { x: 0, y: 0, z: -8 },
    forwardWorld: fwd,
    rightWorld: right,
    handbrake: true,
  });
  assert.ok(hb > 0.7);
  const slide = computeDriftSlipIntensity({
    linvel: { x: 6, y: 0, z: -8 },
    forwardWorld: fwd,
    rightWorld: right,
    handbrake: false,
  });
  assert.ok(slide > 0.3);
});

test('computeCarCameraDistance matches carHeight / (0.40 * 2 * tan(FOV/2))', () => {
  const d = computeCarCameraDistance(1.4, 60, 0.4);
  const expected = 1.4 / (0.4 * 2 * Math.tan((30 * Math.PI) / 180));
  assert.ok(Math.abs(d - expected) < 1e-6);
});

test('stepSpringDamper converges smoothly without instability', () => {
  let state = { value: 0, velocity: 0 };
  for (let i = 0; i < 120; i++) {
    state = stepSpringDamper(state, 0.05, 1 / 60, 72, 13);
  }
  assert.ok(Math.abs(state.value - 0.05) < 0.002);
  assert.ok(Math.abs(state.velocity) < 0.01);
});

test('computeVelocityAlignedYaw triggers only >5 km/h and clamps lag so camera never swings beside car', () => {
  assert.ok(Math.abs(shortestAngleDelta(3.1, -3.1) - 0.08318530717958605) < 1e-6);

  // Under 5 km/h (1.0 m/s = 3.6 km/h) -> strictly follows heading
  const slow = computeVelocityAlignedYaw({
    headingYaw: 0.5,
    linvel: { x: 0.8, z: -0.6 },
    forwardWorld: { x: 0, z: -1 },
  });
  assert.equal(slow, 0.5);

  // Extreme drift angle -> clamped to maxYawLagRad (never swings beside car)
  const hardDrift = computeVelocityAlignedYaw({
    headingYaw: 1.2,
    linvel: { x: 0, z: -14 },
    forwardWorld: { x: -Math.sin(1.2), z: -Math.cos(1.2) },
  });
  assert.ok(Math.abs(hardDrift - 1.2) <= 0.360001);

  // Reversing keeps camera heading
  const rev = computeVelocityAlignedYaw({
    headingYaw: 0.3,
    linvel: { x: 0, z: 6 },
    forwardWorld: { x: 0, z: -1 },
  });
  assert.equal(rev, 0.3);
});

test('computeDynamicChaseParams limits pullback to <= 8% and keeps FOV constant at 60', () => {
  const idle = computeDynamicChaseParams({
    speedKmh: 0,
    baseDistance: 5.3,
    maxPullbackRatio: 0.06,
    baseFov: 60,
  });
  assert.equal(idle.distance, 5.3);
  assert.equal(idle.fov, 60);

  const top = computeDynamicChaseParams({
    speedKmh: 240,
    baseDistance: 5.3,
    maxPullbackRatio: 0.06,
    baseFov: 60,
  });
  assert.ok(top.distance <= 5.3 * 1.08 + 1e-6);
  assert.ok(top.distance > 5.3);
  assert.equal(top.fov, 60);
});

test('computeBodyTiltTargets clamps roll to +/-3.5 deg, accel pitch to +1 deg, brake pitch to -2 deg', () => {
  const DEG = Math.PI / 180;
  const hardTurn = computeBodyTiltTargets({
    steeringNormalized: 1,
    forwardSpeedMs: 30,
    forwardAccelMs2: 0,
    yawRateRadS: 5,
  });
  assert.ok(Math.abs(hardTurn.rollZ) <= 3.5 * DEG + 1e-6);
  assert.ok(hardTurn.rollZ < 0);

  const hardAccel = computeBodyTiltTargets({
    steeringNormalized: 0,
    forwardSpeedMs: 15,
    forwardAccelMs2: 20,
  });
  assert.ok(hardAccel.pitchX > 0 && hardAccel.pitchX <= 1.0 * DEG + 1e-6);

  const hardBrake = computeBodyTiltTargets({
    steeringNormalized: 0,
    forwardSpeedMs: 15,
    forwardAccelMs2: -25,
  });
  assert.ok(hardBrake.pitchX < 0 && hardBrake.pitchX >= -2.0 * DEG - 1e-6);
});

test('computeAntiRollTorque opposes chassis roll and pitch angles', () => {
  const t = computeAntiRollTorque({
    rollRad: 0.1,
    pitchRad: -0.05,
    angvelX: 0,
    angvelZ: 0.2,
  });
  assert.ok(t.z < 0); // restores positive roll back toward 0
  assert.ok(t.x > 0); // restores negative pitch back toward 0
});
