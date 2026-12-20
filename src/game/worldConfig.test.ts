import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WORLD_CONFIG,
  CAMERA_PRESETS,
  getGroundBodyCenterY,
  computeSyncedGroundPosition,
  syncObjectTransform,
  advanceFixedStepAccumulator,
  computeSafeAspect,
} from './worldConfig';

test('ground rigid body center aligns collider top surface exactly at y = 0', () => {
  const centerY = getGroundBodyCenterY(0.5);
  assert.equal(centerY, -0.5);
  const topSurface = computeSyncedGroundPosition({ x: 0, y: centerY, z: 0 }, 0.5);
  assert.deepEqual(topSurface, { x: 0, y: 0, z: 0 });
});

test('syncObjectTransform copies Rapier translation and quaternion with optional Y offset', () => {
  let capturedPos: [number, number, number] | null = null;
  let capturedQuat: [number, number, number, number] | null = null;

  const mockMesh = {
    position: {
      set(x: number, y: number, z: number) {
        capturedPos = [x, y, z];
      },
    },
    quaternion: {
      set(x: number, y: number, z: number, w: number) {
        capturedQuat = [x, y, z, w];
      },
    },
  };

  syncObjectTransform(
    mockMesh,
    { x: 1.5, y: -0.5, z: -3.2 },
    { x: 0, y: 0.7071, z: 0, w: 0.7071 },
    WORLD_CONFIG.groundHalfThickness,
  );

  assert.deepEqual(capturedPos, [1.5, 0, -3.2]);
  assert.deepEqual(capturedQuat, [0, 0.7071, 0, 0.7071]);
});

test('fixed-timestep accumulator executes exact steps and clamps huge frame spikes', () => {
  const fixedDt = 1 / 60;

  // Slightly under one step -> 0 steps, retains remainder
  const r1 = advanceFixedStepAccumulator(0, 0.01, 0, fixedDt, 0.1, 4);
  assert.equal(r1.stepsExecuted, 0);
  assert.equal(r1.totalSteps, 0);
  assert.ok(Math.abs(r1.accumulator - 0.01) < 1e-9);

  // Two exact frames -> 2 steps
  const r2 = advanceFixedStepAccumulator(0, fixedDt * 2, 10, fixedDt, 0.1, 4);
  assert.equal(r2.stepsExecuted, 2);
  assert.equal(r2.totalSteps, 12);
  assert.ok(r2.accumulator < fixedDt);

  // Giant delta spike (tab switch) -> capped at maxSubSteps
  const r3 = advanceFixedStepAccumulator(0, 5.0, 0, fixedDt, 0.1, 4);
  assert.equal(r3.stepsExecuted, 4);
  assert.equal(r3.totalSteps, 4);
  assert.ok(r3.accumulator < fixedDt);

  // Negative or NaN delta -> safe no-op
  const r4 = advanceFixedStepAccumulator(0.005, Number.NaN, 3, fixedDt, 0.1, 4);
  assert.equal(r4.stepsExecuted, 0);
  assert.equal(r4.totalSteps, 3);
  assert.equal(r4.accumulator, 0.005);
});

test('computeSafeAspect handles zero and non-finite viewport sizes', () => {
  assert.equal(computeSafeAspect(1440, 900), 1.6);
  assert.equal(computeSafeAspect(0, 900), 16 / 9);
  assert.equal(computeSafeAspect(1440, 0), 16 / 9);
  assert.equal(computeSafeAspect(Number.NaN, 500), 16 / 9);
});

test('camera presets are well-formed above the ground plane', () => {
  for (const preset of Object.values(CAMERA_PRESETS)) {
    assert.ok(preset.position.y > 0, `Preset ${preset.id} should stay above y=0`);
    assert.ok(preset.label.length > 0);
  }
});
