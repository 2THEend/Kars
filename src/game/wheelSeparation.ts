import * as THREE from 'three';

export type WheelCornerId = 'fl' | 'fr' | 'rl' | 'rr';
export type WheelPartRole = 'spin' | 'caliper' | 'chassis';

export interface DetachedWheelRig {
  id: WheelCornerId;
  index: number; // 0=fl, 1=fr, 2=rl, 3=rr
  isFront: boolean;
  /** Detached root added directly to the main Three.js scene (tracks position + chassis quat * steering Y). */
  root: THREE.Group;
  /** Non-spinning knuckle sub-group (brake caliper, tracks suspension & steering only). */
  knuckle: THREE.Group;
  /** Spinning wheel sub-group centered at hub (tire, rim, brake disc; rotates on local X). */
  spin: THREE.Group;
  /** Measured hub center in normalized car_model_root space (wheel contact y = 0, front = -Z). */
  localHubCenter: THREE.Vector3;
  /** Measured wheel radius in meters (derived from tire geometry bounding box). */
  radius: number;
  /** Accumulated roll angle around local X axis (radians). */
  spinAngle: number;
}

export const WHEEL_CORNER_IDS: readonly WheelCornerId[] = ['fl', 'fr', 'rl', 'rr'] as const;

const SPIN_PATTERN = /(tyre|tire|wheel|rim|disc|rotor)/i;
const CALIPER_PATTERN = /caliper/i;

/**
 * Classifies a mesh/material name as a spinning wheel part, brake caliper, or static chassis.
 */
export function classifyWheelPart(
  meshName: string,
  materialNames: string[],
): WheelPartRole {
  const combined = [meshName, ...materialNames].join(' ');
  if (CALIPER_PATTERN.test(combined)) return 'caliper';
  if (SPIN_PATTERN.test(combined)) return 'spin';
  return 'chassis';
}

/**
 * Maps a point in normalized car-local space (nose toward -Z, left toward -X)
 * to wheel corner index: 0=FL, 1=FR, 2=RL, 3=RR.
 */
export function wheelIndexFromPosition(x: number, z: number): 0 | 1 | 2 | 3 {
  const isFront = z < 0;
  const isLeft = x < 0;
  if (isFront && isLeft) return 0; // fl
  if (isFront && !isLeft) return 1; // fr
  if (!isFront && isLeft) return 2; // rl
  return 3; // rr
}

/**
 * Advances wheel spin angle (radians) around local X axis for a nose facing -Z.
 * Forward motion (+speedAlongNoseMs) rolls the wheel forward (-X rotation by right-hand rule).
 */
export function stepWheelSpinAngle(
  currentAngle: number,
  speedAlongNoseMs: number,
  wheelRadius: number,
  dt: number,
  locked = false,
): number {
  if (locked || !Number.isFinite(speedAlongNoseMs) || !Number.isFinite(dt) || dt <= 0) {
    return currentAngle;
  }
  const safeRadius = Math.max(0.15, Number.isFinite(wheelRadius) ? wheelRadius : 0.34);
  return currentAngle - (speedAlongNoseMs * dt) / safeRadius;
}

/**
 * Projects chassis world-space linear velocity onto the vehicle's forward unit
 * vector and applies a small standstill deadzone so parked wheels stay completely still.
 */
export function computeWheelForwardSpeed(
  linvel: { x: number; y: number; z: number },
  forwardWorld: { x: number; y: number; z: number },
  deadzoneMs = 0.08,
): number {
  const vx = Number.isFinite(linvel.x) ? linvel.x : 0;
  const vy = Number.isFinite(linvel.y) ? linvel.y : 0;
  const vz = Number.isFinite(linvel.z) ? linvel.z : 0;
  const speed = vx * forwardWorld.x + vy * forwardWorld.y + vz * forwardWorld.z;
  return Math.abs(speed) < deadzoneMs ? 0 : speed;
}

interface BucketData {
  positions: number[];
  normals: number[];
  uvs: number[];
  material: THREE.Material | THREE.Material[];
  role: 'spin' | 'caliper';
  name: string;
}

