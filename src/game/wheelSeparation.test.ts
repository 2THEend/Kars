import * as THREE from 'three';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyWheelPart,
  wheelIndexFromPosition,
  stepWheelSpinAngle,
  computeWheelForwardSpeed,
  separateCarWheels,
} from './wheelSeparation';

test('classifyWheelPart distinguishes spinning wheel parts, calipers, and chassis', () => {
  assert.equal(classifyWheelPart('Object_13', ['TARMAC_TYRE_TREAD']), 'spin');
  assert.equal(classifyWheelPart('Object_14', ['TARMAC_TYRE_WALL']), 'spin');
  assert.equal(classifyWheelPart('Object_15', ['TARMAC_WHEEL']), 'spin');
  assert.equal(classifyWheelPart('Object_6', ['DISCS']), 'spin');
  assert.equal(classifyWheelPart('wheel_fl', []), 'spin');
  assert.equal(classifyWheelPart('Object_4', ['CALIPER']), 'caliper');
  assert.equal(classifyWheelPart('Object_5', ['CAR_BODY_PAINT']), 'chassis');
  assert.equal(classifyWheelPart('Object_16', ['WINDOW_GLASS']), 'chassis');
});

test('wheelIndexFromPosition maps normalized corners to FL=0, FR=1, RL=2, RR=3', () => {
  assert.equal(wheelIndexFromPosition(-0.8, -1.4), 0); // FL
  assert.equal(wheelIndexFromPosition(0.8, -1.4), 1); // FR
  assert.equal(wheelIndexFromPosition(-0.8, 1.4), 2); // RL
  assert.equal(wheelIndexFromPosition(0.8, 1.4), 3); // RR
});

test('stepWheelSpinAngle rolls forward negatively around X and locks under handbrake', () => {
  const fwd = stepWheelSpinAngle(0, 10, 0.34, 0.1, false);
  assert.ok(fwd < 0);
  assert.ok(Math.abs(fwd - -1 / 0.34) < 1e-9);

  const rev = stepWheelSpinAngle(0, -10, 0.34, 0.1, false);
  assert.ok(rev > 0);

  const locked = stepWheelSpinAngle(1.25, 15, 0.34, 0.1, true);
  assert.equal(locked, 1.25);
});

test('separateCarWheels preserves carRotationY so rims face +/-X and FL/FR sit at -Z', () => {
  // Raw model nose points along +X, width along Z (like the Mercedes C63 AMG GLB)
  // Wheel discs oriented with normal along Z in raw space become +/-X after rotation.y = +PI/2
  const positions: number[] = [];
  const normals: number[] = [];
  const addQuad = (cx: number, cy: number, cz: number, nz: number) => {
    const s = 0.34;
    // Small flat square in X-Y plane, thin along Z (normal +/-Z in raw space)
    positions.push(
      cx - s, cy - s, cz,
      cx + s, cy - s, cz,
      cx + s, cy + s, cz,
      cx - s, cy - s, cz,
      cx + s, cy + s, cz,
      cx - s, cy + s, cz,
    );
    for (let i = 0; i < 6; i++) normals.push(0, 0, nz);
  };
  // In raw space (+X front, -Z right, +Z left):
  addQuad(1.4, 0.34, 0.85, 1);  // FL after +PI/2 Y rotation -> (-0.85, 0.34, -1.4)
  addQuad(1.4, 0.34, -0.85, -1); // FR -> (+0.85, 0.34, -1.4)
  addQuad(-1.4, 0.34, 0.85, 1); // RL -> (-0.85, 0.34, +1.4)
  addQuad(-1.4, 0.34, -0.85, -1); // RR -> (+0.85, 0.34, +1.4)

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));

  const mat = new THREE.MeshStandardMaterial({ name: 'TARMAC_WHEEL' });
  const merged = new THREE.Mesh(geo, mat);
  merged.name = 'Object_15';

  const rawModel = new THREE.Group();
  rawModel.add(merged);

  const carGroup = new THREE.Group();
  carGroup.add(rawModel);
  carGroup.rotation.y = Math.PI / 2;

  const rigs = separateCarWheels(carGroup, 0.34);
  assert.equal(rigs.length, 4);

  const fl = rigs[0];
  const fr = rigs[1];
  const rl = rigs[2];
  const rr = rigs[3];

  assert.equal(fl.id, 'fl');
  assert.equal(fr.id, 'fr');
  assert.equal(rl.id, 'rl');
  assert.equal(rr.id, 'rr');

  // Verify hub positions are in rotated chassis space (front = -Z, left = -X)
  assert.ok(fl.localHubCenter.z < -1.0 && fl.localHubCenter.x < -0.5);
  assert.ok(fr.localHubCenter.z < -1.0 && fr.localHubCenter.x > 0.5);
  assert.ok(rl.localHubCenter.z > 1.0 && rl.localHubCenter.x < -0.5);
  assert.ok(rr.localHubCenter.z > 1.0 && rr.localHubCenter.x > 0.5);

  // Verify wheel mesh normals face +/-X (NOT +/-Z!)
  const flMesh = fl.spin.children[0] as THREE.Mesh;
  const flNorm = flMesh.geometry.getAttribute('normal');
  assert.ok(Math.abs(flNorm.getX(0)) > 0.99, `expected X normal, got ${flNorm.getX(0)}`);
  assert.ok(Math.abs(flNorm.getZ(0)) < 0.01, `expected ~0 Z normal, got ${flNorm.getZ(0)}`);
});

test('computeWheelForwardSpeed zeroes standstill jitter and projects along car forward vector', () => {
  const fwd = { x: 0, y: 0, z: -1 };
  assert.equal(computeWheelForwardSpeed({ x: 0, y: 0, z: 0 }, fwd), 0);
  assert.equal(computeWheelForwardSpeed({ x: 0, y: 0, z: -0.05 }, fwd), 0); // deadzone
  assert.equal(computeWheelForwardSpeed({ x: 5, y: 0, z: 0 }, fwd), 0); // pure sideways slide
  assert.equal(computeWheelForwardSpeed({ x: 0, y: 0, z: -12 }, fwd), 12); // forward along -Z
  assert.equal(computeWheelForwardSpeed({ x: 0, y: 0, z: 6 }, fwd), -6); // reverse along +Z
});
