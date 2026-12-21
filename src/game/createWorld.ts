import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import RAPIER from '@dimforge/rapier3d-compat';
import {
  WORLD_CONFIG,
  CAMERA_PRESETS,
  type CameraPresetId,
  getGroundBodyCenterY,
  syncObjectTransform,
  advanceFixedStepAccumulator,
  computeSafeAspect,
  computeCarNormalization,
} from './worldConfig';
import {
  deriveChassisGeometry,
  computeDriveCommands,
  computeDownforceMagnitude,
  formatSpeedKmh,
  stepAnalogSteering,
  clampCameraPitch,
  computeSpringArmTarget,
  computeCarCameraDistance,
  stepSpringDamper,
  computeVelocityAlignedYaw,
  computeDynamicChaseParams,
  computeBodyTiltTargets,
  computeAntiRollTorque,
  type SpringDamperState,
  type CarTuningConfig,
  type DrivingInputState,
} from './vehicleHelpers';
import {
  separateCarWheels,
  stepWheelSpinAngle,
  computeWheelForwardSpeed,
  type DetachedWheelRig,
} from './wheelSeparation';
import {
  createTireSmokeSystem,
  computeDriftSlipIntensity,
} from './tireSmoke';
import { createGroundTextures, createOriginRingTexture } from './textures';
import {
  createEngineAudioController,
  type EngineSoundSlot,
} from './engineAudio';

/**
 * Tweak this single value (radians) if the loaded GLB nose doesn't match -Z.
 * Note: The Mercedes C63 AMG GLB is exported facing +X, so Math.PI / 2 rotates
 * its nose directly onto -Z. If a future car drives backwards, adjust by Math.PI.
 */
export const carRotationY = Math.PI / 2;

/**
 * Single centralized vehicle tuning object.
 * Edit numbers here to adjust handling, suspension, grip, and camera feel — no logic edits needed.
 */
export const CAR_CONFIG: CarTuningConfig = {
  name: 'C63 AMG · Balanced',
  mass: 1200, // kg (proven sports-car mass)
  wheelRadius: 0.34, // m
  suspensionRestLength: 0.42, // m (reduced so car rests cleanly on tires, never sunk or floating)
  maxSuspensionTravel: 0.24, // m (tight sports-car stroke)
  suspensionStiffness: 52, // firmer sports-car spring rate to kill boat lean
  suspensionCompression: 11.5, // firm compression damping
  suspensionRelaxation: 12.5, // firm rebound damping
  maxSuspensionForce: 22000, // N
  frontTireFriction: 2.8, // high grip by default
  rearTireFriction: 2.7, // high grip by default (never spins out on light taps)
  driftRearTireFriction: 0.95, // rear longitudinal slip while DRIFT toggle is ON
  frontSideFrictionStiffness: 3.1, // front lateral grip multiplier
  rearSideFrictionStiffness: 2.9, // high rear lateral grip by default
  driftRearSideFrictionStiffness: 0.6, // rear sideways friction while DRIFT toggle is ON
  engineForce: 3800, // N per rear wheel (scaled cleanly for 1200 kg)
  reverseForce: 2400, // N per rear wheel
  brakeForce: 185, // braking impulse per wheel
  handbrakeForce: 260, // rear handbrake locking impulse
  maxSteeringAngle: 0.37, // radians (~21 deg)
  steeringResponse: 15.0, // legacy fallback
  steeringRampSeconds: 0.2, // legacy fallback
  steeringLerpFactor: 0.1, // analog steering drag per 60 Hz step (current += (target - current) * 0.1)
  downforce: 2.6, // aerodynamic downforce coeff (N / (m/s)^2)
  linearDamping: 0.14, // subtle linear damping to calm idle micro-jitter
  angularDamping: 1.25, // stronger angular damping to prevent bounce/spinout
  centerOfMassOffset: { x: 0, y: -0.1, z: 0.05 }, // m relative to collider center
  physicsCenterOfMassOffset: { x: 0, y: -0.5, z: 0.05 }, // low planted sports-car COM in body local space
  wheelPositions: [
    // Front wheels = steering (toward -Z)
    { id: 'fl', isFront: true, isSteer: true, isDrive: false, xFactor: -0.82, yOffset: 0.0, zFactor: -0.6 },
    { id: 'fr', isFront: true, isSteer: true, isDrive: false, xFactor: 0.82, yOffset: 0.0, zFactor: -0.6 },
    // Rear wheels = drive (toward +Z)
    { id: 'rl', isFront: false, isSteer: false, isDrive: true, xFactor: -0.82, yOffset: 0.0, zFactor: 0.6 },
    { id: 'rr', isFront: false, isSteer: false, isDrive: true, xFactor: 0.82, yOffset: 0.0, zFactor: 0.6 },
  ],
  chaseCameraOffset: { x: 0, y: 1.5, z: 5.3 }, // computed from car height at 60 deg FOV (~40% height)
  chaseLookOffset: { x: 0, y: 0.72, z: -2.5 }, // look ~2.5m ahead and slightly above ground
  chaseFollowSpeed: 6.0,
  chaseLookFollowSpeed: 9.0,
  springArmDistance: 5.3, // refined dynamically from loaded carHeight / (0.40 * 2 * tan(30))
  springArmHeight: 1.5, // ~1.5m above ground
  chaseDragFactor: 0.09, // moderate smooth follow drag (never swings beside car)
  baseFov: 60, // fixed vertical FOV 60 deg
  maxSpeedFovBoost: 0, // no FOV zoom-out (keep apparent size constant)
  fovKickPerKmh: 0,
  maxFov: 60,
};

export type CarLoadState = 'idle' | 'loading' | 'slow' | 'loaded' | 'error';

export interface CarLoadStatus {
  state: CarLoadState;
  message?: string;
  size?: { x: number; y: number; z: number };
}

export interface WorldTelemetry {
  physicsSteps: number;
  groundY: number;
  ready: boolean;
  rendererLabel: string;
  speedKmh: number;
  directionLabel: 'N' | 'D' | 'R';
  configName: string;
  carReady: boolean;
  cameraFov: number;
  cameraYawOffset: number;
  driftMode: boolean;
}

export interface WorldController {
  setGridVisible(visible: boolean): void;
  setAxesVisible(visible: boolean): void;
  setCameraPreset(presetId: CameraPresetId): void;
  resetView(): void;
  resetCar(): void;
  setTouchInput(partial: Partial<DrivingInputState>): void;
  setDriftMode(enabled: boolean): void;
  unlockAudio(): void;
  getStateSnapshot(): {
    gridVisible: boolean;
    axesVisible: boolean;
    physicsSteps: number;
    cameraPreset: CameraPresetId;
    speedKmh: number;
    carReady: boolean;
    cameraFov: number;
    cameraYawOffset: number;
    driftMode: boolean;
  };
  dispose(): void;
}

export interface CreateWorldOptions {
  container: HTMLElement;
  onTelemetry?: (data: WorldTelemetry) => void;
  onCarStatus?: (status: CarLoadStatus) => void;
  onError?: (message: string) => void;
}

const sharedGltfLoader = new GLTFLoader();

/**
 * Loads a GLB/GLTF car model, normalizes scale to ~4.6 m length, recenters its
 * pivot so the wheel-contact line sits at local y = 0, enables shadow casting,
 * and orients it using `carRotationY` so the front faces -Z.
 */