/**
 * Splits a merged BufferGeometry into 4 corner geometries based on each triangle's
 * centroid transformed into `carRoot` local space (front = -Z, left = -X).
 */
function splitMeshIntoFourCorners(
  mesh: THREE.Mesh,
  carRoot: THREE.Group,
  role: 'spin' | 'caliper',
): Array<BucketData | null> {
  const geom = mesh.geometry;
  const posAttr = geom.getAttribute('position');
  if (!posAttr) return [null, null, null, null];

  const normAttr = geom.getAttribute('normal') ?? null;
  const uvAttr = geom.getAttribute('uv') ?? null;
  const indexAttr = geom.getIndex();

  // Transform vertices from mesh local space into normalized chassis space
  // (preserves carRoot.rotation such as carRotationY so nose = -Z and axle = X)
  carRoot.updateMatrixWorld(true);
  mesh.updateMatrixWorld(true);
  const carRootWorldPos = new THREE.Vector3().setFromMatrixPosition(carRoot.matrixWorld);
  const removeRootTranslation = new THREE.Matrix4().makeTranslation(
    -carRootWorldPos.x,
    -carRootWorldPos.y,
    -carRootWorldPos.z,
  );
  const toCarLocal = new THREE.Matrix4().multiplyMatrices(
    removeRootTranslation,
    mesh.matrixWorld,
  );
  const normalMat = new THREE.Matrix3().getNormalMatrix(toCarLocal);

  const buckets: BucketData[] = [0, 1, 2, 3].map((idx) => ({
    positions: [],
    normals: [],
    uvs: [],
    material: mesh.material,
    role,
    name: `${mesh.name}_${WHEEL_CORNER_IDS[idx]}`,
  }));

  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const nTmp = new THREE.Vector3();

  const triCount = indexAttr ? Math.floor(indexAttr.count / 3) : Math.floor(posAttr.count / 3);

  for (let t = 0; t < triCount; t++) {
    const i0 = indexAttr ? indexAttr.getX(t * 3) : t * 3;
    const i1 = indexAttr ? indexAttr.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = indexAttr ? indexAttr.getX(t * 3 + 2) : t * 3 + 2;

    v0.fromBufferAttribute(posAttr, i0).applyMatrix4(toCarLocal);
    v1.fromBufferAttribute(posAttr, i1).applyMatrix4(toCarLocal);
    v2.fromBufferAttribute(posAttr, i2).applyMatrix4(toCarLocal);

    const cx = (v0.x + v1.x + v2.x) / 3;
    const cz = (v0.z + v1.z + v2.z) / 3;
    const bucket = buckets[wheelIndexFromPosition(cx, cz)];

    bucket.positions.push(v0.x, v0.y, v0.z, v1.x, v1.y, v1.z, v2.x, v2.y, v2.z);

    if (normAttr) {
      for (const idx of [i0, i1, i2]) {
        nTmp.fromBufferAttribute(normAttr, idx).applyMatrix3(normalMat).normalize();
        bucket.normals.push(nTmp.x, nTmp.y, nTmp.z);
      }
    }

    if (uvAttr) {
      for (const idx of [i0, i1, i2]) {
        bucket.uvs.push(uvAttr.getX(idx), uvAttr.getY(idx));
      }
    }
  }

  return buckets.map((b) => (b.positions.length > 0 ? b : null));
}

