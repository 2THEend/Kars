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
  computeCarNormalization,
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

test('computeCarNormalization scales cm-sized models to 4.6m and grounds min.y to 0', () => {
  // Simulate a Sketchfab sedan exported in centimeters with offset origin
  const min = { x: -100, y: 12, z: -230 };
  const max = { x: 100, y: 152, z: 230 };
  const result = computeCarNormalization(min, max, 4.6);

  assert.ok(Math.abs(result.scale - 0.01) < 1e-9);
  assert.ok(Math.abs(result.normalizedSize.z - 4.6) < 1e-9);
  assert.ok(Math.abs(result.normalizedSize.x - 2.0) < 1e-9);
  assert.ok(Math.abs(result.normalizedSize.y - 1.4) < 1e-9);
  // Wheel-contact line after scale + offset must sit at y = 0
  assert.ok(Math.abs(min.y * result.scale + result.offset.y) < 1e-9);
  // Horizontal center must sit at x = 0, z = 0
  assert.ok(Math.abs(((min.x + max.x) / 2) * result.scale + result.offset.x) < 1e-9);
  assert.ok(Math.abs(((min.z + max.z) / 2) * result.scale + result.offset.z) < 1e-9);
});

test('computeCarNormalization handles X-aligned cars and degenerate boxes safely', () => {
  const xAligned = computeCarNormalization(
    { x: -4.0, y: -0.2, z: -1.6 },
    { x: 5.2, y: 2.6, z: 1.6 },
    4.6,
  );
  assert.ok(Math.abs(xAligned.scale - 0.5) < 1e-9);
  assert.ok(Math.abs(xAligned.normalizedSize.x - 4.6) < 1e-9);
  assert.ok(Math.abs(-0.2 * xAligned.scale + xAligned.offset.y) < 1e-9);

  const degenerate = computeCarNormalization(
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 0, z: 0 },
    4.6,
  );
  assert.equal(degenerate.scale, 1);
  assert.deepEqual(degenerate.offset, { x: 0, y: 0, z: 0 });
});