export async function loadCarModel(url: string): Promise<THREE.Group> {
  const gltf = await sharedGltfLoader.loadAsync(url);
  const rawModel = gltf.scene;

  // Enable shadow casting & receiving and enhance metallic/clearcoat reflection richness
  rawModel.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      child.castShadow = true;
      child.receiveShadow = true;
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (const mat of mats) {
        if (mat instanceof THREE.MeshStandardMaterial) {
          mat.envMapIntensity = mat.roughness < 0.55 ? 1.45 : 1.1;
          mat.needsUpdate = true;
        }
      }
    }
  });

  // Compute raw bounding box and normalize scale + bottom-center pivot
  rawModel.updateMatrixWorld(true);
  const rawBox = new THREE.Box3().setFromObject(rawModel);
  const { scale, offset } = computeCarNormalization(
    rawBox.min,
    rawBox.max,
    WORLD_CONFIG.carTargetLength,
  );

  // Offset the inner model inside the pivot wrapper (no hardcoded numbers)
  rawModel.scale.setScalar(scale);
  rawModel.position.set(offset.x, offset.y, offset.z);

  const carGroup = new THREE.Group();
  carGroup.name = 'car_model_root';
  carGroup.add(rawModel);
  carGroup.rotation.y = carRotationY;

  // Recompute final normalized dimensions for chassis collider derivation & logging
  carGroup.updateMatrixWorld(true);
  const finalBox = new THREE.Box3().setFromObject(carGroup);
  const finalSize = finalBox.getSize(new THREE.Vector3());
  carGroup.userData.size = finalSize;

  // Separate all 4 wheel meshes (tire, rim, brake disc + non-spinning caliper) from chassis
  const detachedWheels = separateCarWheels(carGroup, CAR_CONFIG.wheelRadius);
  carGroup.userData.detachedWheels = detachedWheels;

  return carGroup;
}

function disposeObjectTree(root: THREE.Object3D): void {
  root.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      child.geometry?.dispose();
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      for (const material of materials) {
        if (!material) continue;
        for (const value of Object.values(material)) {
          if (value instanceof THREE.Texture) {
            value.dispose();
          }
        }
        material.dispose();
      }
    }
  });
}