function buildMeshFromBucket(bucket: BucketData, hubCenter: THREE.Vector3): THREE.Mesh {
  const geo = new THREE.BufferGeometry();
  // Recenter geometry around its wheel hub center so local rotation spins cleanly in place
  const centeredPositions = new Float32Array(bucket.positions.length);
  for (let i = 0; i < bucket.positions.length; i += 3) {
    centeredPositions[i] = bucket.positions[i] - hubCenter.x;
    centeredPositions[i + 1] = bucket.positions[i + 1] - hubCenter.y;
    centeredPositions[i + 2] = bucket.positions[i + 2] - hubCenter.z;
  }
  geo.setAttribute('position', new THREE.BufferAttribute(centeredPositions, 3));

  if (bucket.normals.length === bucket.positions.length) {
    geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(bucket.normals), 3));
  } else {
    geo.computeVertexNormals();
  }

  if (bucket.uvs.length === (bucket.positions.length / 3) * 2) {
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(bucket.uvs), 2));
  }

  const mesh = new THREE.Mesh(geo, bucket.material);
  mesh.name = bucket.name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * Identifies and detaches all 4 wheels from a normalized car GLB group (`carRoot`,
 * where wheel contact sits at y = 0 and nose faces -Z). Supports both pre-separated
 * wheel nodes and Sketchfab material-merged wheel meshes (like the Mercedes C63 AMG).
 *
 * Original wheel meshes are removed from `carRoot` so the chassis renders cleanly
 * with no frozen duplicate wheels left behind.
 */