function detectSoftwareWebGL(): boolean {
  try {
    const probeCanvas = document.createElement('canvas');
    const gl = probeCanvas.getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export async function createRacingBaseWorld({
  container,
  onTelemetry,
  onCarStatus,
  onError,
}: CreateWorldOptions): Promise<WorldController> {
  const isSoftwareGl = detectSoftwareWebGL();
  let disposed = false;
  let frameId = 0;
  let contextLost = false;

  // 1. Initialize Three.js Scene, PerspectiveCamera, and WebGLRenderer
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(WORLD_CONFIG.skyColor);
  scene.fog = new THREE.Fog(WORLD_CONFIG.skyColor, 78, 220);

  const initialWidth = Math.max(1, container.clientWidth || window.innerWidth);
  const initialHeight = Math.max(1, container.clientHeight || window.innerHeight);

  const camera = new THREE.PerspectiveCamera(
    CAR_CONFIG.baseFov,
    computeSafeAspect(initialWidth, initialHeight),
    0.5,
    1000,
  );
  const defaultPreset = CAMERA_PRESETS.chase;
  camera.position.set(defaultPreset.position.x, defaultPreset.position.y, defaultPreset.position.z);

  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'WebGL initialization failed.';
    onError?.(msg);
    throw err;
  }

  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.2;
  renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
  renderer.setSize(initialWidth, initialHeight);
  renderer.shadowMap.enabled = !isSoftwareGl;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.domElement.style.display = 'block';
  renderer.domElement.style.width = '100%';
  renderer.domElement.style.height = '100%';
  renderer.domElement.style.touchAction = 'none';
  renderer.domElement.style.cursor = 'grab';
  renderer.domElement.setAttribute('data-testid', 'racing-canvas');
  renderer.domElement.setAttribute('aria-label', '3D racing ground and Rapier physics viewport');

  container.innerHTML = '';
  container.appendChild(renderer.domElement);

  const handleContextLost = (event: Event) => {
    event.preventDefault();
    contextLost = true;
    onError?.('WebGL rendering context was lost.');
  };
  const handleContextRestored = () => {
    contextLost = false;
  };
  renderer.domElement.addEventListener('webglcontextlost', handleContextLost);
  renderer.domElement.addEventListener('webglcontextrestored', handleContextRestored);

  // Studio environment reflection for crisp white paint, glass, and metallic trim
  const pmremGenerator = new THREE.PMREMGenerator(renderer);
  const envTarget = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
  scene.environment = envTarget.texture;
  scene.environmentIntensity = 1.25;
  pmremGenerator.dispose();

  // SpringArm free-look offsets (updated by pointer drag, relative to car yaw)
  let cameraYawOffset = 0;
  let cameraPitchOffset = 0;
  let activeLookPointerId: number | null = null;
  let lastPointerX = 0;
  let lastPointerY = 0;
  let lastLookInteractionMs = 0;

  const onCanvasPointerDown = (event: PointerEvent) => {
    engineAudio.unlock();
    if (activeLookPointerId !== null) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    activeLookPointerId = event.pointerId;
    lastPointerX = event.clientX;
    lastPointerY = event.clientY;
    lastLookInteractionMs = performance.now();
    renderer.domElement.setPointerCapture?.(event.pointerId);
    renderer.domElement.style.cursor = 'grabbing';
  };

  const onCanvasPointerMove = (event: PointerEvent) => {
    if (activeLookPointerId !== event.pointerId) return;
    const dx = event.clientX - lastPointerX;
    const dy = event.clientY - lastPointerY;
    lastPointerX = event.clientX;
    lastPointerY = event.clientY;
    lastLookInteractionMs = performance.now();

    const sensitivity = event.pointerType === 'touch' ? 0.0065 : 0.005;
    cameraYawOffset -= dx * sensitivity;
    cameraPitchOffset = clampCameraPitch(cameraPitchOffset + dy * sensitivity, -0.18, 0.85);
  };

  const onCanvasPointerUp = (event: PointerEvent) => {
    if (activeLookPointerId !== event.pointerId) return;
    if (renderer.domElement.hasPointerCapture?.(event.pointerId)) {
      renderer.domElement.releasePointerCapture(event.pointerId);
    }
    activeLookPointerId = null;
    renderer.domElement.style.cursor = 'grab';
    lastLookInteractionMs = performance.now();
  };

  renderer.domElement.addEventListener('pointerdown', onCanvasPointerDown);
  renderer.domElement.addEventListener('pointermove', onCanvasPointerMove);
  renderer.domElement.addEventListener('pointerup', onCanvasPointerUp);
  renderer.domElement.addEventListener('pointercancel', onCanvasPointerUp);

  // Pre-allocated camera & math helpers (zero allocations inside render loop)
  const activePresetId: CameraPresetId = 'chase';
  const _carPos = new THREE.Vector3(
    WORLD_CONFIG.carPosition.x,
    0.7,
    WORLD_CONFIG.carPosition.z,
  );
  const _carQuat = new THREE.Quaternion();
  const _carEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  const _targetCameraPos = new THREE.Vector3(
    defaultPreset.position.x,
    defaultPreset.position.y,
    defaultPreset.position.z,
  );
  const _targetLookAt = new THREE.Vector3(
    defaultPreset.target.x,
    defaultPreset.target.y,
    defaultPreset.target.z,
  );
  const _currentLookAt = new THREE.Vector3(
    defaultPreset.target.x,
    defaultPreset.target.y,
    defaultPreset.target.z,
  );
  camera.up.set(0, 1, 0);
  camera.lookAt(_currentLookAt);
  const _shadowOffset = new THREE.Vector3(26, 26, 20);
  const _axisY = new THREE.Vector3(0, 1, 0);
  const _carForwardWorld = new THREE.Vector3(0, 0, -1);
  const _carRightWorld = new THREE.Vector3(1, 0, 0);
  const _smoothedFollowQuat = new THREE.Quaternion();
  const _targetFollowQuat = new THREE.Quaternion();
  const _followYawEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  const _antiRollEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  const _antiRollQuat = new THREE.Quaternion();
  const _antiRollTorqueWorld = new THREE.Vector3();
  const _steerQuat = new THREE.Quaternion();
  const _wheelLocalFallback = new THREE.Vector3();
  const _wheelHardPointTmp = { x: 0, y: 0, z: 0 };
  const _wheelContactTmp = { x: 0, y: 0, z: 0 };
  const _smokeEmitPoints: Array<{ x: number; y: number; z: number }> = [
    { x: 0, y: 0.08, z: 0 },
    { x: 0, y: 0.08, z: 0 },
  ];

  // 2. Lighting: AmbientLight + cool HemisphereLight + warm raking DirectionalLight
  const ambientLight = new THREE.AmbientLight(0xdbe6f2, 0.24);
  scene.add(ambientLight);

  const hemiLight = new THREE.HemisphereLight(0xcce2ff, 0x46505c, 0.42);
  hemiLight.position.set(0, 60, 0);
  scene.add(hemiLight);

  const directionalLight = new THREE.DirectionalLight(0xfff1d6, 1.55);
  directionalLight.position.copy(_shadowOffset);
  directionalLight.castShadow = !isSoftwareGl;
  directionalLight.shadow.mapSize.set(1024, 1024);
  directionalLight.shadow.camera.near = 1;
  directionalLight.shadow.camera.far = 140;
  const shadowBounds = 32;
  directionalLight.shadow.camera.left = -shadowBounds;
  directionalLight.shadow.camera.right = shadowBounds;
  directionalLight.shadow.camera.top = shadowBounds;
  directionalLight.shadow.camera.bottom = -shadowBounds;
  directionalLight.shadow.bias = -0.0005;
  directionalLight.shadow.normalBias = 0.02;
  scene.add(directionalLight);
  scene.add(directionalLight.target);

  // 3. Initialize Rapier physics world
  await RAPIER.init();
  if (disposed) {
    envTarget.dispose();
    renderer.dispose();
    return {
      setGridVisible: () => undefined,
      setAxesVisible: () => undefined,
      setCameraPreset: () => undefined,
      resetView: () => undefined,
      resetCar: () => undefined,
      setTouchInput: () => undefined,
      setDriftMode: () => undefined,
      unlockAudio: () => undefined,
      getStateSnapshot: () => ({
        gridVisible: true,
        axesVisible: true,
        physicsSteps: 0,
        cameraPreset: 'chase',
        speedKmh: 0,
        carReady: false,
        cameraFov: CAR_CONFIG.baseFov,
        cameraYawOffset: 0,
        driftMode: false,
      }),
      dispose: () => undefined,
    };
  }

  const world = new RAPIER.World(WORLD_CONFIG.gravity);
  world.timestep = WORLD_CONFIG.fixedTimestep;

  // 4. Static rigid body and collider for the flat ground (top surface exactly at y = 0)
  const bodyCenterY = getGroundBodyCenterY(WORLD_CONFIG.groundHalfThickness);
  const groundBodyDesc = RAPIER.RigidBodyDesc.fixed().setTranslation(0, bodyCenterY, 0);
  const groundBody = world.createRigidBody(groundBodyDesc);

  const groundColliderDesc = RAPIER.ColliderDesc.cuboid(
    WORLD_CONFIG.groundSize / 2,
    WORLD_CONFIG.groundHalfThickness,
    WORLD_CONFIG.groundSize / 2,
  )
    .setFriction(0.95)
    .setRestitution(0.0);
  world.createCollider(groundColliderDesc, groundBody);

  // 5. Visual ground mesh (gray plane + procedural tarmac texture + grid helper) synced to Rapier
  const groundGroup = new THREE.Group();
  groundGroup.name = 'ground_physics_synced_group';

  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  const groundTextures = createGroundTextures(WORLD_CONFIG.gridDivisions, maxAniso);

  const groundGeometry = new THREE.PlaneGeometry(
    WORLD_CONFIG.groundSize,
    WORLD_CONFIG.groundSize,
    1,
    1,
  );
  groundGeometry.rotateX(-Math.PI / 2);

  const groundMaterial = new THREE.MeshStandardMaterial({
    color: 0xe6ebf2,
    map: groundTextures.colorMap,
    roughnessMap: groundTextures.roughnessMap,
    bumpMap: groundTextures.bumpMap,
    bumpScale: 0.015,
    roughness: 1.0,
    metalness: 0.04,
    envMapIntensity: 0.35,
  });

  const groundMesh = new THREE.Mesh(groundGeometry, groundMaterial);
  groundMesh.position.y = WORLD_CONFIG.groundHalfThickness;
  groundMesh.receiveShadow = true;
  groundMesh.name = 'ground_visual_plane';
  groundGroup.add(groundMesh);

  // Outer horizon apron so the gray pad fades naturally into horizon fog
  const apronGeometry = new THREE.PlaneGeometry(900, 900, 1, 1);
  apronGeometry.rotateX(-Math.PI / 2);
  const apronMaterial = new THREE.MeshStandardMaterial({
    color: 0xb0bcc9,
    roughness: 0.96,
    metalness: 0.0,
    envMapIntensity: 0.2,
  });
  const apronMesh = new THREE.Mesh(apronGeometry, apronMaterial);
  apronMesh.position.y = WORLD_CONFIG.groundHalfThickness - 0.12;
  apronMesh.receiveShadow = false;
  groundGroup.add(apronMesh);

  // Primary GridHelper (5 m cells across 200 m)
  const gridHelper = new THREE.GridHelper(
    WORLD_CONFIG.groundSize,
    WORLD_CONFIG.gridDivisions,
    0xe2e8f0,
    0x8893a1,
  );
  gridHelper.name = 'ground_grid_helper';
  gridHelper.position.y = WORLD_CONFIG.groundHalfThickness + WORLD_CONFIG.gridYOffset;
  gridHelper.renderOrder = 2;
  const gridMats = Array.isArray(gridHelper.material)
    ? gridHelper.material
    : [gridHelper.material];
  for (const mat of gridMats) {
    mat.transparent = false;
    mat.depthWrite = false;
  }
  groundGroup.add(gridHelper);

  // Origin calibration ring marker at world (0, 0, 0)
  const originRingTex = createOriginRingTexture();
  const originRingGeo = new THREE.PlaneGeometry(10, 10);
  originRingGeo.rotateX(-Math.PI / 2);
  const originRingMat = new THREE.MeshBasicMaterial({
    map: originRingTex,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const originRing = new THREE.Mesh(originRingGeo, originRingMat);
  originRing.position.y = WORLD_CONFIG.groundHalfThickness + 0.06;
  originRing.renderOrder = 3;
  groundGroup.add(originRing);

  // Minimal 3D axis indicator at world origin (toggleable)
  const axesHelper = new THREE.AxesHelper(6);
  axesHelper.name = 'origin_axes_helper';
  axesHelper.position.y = WORLD_CONFIG.groundHalfThickness + 0.08;
  axesHelper.renderOrder = 4;
  groundGroup.add(axesHelper);

  // Perimeter border line marking the 200 m physics slab
  const borderGeo = new THREE.EdgesGeometry(
    new THREE.BoxGeometry(WORLD_CONFIG.groundSize, 0.04, WORLD_CONFIG.groundSize),
  );
  const borderMat = new THREE.LineBasicMaterial({ color: 0xd97706 });
  const borderLines = new THREE.LineSegments(borderGeo, borderMat);
  borderLines.position.y = WORLD_CONFIG.groundHalfThickness + 0.06;
  borderLines.renderOrder = 3;
  groundGroup.add(borderLines);

  // Slim reference pylons for crisp spatial speed perception while driving
  const pylonGeo = new THREE.CylinderGeometry(0.11, 0.14, 1.4, 8);
  const pylonMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    roughness: 0.55,
    metalness: 0.35,
  });
  const capGeo = new THREE.CylinderGeometry(0.125, 0.125, 0.22, 8);
  const capMat = new THREE.MeshStandardMaterial({
    color: 0xd97706,
    roughness: 0.38,
    metalness: 0.1,
  });

  const markerPositions: Array<[number, number]> = [
    [-25, -25],
    [25, -25],
    [-25, 25],
    [25, 25],
    [0, -45],
    [-45, 0],
    [45, 0],
    [0, 45],
    [-12, -35],
    [12, -35],
    [-12, -60],
    [12, -60],
  ];
  const pylonsInst = new THREE.InstancedMesh(pylonGeo, pylonMat, markerPositions.length);
  const capsInst = new THREE.InstancedMesh(capGeo, capMat, markerPositions.length);
  const _dummyMat = new THREE.Matrix4();
  markerPositions.forEach(([x, z], idx) => {
    _dummyMat.makeTranslation(x, WORLD_CONFIG.groundHalfThickness + 0.7, z);
    pylonsInst.setMatrixAt(idx, _dummyMat);
    _dummyMat.makeTranslation(x, WORLD_CONFIG.groundHalfThickness + 1.32, z);
    capsInst.setMatrixAt(idx, _dummyMat);
  });
  pylonsInst.instanceMatrix.needsUpdate = true;
  capsInst.instanceMatrix.needsUpdate = true;
  pylonsInst.computeBoundingSphere();
  capsInst.computeBoundingSphere();
  pylonsInst.castShadow = !isSoftwareGl;
  pylonsInst.receiveShadow = true;
  groundGroup.add(pylonsInst, capsInst);

  scene.add(groundGroup);

  const syncGround = () => {
    const t = groundBody.translation();
    const r = groundBody.rotation();
    syncObjectTransform(groundGroup, t, r, 0);
  };
  syncGround();

  // ---------------------------------------------------------------------------
  // Stronger procedural contact shadow beneath the chassis + 4 darker tire contact pads
  const contactShadowCanvas = document.createElement('canvas');
  contactShadowCanvas.width = 256;
  contactShadowCanvas.height = 512;
  const csCtx = contactShadowCanvas.getContext('2d');
  if (csCtx) {
    csCtx.clearRect(0, 0, 256, 512);
    // Deep ambient occlusion core beneath floor pan and sills
    const grad = csCtx.createRadialGradient(128, 256, 42, 128, 256, 228);
    grad.addColorStop(0, 'rgba(6, 10, 18, 0.84)');
    grad.addColorStop(0.55, 'rgba(10, 16, 28, 0.56)');
    grad.addColorStop(0.84, 'rgba(15, 23, 42, 0.18)');
    grad.addColorStop(1, 'rgba(15, 23, 42, 0.0)');
    csCtx.save();
    csCtx.translate(128, 256);
    csCtx.scale(0.54, 1.0);
    csCtx.translate(-128, -256);
    csCtx.fillStyle = grad;
    csCtx.fillRect(0, 0, 256, 512);
    csCtx.restore();

    // 4 tight tire contact footprints for extra planted weight
    const pads: Array<[number, number]> = [
      [62, 118],
      [194, 118],
      [62, 382],
      [194, 382],
    ];
    for (const [px, py] of pads) {
      const pGrad = csCtx.createRadialGradient(px, py, 8, px, py, 44);
      pGrad.addColorStop(0, 'rgba(2, 6, 14, 0.88)');
      pGrad.addColorStop(0.6, 'rgba(4, 8, 16, 0.45)');
      pGrad.addColorStop(1, 'rgba(4, 8, 16, 0)');
      csCtx.fillStyle = pGrad;
      csCtx.fillRect(px - 44, py - 44, 88, 88);
    }
  }
  const contactShadowTex = new THREE.CanvasTexture(contactShadowCanvas);
  const contactShadowGeo = new THREE.PlaneGeometry(2.55, 5.25);
  contactShadowGeo.rotateX(-Math.PI / 2);
  const contactShadowMat = new THREE.MeshBasicMaterial({
    map: contactShadowTex,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  const contactShadowMesh = new THREE.Mesh(contactShadowGeo, contactShadowMat);
  contactShadowMesh.position.set(WORLD_CONFIG.carPosition.x, 0.04, WORLD_CONFIG.carPosition.z);
  contactShadowMesh.renderOrder = 3;
  contactShadowMesh.visible = false;
  scene.add(contactShadowMesh);
  const _shadowEuler = new THREE.Euler(0, 0, 0, 'YXZ');

  // Pooled drifting tire smoke emitted behind rear wheel contact patches (tamed subtle trail)
  const tireSmoke = createTireSmokeSystem(48);
  scene.add(tireSmoke.group);

  // Set 2 + Set 3: Car GLB loading + DynamicRayCastVehicleController physics
  // ---------------------------------------------------------------------------
  let loadedCarGroup: THREE.Group | null = null;
  let chassisVisualGroup: THREE.Group | null = null;
  let bodyTiltGroup: THREE.Group | null = null;
  let bodyRollSpring: SpringDamperState = { value: 0, velocity: 0 };
  let bodyPitchSpring: SpringDamperState = { value: 0, velocity: 0 };
  let prevForwardSpeedMs = 0;
  let computedBaseCamDistance = CAR_CONFIG.springArmDistance ?? 5.3;
  let detachedWheels: DetachedWheelRig[] = [];
  let chassisVisualOffsetY = -0.7;
  let chassisBody: RAPIER.RigidBody | null = null;
  let vehicleController: RAPIER.DynamicRayCastVehicleController | null = null;
  let spawnCenterY = 0.7;
  let currentSteeringValue = 0; // analog steering normalized [-1, 1]
  let currentSpeedMs = 0;
  let currentDirectionLabel: 'N' | 'D' | 'R' = 'N';
  let driftMode = false;
  let carSlowTimer: number | null = null;

  // Web Audio API engine sound loop (unlocks on first gesture, master gain 0.5)
  const engineAudio = createEngineAudioController(import.meta.env.BASE_URL, 0.5);
  const onFirstGestureUnlock = () => {
    engineAudio.unlock();
  };
  window.addEventListener('pointerdown', onFirstGestureUnlock, { passive: true });

  // Syncs all 4 detached Three.js wheel rigs directly from Rapier DynamicRayCastVehicleController
  const syncDetachedWheels = (dt: number) => {
    if (!vehicleController || !chassisBody || detachedWheels.length === 0) return;

    const bt = chassisBody.translation();
    const br = chassisBody.rotation();
    _carPos.set(bt.x, bt.y, bt.z);
    _carQuat.set(br.x, br.y, br.z, br.w);

    // Derive wheel roll strictly from ACTUAL chassis linear velocity along car forward (-Z),
    // never from throttle input. When parked (or micro-jitter < 0.08 m/s), wheels stay still.
    const linvel = chassisBody.linvel();
    _carForwardWorld.set(0, 0, -1).applyQuaternion(_carQuat);
    const speedAlongNose = computeWheelForwardSpeed(linvel, _carForwardWorld, 0.08);
    const handbrakeLocked = keyboardInput.handbrake || touchInput.handbrake;

    for (const wheel of detachedWheels) {
      const idx = wheel.index;
      const inContact = vehicleController.wheelIsInContact(idx);
      const contactPoint = inContact
        ? vehicleController.wheelContactPoint(idx, _wheelContactTmp)
        : null;
      const hardPoint = vehicleController.wheelHardPoint(idx, _wheelHardPointTmp);
      const suspLen =
        vehicleController.wheelSuspensionLength(idx) ?? CAR_CONFIG.suspensionRestLength;
      const steerAngle = wheel.isFront ? (vehicleController.wheelSteering(idx) ?? 0) : 0;

      // Keep horizontal X/Z flush with the GLB's sculpted fender arches
      _wheelLocalFallback
        .set(wheel.localHubCenter.x, 0, wheel.localHubCenter.z)
        .applyQuaternion(_carQuat)
        .add(_carPos);

      if (contactPoint) {
        // Lock visual wheel Y strictly to Rapier's raycast hit point + wheel radius
        wheel.root.position.set(
          _wheelLocalFallback.x,
          Math.max(wheel.radius, contactPoint.y + wheel.radius),
          _wheelLocalFallback.z,
        );
      } else if (hardPoint) {
        // Airborne fallback: track exact raycast hardpoint minus suspension length
        wheel.root.position.set(
          _wheelLocalFallback.x,
          Math.max(wheel.radius, hardPoint.y - suspLen),
          _wheelLocalFallback.z,
        );
      } else {
        _wheelLocalFallback
          .set(
            wheel.localHubCenter.x,
            wheel.localHubCenter.y + chassisVisualOffsetY,
            wheel.localHubCenter.z,
          )
          .applyQuaternion(_carQuat)
          .add(_carPos);
        _wheelLocalFallback.y = Math.max(wheel.radius, _wheelLocalFallback.y);
        wheel.root.position.copy(_wheelLocalFallback);
      }

      // Steer front wheels around local Y axis relative to chassis orientation
      _steerQuat.setFromAxisAngle(_axisY, steerAngle);
      wheel.root.quaternion.copy(_carQuat).multiply(_steerQuat);

      // Spin tire, rim & brake disc around local X axis based on vehicle speed
      const locked = handbrakeLocked && !wheel.isFront;
      wheel.spinAngle = stepWheelSpinAngle(
        wheel.spinAngle,
        speedAlongNose,
        wheel.radius,
        dt,
        locked,
      );
      wheel.spin.rotation.x = wheel.spinAngle;
    }
  };

  // Combined keyboard + mobile touch input state
  const keyboardInput: DrivingInputState = {
    throttle: false,
    brake: false,
    left: false,
    right: false,
    handbrake: false,
  };
  const touchInput: DrivingInputState = {
    throttle: false,
    brake: false,
    left: false,
    right: false,
    handbrake: false,
  };

  const getCombinedInput = (): DrivingInputState => ({
    throttle: keyboardInput.throttle || touchInput.throttle,
    brake: keyboardInput.brake || touchInput.brake,
    left: keyboardInput.left || touchInput.left,
    right: keyboardInput.right || touchInput.right,
    handbrake: keyboardInput.handbrake || touchInput.handbrake,
  });

  const resetCarToOrigin = () => {
    if (!chassisBody || !vehicleController) return;
    chassisBody.setTranslation({ x: 0, y: spawnCenterY, z: 0 }, true);
    chassisBody.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
    chassisBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
    chassisBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
    chassisBody.resetForces(true);
    chassisBody.resetTorques(true);
    currentSteeringValue = 0;
    currentSpeedMs = 0;
    prevForwardSpeedMs = 0;
    bodyRollSpring = { value: 0, velocity: 0 };
    bodyPitchSpring = { value: 0, velocity: 0 };
    currentDirectionLabel = 'N';
    cameraYawOffset = 0;
    cameraPitchOffset = 0;
    _smoothedFollowQuat.identity();
    tireSmoke.reset();

    if (bodyTiltGroup) {
      bodyTiltGroup.rotation.set(0, 0, 0);
    }

    for (let i = 0; i < vehicleController.numWheels(); i++) {
      vehicleController.setWheelEngineForce(i, 0);
      vehicleController.setWheelSteering(i, 0);
      vehicleController.setWheelBrake(i, 0);
    }

    if (chassisVisualGroup) {
      syncObjectTransform(
        chassisVisualGroup,
        chassisBody.translation(),
        chassisBody.rotation(),
        0,
      );
    }

    for (const wheel of detachedWheels) {
      wheel.spinAngle = 0;
      wheel.spin.rotation.x = 0;
    }
    syncDetachedWheels(0);

    const armDist =
      computedBaseCamDistance + (camera.aspect < 0.85 ? 2.6 : 0);
    const armHeight =
      (CAR_CONFIG.springArmHeight ?? 1.5) + (camera.aspect < 0.85 ? 0.45 : 0);
    const snapArm = computeSpringArmTarget({
      carPos: { x: 0, y: 0, z: 0 },
      carYaw: 0,
      yawOffset: 0,
      pitchOffset: 0,
      distance: armDist,
      height: armHeight,
      pivotYOffset: 0,
      lookAhead: 2.5,
      lookAtYOffset: 0.72,
    });
    camera.position.set(snapArm.cameraPos.x, snapArm.cameraPos.y, snapArm.cameraPos.z);
    _currentLookAt.set(snapArm.lookAtPos.x, snapArm.lookAtPos.y, snapArm.lookAtPos.z);
    camera.fov = CAR_CONFIG.baseFov;
    camera.updateProjectionMatrix();
    camera.up.set(0, 1, 0);
    camera.lookAt(_currentLookAt);
  };

  const handleKeyChange = (event: KeyboardEvent, pressed: boolean) => {
    if (
      event.target instanceof HTMLInputElement ||
      event.target instanceof HTMLTextAreaElement
    ) {
      return;
    }

    if (pressed) {
      engineAudio.unlock();
    }

    switch (event.code) {
      case 'KeyW':
      case 'ArrowUp':
        keyboardInput.throttle = pressed;
        break;
      case 'KeyS':
      case 'ArrowDown':
        keyboardInput.brake = pressed;
        break;
      case 'KeyA':
      case 'ArrowLeft':
        keyboardInput.left = pressed;
        break;
      case 'KeyD':
      case 'ArrowRight':
        keyboardInput.right = pressed;
        break;
      case 'Space':
        keyboardInput.handbrake = pressed;
        if (pressed) event.preventDefault();
        break;
      case 'KeyR':
        if (pressed && !event.repeat) {
          resetCarToOrigin();
        }
        break;
      case 'Digit1':
      case 'Digit2':
      case 'Digit3':
        if (pressed && !event.repeat) {
          const slot = Number(event.code.replace('Digit', '')) as EngineSoundSlot;
          engineAudio.setSlot(slot);
        }
        break;
      default:
        break;
    }
  };

  const onKeyDown = (e: KeyboardEvent) => handleKeyChange(e, true);
  const onKeyUp = (e: KeyboardEvent) => handleKeyChange(e, false);
  const onWindowBlur = () => {
    keyboardInput.throttle = false;
    keyboardInput.brake = false;
    keyboardInput.left = false;
    keyboardInput.right = false;
    keyboardInput.handbrake = false;
  };
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onWindowBlur);

  const resolvedCarUrl = `${import.meta.env.BASE_URL}${WORLD_CONFIG.carModelUrl}`;

  onCarStatus?.({
    state: 'loading',
    message: 'Loading Mercedes C63 AMG model…',
  });

  carSlowTimer = window.setTimeout(() => {
    if (!disposed && !loadedCarGroup) {
      onCarStatus?.({
        state: 'slow',
        message: `Car model is taking longer than 5s to load (${WORLD_CONFIG.carModelUrl}). Check that the file exists under public/${WORLD_CONFIG.carModelUrl}.`,
      });
    }
  }, WORLD_CONFIG.carLoadWarningMs);

  loadCarModel(resolvedCarUrl)
    .then((carGroup) => {
      if (carSlowTimer !== null) {
        window.clearTimeout(carSlowTimer);
        carSlowTimer = null;
      }
      if (disposed) {
        disposeObjectTree(carGroup);
        return;
      }

      const size = (carGroup.userData.size as THREE.Vector3) ?? new THREE.Vector3(2, 1.4, 4.6);
      const geom = deriveChassisGeometry(size, CAR_CONFIG);
      // Slight spawn lift so the car settles cleanly onto its tires instead of starting buried
      spawnCenterY = geom.spawnCenterY + 0.025;

      // 1. Dynamic rigid body + cuboid collider sized from the car's Box3
      const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(
          WORLD_CONFIG.carPosition.x,
          spawnCenterY,
          WORLD_CONFIG.carPosition.z,
        )
        .setLinearDamping(CAR_CONFIG.linearDamping)
        .setAngularDamping(CAR_CONFIG.angularDamping)
        .setCanSleep(false);

      const body = world.createRigidBody(bodyDesc);
      const hx = geom.colliderHalfExtents.x;
      const hy = geom.colliderHalfExtents.y;
      const hz = geom.colliderHalfExtents.z;
      const w = hx * 2;
      const h = hy * 2;
      const l = hz * 2;
      const m = CAR_CONFIG.mass;
      // Cuboid principal inertia tensor; slightly stiffened Z roll inertia fights boat lean
      const principalInertia = {
        x: (m / 12) * (h * h + l * l),
        y: (m / 12) * (w * w + l * l),
        z: (m / 12) * (w * w + h * h) * 1.45,
      };
      // Keep collision box safely lifted off the tarmac while planting physics COM at y = -0.5
      const targetLocalCom = CAR_CONFIG.physicsCenterOfMassOffset ?? { x: 0, y: -0.5, z: 0.05 };
      const comInColliderSpace = {
        x: targetLocalCom.x - geom.colliderLocalOffset.x,
        y: targetLocalCom.y - geom.colliderLocalOffset.y,
        z: targetLocalCom.z - geom.colliderLocalOffset.z,
      };
      const colliderDesc = RAPIER.ColliderDesc.cuboid(hx, hy, hz)
        .setTranslation(
          geom.colliderLocalOffset.x,
          geom.colliderLocalOffset.y,
          geom.colliderLocalOffset.z,
        )
        .setMassProperties(m, comInColliderSpace, principalInertia, { x: 0, y: 0, z: 0, w: 1 })
        .setFriction(0.6)
        .setRestitution(0.0);
      world.createCollider(colliderDesc, body);

      // 2. Built-in Rapier DynamicRayCastVehicleController (4 wheels)
      const controller = world.createVehicleController(body);
      controller.indexUpAxis = 1; // Y up
      controller.setIndexForwardAxis = 2; // Z axis

      const wheelDirection = { x: 0.0, y: -1.0, z: 0.0 };
      const wheelAxle = { x: -1.0, y: 0.0, z: 0.0 };

      geom.wheelConnections.forEach(({ spec, connectionCs }, index) => {
        controller.addWheel(
          connectionCs,
          wheelDirection,
          wheelAxle,
          CAR_CONFIG.suspensionRestLength,
          CAR_CONFIG.wheelRadius,
        );
        controller.setWheelMaxSuspensionTravel(index, CAR_CONFIG.maxSuspensionTravel);
        controller.setWheelSuspensionStiffness(index, CAR_CONFIG.suspensionStiffness);
        controller.setWheelSuspensionCompression(index, CAR_CONFIG.suspensionCompression);
        controller.setWheelSuspensionRelaxation(index, CAR_CONFIG.suspensionRelaxation);
        controller.setWheelMaxSuspensionForce(index, CAR_CONFIG.maxSuspensionForce);
        controller.setWheelFrictionSlip(
          index,
          spec.isFront ? CAR_CONFIG.frontTireFriction : CAR_CONFIG.rearTireFriction,
        );
        controller.setWheelSideFrictionStiffness(
          index,
          spec.isFront
            ? CAR_CONFIG.frontSideFrictionStiffness
            : CAR_CONFIG.rearSideFrictionStiffness,
        );
      });

      // Wrap the BODY mesh only (excluding detached wheels) inside a tilt pivot
      // placed exactly at the car's center of mass (colliderLocalOffset)
      const visualWrapper = new THREE.Group();
      visualWrapper.name = 'car_chassis_synced_group';
      const tiltPivot = new THREE.Group();
      tiltPivot.name = 'car_body_tilt_com_pivot';
      const comLocal = geom.colliderLocalOffset;
      tiltPivot.position.set(comLocal.x, comLocal.y, comLocal.z);
      carGroup.position.set(
        -comLocal.x,
        geom.visualOffsetY - comLocal.y,
        -comLocal.z,
      );
      tiltPivot.add(carGroup);
      visualWrapper.add(tiltPivot);
      syncObjectTransform(visualWrapper, body.translation(), body.rotation(), 0);
      scene.add(visualWrapper);

      // Attach all 4 detached wheel rigs directly to the main scene
      const wheels = (carGroup.userData.detachedWheels as DetachedWheelRig[] | undefined) ?? [];
      for (const wheel of wheels) {
        scene.add(wheel.root);
      }

      // Compute exact chase distance from carHeight / (0.40 * 2 * tan(FOV/2))
      // measured from the rear bumper face (half car length behind center)
      computedBaseCamDistance =
        computeCarCameraDistance(size.y, CAR_CONFIG.baseFov, 0.4) + size.z * 0.5;

      loadedCarGroup = carGroup;
      chassisVisualGroup = visualWrapper;
      bodyTiltGroup = tiltPivot;
      detachedWheels = wheels;
      chassisVisualOffsetY = geom.visualOffsetY;
      chassisBody = body;
      vehicleController = controller;
      contactShadowMesh.visible = true;
      _smoothedFollowQuat.identity();

      syncDetachedWheels(0);

      // Snap chase camera (~40% car height at 60 deg FOV, ~1.5m above ground, looking 2.5m ahead)
      const armDist =
        computedBaseCamDistance + (camera.aspect < 0.85 ? 2.6 : 0);
      const armHeight =
        (CAR_CONFIG.springArmHeight ?? 1.5) + (camera.aspect < 0.85 ? 0.45 : 0);
      const snapArm = computeSpringArmTarget({
        carPos: {
          x: WORLD_CONFIG.carPosition.x,
          y: 0,
          z: WORLD_CONFIG.carPosition.z,
        },
        carYaw: 0,
        yawOffset: 0,
        pitchOffset: 0,
        distance: armDist,
        height: armHeight,
        pivotYOffset: 0,
        lookAhead: 2.5,
        lookAtYOffset: 0.72,
      });
      camera.position.set(snapArm.cameraPos.x, snapArm.cameraPos.y, snapArm.cameraPos.z);
      _currentLookAt.set(snapArm.lookAtPos.x, snapArm.lookAtPos.y, snapArm.lookAtPos.z);
      camera.up.set(0, 1, 0);
      camera.lookAt(_currentLookAt);

      console.log('Car loaded', size, `detached wheels: ${wheels.length}`);
      onCarStatus?.({
        state: 'loaded',
        size: { x: size.x, y: size.y, z: size.z },
      });
    })
    .catch((err) => {
      if (carSlowTimer !== null) {
        window.clearTimeout(carSlowTimer);
        carSlowTimer = null;
      }
      if (disposed) return;

      console.error('Car failed', err);
      onCarStatus?.({
        state: 'error',
        message: `Car failed to load from ${WORLD_CONFIG.carModelUrl}. Verify the file is placed at public/${WORLD_CONFIG.carModelUrl}.`,
      });
    });

  if (!isSoftwareGl) {
    renderer.compile(scene, camera);
  }

  // 7. Window resize listener to update camera aspect ratio and renderer size
  const handleResize = () => {
    if (disposed) return;
    const width = Math.max(1, container.clientWidth || window.innerWidth);
    const height = Math.max(1, container.clientHeight || window.innerHeight);
    camera.aspect = computeSafeAspect(width, height);
    camera.updateProjectionMatrix();
    renderer.setSize(width, height);
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
  };
  window.addEventListener('resize', handleResize);

  // 6. Game loop: step Rapier vehicle controller + world, sync visual car, update chase cam
  let accumulator = 0;
  let totalSteps = 0;
  let lastTimeMs = performance.now();
  let lastTelemetryMs = 0;
  let gridVisible = true;
  let axesVisible = true;
  const rendererLabel = isSoftwareGl ? 'Software WebGL' : 'Hardware WebGL';

  const emitTelemetry = (nowMs: number, force = false) => {
    if (!onTelemetry) return;
    if (!force && nowMs - lastTelemetryMs < 85) return;
    lastTelemetryMs = nowMs;
    const t = groundBody.translation();
    onTelemetry({
      physicsSteps: totalSteps,
      groundY: t.y + WORLD_CONFIG.groundHalfThickness,
      ready: true,
      rendererLabel,
      speedKmh: formatSpeedKmh(currentSpeedMs),
      directionLabel: currentDirectionLabel,
      configName: CAR_CONFIG.name,
      carReady: Boolean(chassisBody && vehicleController),
      cameraFov: Number(camera.fov.toFixed(1)),
      cameraYawOffset: Number(cameraYawOffset.toFixed(3)),
      driftMode,
    });
  };

  function afterDraw(cb: () => void) {
    const gl = renderer.getContext() as WebGL2RenderingContext;
    if (typeof gl.fenceSync !== 'function') {
      frameId = window.setTimeout(cb, 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        frameId = window.setTimeout(cb, 80);
      }
    };
    frameId = window.setTimeout(poll, 5);
  }

  function stepVehiclePhysics(dt: number) {
    if (!vehicleController || !chassisBody) return;

    const input = getCombinedInput();
    const signedSpeed = vehicleController.currentVehicleSpeed();
    currentSpeedMs = signedSpeed;

    // Car nose points toward -Z while Rapier forward axis = 2 (+Z) => forwardSign = -1
    const cmd = computeDriveCommands(input, signedSpeed, CAR_CONFIG, -1);
    currentDirectionLabel = cmd.directionLabel;

    // Analog steering smoothing (fixed 60 Hz step):
    // currentSteeringValue += (targetSteeringValue - currentSteeringValue) * 0.1
    const targetSteeringValue = (input.left ? 1 : 0) - (input.right ? 1 : 0);
    currentSteeringValue = stepAnalogSteering(
      currentSteeringValue,
      targetSteeringValue,
      CAR_CONFIG.steeringLerpFactor ?? 0.1,
    );
    const steeringAngleRad = currentSteeringValue * CAR_CONFIG.maxSteeringAngle;

    const rearDriftActive = driftMode || input.handbrake;
    const rearSideFriction = rearDriftActive
      ? (CAR_CONFIG.driftRearSideFrictionStiffness ?? 0.6)
      : CAR_CONFIG.rearSideFrictionStiffness;
    const rearLongFriction = rearDriftActive
      ? (CAR_CONFIG.driftRearTireFriction ?? 0.95)
      : CAR_CONFIG.rearTireFriction;

    CAR_CONFIG.wheelPositions.forEach((spec, index) => {
      if (spec.isSteer) {
        vehicleController!.setWheelSteering(index, steeringAngleRad);
      }
      if (spec.isDrive) {
        vehicleController!.setWheelEngineForce(index, cmd.engineForce);
      }
      vehicleController!.setWheelBrake(
        index,
        spec.isFront ? cmd.frontBrake : cmd.rearBrake,
      );
      if (!spec.isFront) {
        vehicleController!.setWheelSideFrictionStiffness(index, rearSideFriction);
        vehicleController!.setWheelFrictionSlip(index, rearLongFriction);
      }
    });

    // Apply aerodynamic downforce & anti-roll stabilization so the car never tips onto two wheels
    const downforce = computeDownforceMagnitude(signedSpeed, CAR_CONFIG.downforce);
    chassisBody.resetForces(true);
    chassisBody.resetTorques(true);
    if (downforce > 0) {
      chassisBody.addForce({ x: 0, y: -downforce, z: 0 }, true);
    }

    const br = chassisBody.rotation();
    const av = chassisBody.angvel();
    _antiRollQuat.set(br.x, br.y, br.z, br.w);
    _antiRollEuler.setFromQuaternion(_antiRollQuat, 'YXZ');
    const maxPhysRoll = (3.5 * Math.PI) / 180;
    const maxPhysPitch = (3.0 * Math.PI) / 180;
    if (
      Math.abs(_antiRollEuler.z) > maxPhysRoll ||
      Math.abs(_antiRollEuler.x) > maxPhysPitch
    ) {
      _antiRollEuler.z = Math.max(-maxPhysRoll, Math.min(maxPhysRoll, _antiRollEuler.z));
      _antiRollEuler.x = Math.max(-maxPhysPitch, Math.min(maxPhysPitch, _antiRollEuler.x));
      _antiRollQuat.setFromEuler(_antiRollEuler);
      chassisBody.setRotation(
        {
          x: _antiRollQuat.x,
          y: _antiRollQuat.y,
          z: _antiRollQuat.z,
          w: _antiRollQuat.w,
        },
        true,
      );
      chassisBody.setAngvel({ x: av.x * 0.35, y: av.y, z: av.z * 0.35 }, true);
    }

    const antiRollLocal = computeAntiRollTorque({
      rollRad: _antiRollEuler.z,
      pitchRad: _antiRollEuler.x,
      angvelX: av.x,
      angvelZ: av.z,
      rollStiffness: 60000,
      rollDamping: 11500,
      pitchStiffness: 24000,
      pitchDamping: 6500,
    });
    _antiRollTorqueWorld
      .set(antiRollLocal.x, 0, antiRollLocal.z)
      .applyAxisAngle(_axisY, _antiRollEuler.y);
    chassisBody.addTorque(
      {
        x: _antiRollTorqueWorld.x,
        y: 0,
        z: _antiRollTorqueWorld.z,
      },
      true,
    );

    vehicleController.updateVehicle(dt);
  }

  function tick() {
    if (disposed) return;

    const nowMs = performance.now();
    const dt = (nowMs - lastTimeMs) / 1000;
    lastTimeMs = nowMs;

    const stepState = advanceFixedStepAccumulator(accumulator, dt, totalSteps);
    accumulator = stepState.accumulator;
    totalSteps = stepState.totalSteps;

    for (let i = 0; i < stepState.stepsExecuted; i++) {
      stepVehiclePhysics(WORLD_CONFIG.fixedTimestep);
      world.step();
    }

    syncGround();

    if (chassisBody && chassisVisualGroup) {
      const t = chassisBody.translation();
      const r = chassisBody.rotation();
      syncObjectTransform(chassisVisualGroup, t, r, 0);

      // Keep tight shadow camera centered over the moving car
      _carPos.set(t.x, t.y, t.z);
      _carQuat.set(r.x, r.y, r.z, r.w);
      directionalLight.target.position.copy(_carPos);
      directionalLight.position.copy(_carPos).add(_shadowOffset);

      // Sync all 4 detached wheel meshes (world pos, steering Y, rolling X from real velocity)
      const safeDt = Math.min(Math.max(dt, 0), 0.05);
      syncDetachedWheels(safeDt);

      // Compute world basis & real velocity for body tilt, drift smoke, and velocity-aligned camera
      const linvel = chassisBody.linvel();
      const angvel = chassisBody.angvel();
      _carForwardWorld.set(0, 0, -1).applyQuaternion(_carQuat);
      _carRightWorld.set(1, 0, 0).applyQuaternion(_carQuat);
      const actualForwardSpeedMs = computeWheelForwardSpeed(linvel, _carForwardWorld, 0.05);
      const forwardAccelMs2 =
        safeDt > 0.001
          ? Math.max(-18, Math.min(18, (actualForwardSpeedMs - prevForwardSpeedMs) / safeDt))
          : 0;
      prevForwardSpeedMs = actualForwardSpeedMs;

      // Spring-damper visual body roll & pitch pivoted at center of mass
      // (taut sports-car stance: roll +/-1.4 deg, pitch +0.6 deg accel / -1.2 deg brake)
      if (bodyTiltGroup) {
        const DEG = Math.PI / 180;
        const tiltTargets = computeBodyTiltTargets({
          steeringNormalized: currentSteeringValue,
          forwardSpeedMs: actualForwardSpeedMs,
          forwardAccelMs2,
          yawRateRadS: angvel.y,
          maxRollRad: 1.4 * DEG,
          maxAccelPitchRad: 0.6 * DEG,
          maxBrakePitchRad: 1.2 * DEG,
        });
        bodyRollSpring = stepSpringDamper(bodyRollSpring, tiltTargets.rollZ, safeDt, 110, 18);
        bodyPitchSpring = stepSpringDamper(bodyPitchSpring, tiltTargets.pitchX, safeDt, 100, 16);
        const clampedRoll = Math.max(-1.4 * DEG, Math.min(1.4 * DEG, bodyRollSpring.value));
        const clampedPitch = Math.max(-1.2 * DEG, Math.min(0.6 * DEG, bodyPitchSpring.value));
        bodyRollSpring.value = clampedRoll;
        bodyPitchSpring.value = clampedPitch;
        bodyTiltGroup.rotation.set(clampedPitch, 0, clampedRoll);
      }

      // Emit soft tire smoke behind both rear wheel contact patches while drifting / handbraking
      const driftInput = getCombinedInput();
      const slipIntensity = computeDriftSlipIntensity({
        linvel,
        forwardWorld: _carForwardWorld,
        rightWorld: _carRightWorld,
        handbrake: driftMode || driftInput.handbrake,
      });
      if (detachedWheels.length >= 4) {
        const rlPos = detachedWheels[2].root.position;
        const rrPos = detachedWheels[3].root.position;
        _smokeEmitPoints[0].x = rlPos.x;
        _smokeEmitPoints[0].y = 0.06;
        _smokeEmitPoints[0].z = rlPos.z;
        _smokeEmitPoints[1].x = rrPos.x;
        _smokeEmitPoints[1].y = 0.06;
        _smokeEmitPoints[1].z = rrPos.z;
        tireSmoke.update(safeDt, slipIntensity, _smokeEmitPoints, linvel);
      }

      // Keep strong radial + 4-tire contact shadow grounded flat on y = 0.04 following car heading
      _shadowEuler.setFromQuaternion(_carQuat, 'YXZ');
      contactShadowMesh.position.set(t.x, 0.04, t.z);
      contactShadowMesh.rotation.y = _shadowEuler.y;

      // Velocity-aligned chase camera (follows velocity ONLY when > 5 km/h, clamped lag)
      // Constant ~60 deg vertical FOV, max +6% pullback so apparent car size stays ~38-40%
      _carEuler.setFromQuaternion(_carQuat, 'YXZ');
      const speedKmh = formatSpeedKmh(currentSpeedMs);
      engineAudio.update(speedKmh, driftInput.throttle, safeDt);

      const idleSeconds = (nowMs - lastLookInteractionMs) / 1000;
      if (activeLookPointerId === null && idleSeconds > 2.0 && speedKmh > 6) {
        const recenterAlpha = 1 - Math.exp(-0.65 * safeDt);
        cameraYawOffset += (0 - cameraYawOffset) * recenterAlpha;
      }

      const velocityTargetYaw = computeVelocityAlignedYaw({
        headingYaw: _carEuler.y,
        linvel,
        forwardWorld: _carForwardWorld,
      });
      _targetFollowQuat.setFromAxisAngle(_axisY, velocityTargetYaw);
      const rotSlerpAlpha = isSoftwareGl
        ? 0.28
        : 1 - Math.exp(-5.5 * safeDt);
      _smoothedFollowQuat.slerp(_targetFollowQuat, rotSlerpAlpha);
      _followYawEuler.setFromQuaternion(_smoothedFollowQuat, 'YXZ');

      const dynamicChase = computeDynamicChaseParams({
        speedKmh,
        baseDistance: computedBaseCamDistance,
        maxPullbackRatio: 0.06,
        baseFov: CAR_CONFIG.baseFov,
      });
      const aspectDistPad = camera.aspect < 0.85 ? 2.6 : 0;
      const aspectHeightPad = camera.aspect < 0.85 ? 0.45 : 0;

      const springArm = computeSpringArmTarget({
        carPos: { x: t.x, y: 0, z: t.z },
        carYaw: _followYawEuler.y,
        yawOffset: cameraYawOffset,
        pitchOffset: cameraPitchOffset,
        distance: dynamicChase.distance + aspectDistPad,
        height: (CAR_CONFIG.springArmHeight ?? 1.5) + aspectHeightPad,
        minGroundY: 1.05,
        pivotYOffset: 0,
        lookAhead: 2.5,
        lookAtYOffset: 0.72,
      });

      _targetCameraPos.set(
        springArm.cameraPos.x,
        springArm.cameraPos.y,
        springArm.cameraPos.z,
      );
      _targetLookAt.set(
        springArm.lookAtPos.x,
        springArm.lookAtPos.y,
        springArm.lookAtPos.z,
      );

      const baseDrag = CAR_CONFIG.chaseDragFactor ?? 0.09;
      const dragAlpha = isSoftwareGl
        ? Math.min(0.4, baseDrag * 3.0)
        : 1 - Math.pow(1 - baseDrag, safeDt * 60);
      const lookAlpha = isSoftwareGl
        ? 0.46
        : 1 - Math.pow(1 - Math.min(0.35, baseDrag * 2.5), safeDt * 60);

      camera.position.lerp(_targetCameraPos, dragAlpha);
      _currentLookAt.lerp(_targetLookAt, lookAlpha);
      camera.up.set(0, 1, 0);
      camera.lookAt(_currentLookAt);

      // Keep vertical FOV locked to 60 deg for constant apparent car height
      if (Math.abs(camera.fov - dynamicChase.fov) > 0.02) {
        camera.fov = dynamicChase.fov;
        camera.updateProjectionMatrix();
      }
    }

    if (!contextLost) {
      renderer.render(scene, camera);
    }

    emitTelemetry(nowMs);

    if (isSoftwareGl) {
      afterDraw(tick);
    } else {
      frameId = window.requestAnimationFrame(tick);
    }
  }

  emitTelemetry(performance.now(), true);
  if (isSoftwareGl) {
    renderer.render(scene, camera);
    afterDraw(tick);
  } else {
    frameId = window.requestAnimationFrame(tick);
  }

  const setCameraPreset = (_presetId: CameraPresetId) => {
    cameraYawOffset = 0;
    cameraPitchOffset = 0;
  };

  return {
    setGridVisible(visible: boolean) {
      gridVisible = visible;
      gridHelper.visible = visible;
    },
    setAxesVisible(visible: boolean) {
      axesVisible = visible;
      axesHelper.visible = visible;
      originRing.visible = visible;
    },
    setCameraPreset,
    resetView() {
      cameraYawOffset = 0;
      cameraPitchOffset = 0;
    },
    resetCar() {
      engineAudio.unlock();
      resetCarToOrigin();
    },
    setTouchInput(partial: Partial<DrivingInputState>) {
      engineAudio.unlock();
      Object.assign(touchInput, partial);
    },
    setDriftMode(enabled: boolean) {
      engineAudio.unlock();
      driftMode = enabled;
      emitTelemetry(performance.now(), true);
    },
    unlockAudio() {
      engineAudio.unlock();
    },
    getStateSnapshot() {
      return {
        gridVisible,
        axesVisible,
        physicsSteps: totalSteps,
        cameraPreset: activePresetId,
        speedKmh: formatSpeedKmh(currentSpeedMs),
        carReady: Boolean(chassisBody && vehicleController),
        cameraFov: Number(camera.fov.toFixed(1)),
        cameraYawOffset: Number(cameraYawOffset.toFixed(3)),
        driftMode,
      };
    },
    dispose() {
      disposed = true;
      engineAudio.dispose();
      window.removeEventListener('pointerdown', onFirstGestureUnlock);
      if (carSlowTimer !== null) {
        window.clearTimeout(carSlowTimer);
        carSlowTimer = null;
      }
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(frameId);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
      renderer.domElement.removeEventListener('pointerdown', onCanvasPointerDown);
      renderer.domElement.removeEventListener('pointermove', onCanvasPointerMove);
      renderer.domElement.removeEventListener('pointerup', onCanvasPointerUp);
      renderer.domElement.removeEventListener('pointercancel', onCanvasPointerUp);
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', handleContextRestored);

      if (chassisVisualGroup) {
        scene.remove(chassisVisualGroup);
        disposeObjectTree(chassisVisualGroup);
        chassisVisualGroup = null;
        loadedCarGroup = null;
      }

      for (const wheel of detachedWheels) {
        scene.remove(wheel.root);
        disposeObjectTree(wheel.root);
      }
      detachedWheels = [];
      bodyTiltGroup = null;

      scene.remove(tireSmoke.group);
      tireSmoke.dispose();

      groundTextures.dispose();
      originRingTex.dispose();
      contactShadowTex.dispose();
      contactShadowGeo.dispose();
      contactShadowMat.dispose();
      groundGeometry.dispose();
      groundMaterial.dispose();
      apronGeometry.dispose();
      apronMaterial.dispose();
      originRingGeo.dispose();
      originRingMat.dispose();
      borderGeo.dispose();
      borderMat.dispose();
      pylonGeo.dispose();
      pylonMat.dispose();
      capGeo.dispose();
      capMat.dispose();
      gridHelper.geometry.dispose();
      for (const mat of gridMats) mat.dispose();
      axesHelper.geometry.dispose();
      if (Array.isArray(axesHelper.material)) {
        axesHelper.material.forEach((m) => m.dispose());
      } else {
        axesHelper.material.dispose();
      }
      envTarget.dispose();
      renderer.dispose();
      world.free();
    },
  };
}