export function separateCarWheels(
  carRoot: THREE.Group,
  fallbackRadius = 0.34,
): DetachedWheelRig[] {
  carRoot.updateMatrixWorld(true);

  const carRootWorldPos = new THREE.Vector3().setFromMatrixPosition(carRoot.matrixWorld);
  const removeRootTranslation = new THREE.Matrix4().makeTranslation(
    -carRootWorldPos.x,
    -carRootWorldPos.y,
    -carRootWorldPos.z,
  );
  const candidates: Array<{ mesh: THREE.Mesh; role: 'spin' | 'caliper'; isMerged: boolean }> = [];

  carRoot.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    const mats = Array.isArray(child.material) ? child.material : [child.material];
    const matNames = mats.map((m) => m?.name ?? '');
    const role = classifyWheelPart(child.name, matNames);
    if (role === 'chassis') return;

    // Check mesh bounding box in normalized chassis space to see if it spans multiple wheels
    const posAttr = child.geometry.getAttribute('position');
    if (!posAttr) return;
    const localBox = new THREE.Box3();
    const toCarLocal = new THREE.Matrix4().multiplyMatrices(
      removeRootTranslation,
      child.matrixWorld,
    );
    const v = new THREE.Vector3();
    for (let i = 0; i < posAttr.count; i++) {
      v.fromBufferAttribute(posAttr, i).applyMatrix4(toCarLocal);
      localBox.expandByPoint(v);
    }
    const size = localBox.getSize(new THREE.Vector3());
    const isMerged = size.x > 0.9 || size.z > 1.2;
    candidates.push({ mesh: child, role, isMerged });
  });

  if (candidates.length === 0) {
    return [];
  }

  // Collect per-corner triangle buckets
  const cornerBuckets: Array<BucketData[]> = [[], [], [], []];
  const meshesToRemove: THREE.Mesh[] = [];

  for (const { mesh, role, isMerged } of candidates) {
    if (isMerged) {
      const split = splitMeshIntoFourCorners(mesh, carRoot, role);
      split.forEach((b, idx) => {
        if (b) cornerBuckets[idx].push(b);
      });
      meshesToRemove.push(mesh);
    } else {
      // Single-corner mesh: assign whole mesh into its corner bucket in chassis space
      const box = new THREE.Box3().setFromObject(mesh);
      const centerWorld = box.getCenter(new THREE.Vector3());
      const centerLocal = centerWorld.clone().sub(carRootWorldPos);
      const idx = wheelIndexFromPosition(centerLocal.x, centerLocal.z);
      const split = splitMeshIntoFourCorners(mesh, carRoot, role);
      const chosen = split[idx] ?? split.find((b) => b !== null);
      if (chosen) {
        cornerBuckets[idx].push(chosen);
        meshesToRemove.push(mesh);
      }
    }
  }

  // Remove original merged/unseparated wheel meshes from the chassis hierarchy
  for (const mesh of meshesToRemove) {
    mesh.parent?.remove(mesh);
    mesh.geometry.dispose();
  }

  // Build 4 independent DetachedWheelRig groups centered at each tire's exact hub
  const rigs: DetachedWheelRig[] = [];

  for (let idx = 0; idx < 4; idx++) {
    const buckets = cornerBuckets[idx];
    if (buckets.length === 0) continue;

    // Prefer spinning tire/rim buckets when measuring exact hub center & radius
    const spinBuckets = buckets.filter((b) => b.role === 'spin');
    const measureSource = spinBuckets.length > 0 ? spinBuckets : buckets;
    const wheelBox = new THREE.Box3();
    const tmp = new THREE.Vector3();
    for (const b of measureSource) {
      for (let i = 0; i < b.positions.length; i += 3) {
        tmp.set(b.positions[i], b.positions[i + 1], b.positions[i + 2]);
        wheelBox.expandByPoint(tmp);
      }
    }

    const hubCenter = wheelBox.getCenter(new THREE.Vector3());
    const wheelSize = wheelBox.getSize(new THREE.Vector3());
    const measuredRadius =
      wheelSize.y > 0.2 && wheelSize.z > 0.2
        ? (wheelSize.y + wheelSize.z) / 4
        : fallbackRadius;

    // Guarantee tire outer face sits cleanly inside the car bodywork
    const bodyBox = new THREE.Box3().setFromObject(carRoot);
    const bodyHalfWidth = Math.max(0.85, bodyBox.getSize(new THREE.Vector3()).x * 0.5);
    const wheelHalfWidth = Math.max(0.09, wheelSize.x * 0.5);
    const maxAllowedAbsX = Math.max(0.55, bodyHalfWidth - wheelHalfWidth - 0.03);
    if (Math.abs(hubCenter.x) > maxAllowedAbsX) {
      hubCenter.x = Math.sign(hubCenter.x) * maxAllowedAbsX;
    }

    const root = new THREE.Group();
    root.name = `detached_wheel_${WHEEL_CORNER_IDS[idx]}`;
    const knuckle = new THREE.Group();
    knuckle.name = `wheel_knuckle_${WHEEL_CORNER_IDS[idx]}`;
    const spin = new THREE.Group();
    spin.name = `wheel_spin_${WHEEL_CORNER_IDS[idx]}`;
    root.add(knuckle);
    root.add(spin);

    for (const b of buckets) {
      const partMesh = buildMeshFromBucket(b, hubCenter);
      if (b.role === 'caliper') {
        knuckle.add(partMesh);
      } else {
        // Give tire tread and sidewall realistic dark matte rubber (never metallic plastic)
        const mats = Array.isArray(partMesh.material)
          ? partMesh.material
          : [partMesh.material];
        const clonedMats = mats.map((m) => {
          if (!(m instanceof THREE.MeshStandardMaterial)) return m;
          const mName = m.name ?? '';
          if (/TYRE_TREAD|TIRE_TREAD/i.test(mName)) {
            const rubber = m.clone();
            rubber.color.setHex(0x141619);
            rubber.map = null;
            rubber.metalness = 0.0;
            rubber.roughness = 0.94;
            rubber.envMapIntensity = 0.14;
            rubber.needsUpdate = true;
            return rubber;
          }
          if (/TYRE_WALL|TIRE_WALL|TYRE|TIRE/i.test(mName)) {
            const sidewall = m.clone();
            sidewall.color.setHex(0x20242a);
            sidewall.map = null;
            sidewall.metalness = 0.0;
            sidewall.roughness = 0.78;
            sidewall.envMapIntensity = 0.24;
            sidewall.needsUpdate = true;
            return sidewall;
          }
          return m;
        });
        partMesh.material = Array.isArray(partMesh.material)
          ? clonedMats
          : clonedMats[0];
        spin.add(partMesh);
      }
    }

    rigs.push({
      id: WHEEL_CORNER_IDS[idx],
      index: idx,
      isFront: idx < 2,
      root,
      knuckle,
      spin,
      localHubCenter: hubCenter,
      radius: measuredRadius,
      spinAngle: 0,
    });
  }

  return rigs;
}
