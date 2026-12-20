import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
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
  smoothSteering,
  computeCameraFollowAlpha,
  computeTargetFov,
  type CarTuningConfig,
  type DrivingInputState,
} from './vehicleHelpers';
import { createGroundTextures, createOriginRingTexture } from './textures';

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
  mass: 1650, // kg
  wheelRadius: 0.34, // m
  suspensionRestLength: 0.44, // m
  maxSuspensionTravel: 0.3, // m
  suspensionStiffness: 28, // mass-normalized spring stiffness
  suspensionCompression: 4.4, // compression damping
  suspensionRelaxation: 4.8, // rebound damping
  maxSuspensionForce: 22000, // N
  frontTireFriction: 2.35, // front slip traction
  rearTireFriction: 2.05, // rear slip traction (allows lively AMG balance)
  frontSideFrictionStiffness: 2.2, // front lateral grip multiplier
  rearSideFrictionStiffness: 1.95, // rear lateral grip multiplier
  engineForce: 4800, // N per rear wheel
  reverseForce: 2900, // N per rear wheel
  brakeForce: 165, // braking impulse per wheel
  handbrakeForce: 280, // rear handbrake locking impulse
  maxSteeringAngle: 0.52, // radians (~30 deg)
  steeringResponse: 15.0, // steering ramp responsiveness fallback
  steeringRampSeconds: 0.2, // seconds to reach ~95% full lock
  downforce: 2.6, // aerodynamic downforce coeff (N / (m/s)^2)
  linearDamping: 0.08, // aerodynamic drag
  angularDamping: 0.72, // pitch/roll/yaw stability
  centerOfMassOffset: { x: 0, y: -0.1, z: 0.05 }, // m relative to collider center
  wheelPositions: [
    // Front wheels = steering (toward -Z)
    { id: 'fl', isFront: true, isSteer: true, isDrive: false, xFactor: -0.82, yOffset: 0.0, zFactor: -0.6 },
    { id: 'fr', isFront: true, isSteer: true, isDrive: false, xFactor: 0.82, yOffset: 0.0, zFactor: -0.6 },
    // Rear wheels = drive (toward +Z)
    { id: 'rl', isFront: false, isSteer: false, isDrive: true, xFactor: -0.82, yOffset: 0.0, zFactor: 0.6 },
    { id: 'rr', isFront: false, isSteer: false, isDrive: true, xFactor: 0.82, yOffset: 0.0, zFactor: 0.6 },
  ],
  chaseCameraOffset: { x: 0, y: 0.55, z: 6.1 }, // low cinematic chase (~1.25 m above ground behind trunk)
  chaseLookOffset: { x: 0, y: 0.35, z: -4.5 }, // look forward over decklid toward the horizon
  chaseFollowSpeed: 4.8, // weighty smooth drag lerp speed
  chaseLookFollowSpeed: 8.5, // slightly tighter target tracking for stable framing
  baseFov: 60, // deg at standstill
  maxSpeedFovBoost: 18, // deg added at high speed (60 -> 78 deg)
  maxFovSpeedKmh: 140, // km/h where max FOV kick is reached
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
}

export interface WorldController {
  setGridVisible(visible: boolean): void;
  setAxesVisible(visible: boolean): void;
  setCameraPreset(presetId: CameraPresetId): void;
  resetView(): void;
  resetCar(): void;
  setTouchInput(partial: Partial<DrivingInputState>): void;
  getStateSnapshot(): {
    gridVisible: boolean;
    axesVisible: boolean;
    physicsSteps: number;
    cameraPreset: CameraPresetId;
    speedKmh: number;
    carReady: boolean;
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

  // OrbitControls for Overview / Track Eye / Top Down inspection
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(defaultPreset.target.x, defaultPreset.target.y, defaultPreset.target.z);
  controls.enableDamping = !isSoftwareGl;
  controls.dampingFactor = 0.07;
  controls.maxPolarAngle = Math.PI * 0.485;
  controls.minDistance = 4;
  controls.maxDistance = 120;
  controls.update();

  // Pre-allocated camera & math helpers (zero allocations inside render loop)
  let activePresetId: CameraPresetId = 'chase';
  let transitionActive = false;
  const _targetCamPos = new THREE.Vector3(
    defaultPreset.position.x,
    defaultPreset.position.y,
    defaultPreset.position.z,
  );
  const _targetLookAt = new THREE.Vector3(
    defaultPreset.target.x,
    defaultPreset.target.y,
    defaultPreset.target.z,
  );
  const _carPos = new THREE.Vector3();
  const _carQuat = new THREE.Quaternion();
  const _chaseDesiredPos = new THREE.Vector3();
  const _chaseDesiredLook = new THREE.Vector3();
  const _shadowOffset = new THREE.Vector3(26, 26, 20);

  const cancelTransition = () => {
    transitionActive = false;
  };
  controls.addEventListener('start', cancelTransition);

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
    controls.dispose();
    envTarget.dispose();
    renderer.dispose();
    return {
      setGridVisible: () => undefined,
      setAxesVisible: () => undefined,
      setCameraPreset: () => undefined,
      resetView: () => undefined,
      resetCar: () => undefined,
      setTouchInput: () => undefined,
      getStateSnapshot: () => ({
        gridVisible: true,
        axesVisible: true,
        physicsSteps: 0,
        cameraPreset: 'chase',
        speedKmh: 0,
        carReady: false,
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
  // Procedural soft contact shadow beneath the chassis (grounds tires clearly on all devices)
  const contactShadowCanvas = document.createElement('canvas');
  contactShadowCanvas.width = 256;
  contactShadowCanvas.height = 512;
  const csCtx = contactShadowCanvas.getContext('2d');
  if (csCtx) {
    csCtx.clearRect(0, 0, 256, 512);
    const grad = csCtx.createRadialGradient(128, 256, 36, 128, 256, 220);
    grad.addColorStop(0, 'rgba(15, 23, 42, 0.56)');
    grad.addColorStop(0.58, 'rgba(15, 23, 42, 0.34)');
    grad.addColorStop(1, 'rgba(15, 23, 42, 0.0)');
    csCtx.save();
    csCtx.translate(128, 256);
    csCtx.scale(0.56, 1.0);
    csCtx.translate(-128, -256);
    csCtx.fillStyle = grad;
    csCtx.fillRect(0, 0, 256, 512);
    csCtx.restore();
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

  // Set 2 + Set 3: Car GLB loading + DynamicRayCastVehicleController physics
  // ---------------------------------------------------------------------------
  let loadedCarGroup: THREE.Group | null = null;
  let chassisVisualGroup: THREE.Group | null = null;
  let chassisBody: RAPIER.RigidBody | null = null;
  let vehicleController: RAPIER.DynamicRayCastVehicleController | null = null;
  let spawnCenterY = 0.7;
  let currentSteering = 0;
  let currentSpeedMs = 0;
  let currentDirectionLabel: 'N' | 'D' | 'R' = 'N';
  let carSlowTimer: number | null = null;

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
    currentSteering = 0;
    currentSpeedMs = 0;
    currentDirectionLabel = 'N';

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

    if (activePresetId === 'chase') {
      const portraitPullbackZ = camera.aspect < 0.85 ? 2.1 : 0;
      const portraitLiftY = camera.aspect < 0.85 ? 0.55 : 0;
      camera.position.set(
        CAR_CONFIG.chaseCameraOffset.x,
        Math.max(1.2, spawnCenterY + CAR_CONFIG.chaseCameraOffset.y + portraitLiftY),
        CAR_CONFIG.chaseCameraOffset.z + portraitPullbackZ,
      );
      controls.target.set(
        CAR_CONFIG.chaseLookOffset.x,
        spawnCenterY + CAR_CONFIG.chaseLookOffset.y,
        CAR_CONFIG.chaseLookOffset.z,
      );
      camera.fov = CAR_CONFIG.baseFov;
      camera.updateProjectionMatrix();
      controls.update();
    }
  };

  const handleKeyChange = (event: KeyboardEvent, pressed: boolean) => {
    if (
      event.target instanceof HTMLInputElement ||
      event.target instanceof HTMLTextAreaElement
    ) {
      return;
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
      spawnCenterY = geom.spawnCenterY;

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
      const colliderDesc = RAPIER.ColliderDesc.cuboid(
        geom.colliderHalfExtents.x,
        geom.colliderHalfExtents.y,
        geom.colliderHalfExtents.z,
      )
        .setTranslation(
          geom.colliderLocalOffset.x,
          geom.colliderLocalOffset.y,
          geom.colliderLocalOffset.z,
        )
        .setMass(CAR_CONFIG.mass)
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

      // Wrap the loaded GLTF model in a chassis-synced group offset so tires touch y = 0
      const visualWrapper = new THREE.Group();
      visualWrapper.name = 'car_chassis_synced_group';
      carGroup.position.set(0, geom.visualOffsetY, 0);
      visualWrapper.add(carGroup);
      syncObjectTransform(visualWrapper, body.translation(), body.rotation(), 0);
      scene.add(visualWrapper);

      loadedCarGroup = carGroup;
      chassisVisualGroup = visualWrapper;
      chassisBody = body;
      vehicleController = controller;
      contactShadowMesh.visible = true;

      // Snap chase camera cleanly behind the newly spawned car at low cinematic angle
      if (activePresetId === 'chase') {
        const portraitPullbackZ = camera.aspect < 0.85 ? 2.1 : 0;
        const portraitLiftY = camera.aspect < 0.85 ? 0.55 : 0;
        camera.position.set(
          WORLD_CONFIG.carPosition.x + CAR_CONFIG.chaseCameraOffset.x,
          Math.max(1.2, spawnCenterY + CAR_CONFIG.chaseCameraOffset.y + portraitLiftY),
          WORLD_CONFIG.carPosition.z + CAR_CONFIG.chaseCameraOffset.z + portraitPullbackZ,
        );
        controls.target.set(
          WORLD_CONFIG.carPosition.x + CAR_CONFIG.chaseLookOffset.x,
          spawnCenterY + CAR_CONFIG.chaseLookOffset.y,
          WORLD_CONFIG.carPosition.z + CAR_CONFIG.chaseLookOffset.z,
        );
        controls.update();
      }

      console.log('Car loaded', size);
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

    // Smooth analog steering ramp (~0.2s from center to full lock)
    currentSteering = smoothSteering(
      currentSteering,
      cmd.targetSteering,
      dt,
      CAR_CONFIG.steeringRampSeconds ?? 0.2,
    );

    CAR_CONFIG.wheelPositions.forEach((spec, index) => {
      if (spec.isSteer) {
        vehicleController!.setWheelSteering(index, currentSteering);
      }
      if (spec.isDrive) {
        vehicleController!.setWheelEngineForce(index, cmd.engineForce);
      }
      vehicleController!.setWheelBrake(
        index,
        spec.isFront ? cmd.frontBrake : cmd.rearBrake,
      );
    });

    // Apply aerodynamic downforce for high-speed planting
    const downforce = computeDownforceMagnitude(signedSpeed, CAR_CONFIG.downforce);
    chassisBody.resetForces(true);
    if (downforce > 0) {
      chassisBody.addForce({ x: 0, y: -downforce, z: 0 }, true);
    }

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

      // Keep soft radial contact shadow grounded flat on y = 0.04 following car heading
      _shadowEuler.setFromQuaternion(_carQuat, 'YXZ');
      contactShadowMesh.position.set(t.x, 0.04, t.z);
      contactShadowMesh.rotation.y = _shadowEuler.y;

      // Low cinematic chase camera with weighty Vector3.lerp drag & speed-reactive FOV kick
      if (activePresetId === 'chase') {
        const portraitPullbackZ = camera.aspect < 0.85 ? 2.1 : 0;
        const portraitLiftY = camera.aspect < 0.85 ? 0.55 : 0;
        _chaseDesiredPos
          .set(
            CAR_CONFIG.chaseCameraOffset.x,
            CAR_CONFIG.chaseCameraOffset.y + portraitLiftY,
            CAR_CONFIG.chaseCameraOffset.z + portraitPullbackZ,
          )
          .applyQuaternion(_carQuat)
          .add(_carPos);
        // Keep ~1.2m minimum clearance off the tarmac during suspension compression
        _chaseDesiredPos.y = Math.max(1.2, _chaseDesiredPos.y);

        _chaseDesiredLook
          .set(
            CAR_CONFIG.chaseLookOffset.x,
            CAR_CONFIG.chaseLookOffset.y,
            CAR_CONFIG.chaseLookOffset.z,
          )
          .applyQuaternion(_carQuat)
          .add(_carPos);

        const safeDt = Math.min(Math.max(dt, 0), 0.05);
        const followAlpha = isSoftwareGl
          ? 0.35
          : computeCameraFollowAlpha(CAR_CONFIG.chaseFollowSpeed, safeDt);
        const lookAlpha = isSoftwareGl
          ? 0.55
          : computeCameraFollowAlpha(CAR_CONFIG.chaseLookFollowSpeed ?? 8.5, safeDt);
        camera.position.lerp(_chaseDesiredPos, followAlpha);
        controls.target.lerp(_chaseDesiredLook, lookAlpha);

        // Speed-driven FOV kick from speedometer (60 deg base up to ~78 deg max)
        const speedKmh = formatSpeedKmh(currentSpeedMs);
        const targetFov = computeTargetFov(
          speedKmh,
          CAR_CONFIG.baseFov,
          CAR_CONFIG.maxSpeedFovBoost,
          CAR_CONFIG.maxFovSpeedKmh ?? 140,
        );
        if (Math.abs(camera.fov - targetFov) > 0.05) {
          const fovAlpha = isSoftwareGl ? 0.35 : computeCameraFollowAlpha(4.2, safeDt);
          camera.fov = THREE.MathUtils.lerp(camera.fov, targetFov, fovAlpha);
          camera.updateProjectionMatrix();
        }
      }
    }

    // Smooth camera preset transitions for Overview / Track Eye / Top Down
    if (transitionActive && activePresetId !== 'chase') {
      const safeDt = Math.min(Math.max(dt, 0), 0.05);
      const lambda = 6.5;
      camera.position.x = THREE.MathUtils.damp(camera.position.x, _targetCamPos.x, lambda, safeDt);
      camera.position.y = THREE.MathUtils.damp(camera.position.y, _targetCamPos.y, lambda, safeDt);
      camera.position.z = THREE.MathUtils.damp(camera.position.z, _targetCamPos.z, lambda, safeDt);
      controls.target.x = THREE.MathUtils.damp(controls.target.x, _targetLookAt.x, lambda, safeDt);
      controls.target.y = THREE.MathUtils.damp(controls.target.y, _targetLookAt.y, lambda, safeDt);
      controls.target.z = THREE.MathUtils.damp(controls.target.z, _targetLookAt.z, lambda, safeDt);

      const posDist = camera.position.distanceToSquared(_targetCamPos);
      const tgtDist = controls.target.distanceToSquared(_targetLookAt);
      if (posDist < 0.002 && tgtDist < 0.002) {
        camera.position.copy(_targetCamPos);
        controls.target.copy(_targetLookAt);
        transitionActive = false;
      }
    }

    controls.update();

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

  const setCameraPreset = (presetId: CameraPresetId) => {
    const preset = CAMERA_PRESETS[presetId];
    if (!preset) return;
    activePresetId = presetId;

    if (presetId === 'chase') {
      transitionActive = false;
      if (chassisBody) {
        const t = chassisBody.translation();
        const r = chassisBody.rotation();
        _carPos.set(t.x, t.y, t.z);
        _carQuat.set(r.x, r.y, r.z, r.w);
        const portraitPullbackZ = camera.aspect < 0.85 ? 2.1 : 0;
        const portraitLiftY = camera.aspect < 0.85 ? 0.55 : 0;
        _chaseDesiredPos
          .set(
            CAR_CONFIG.chaseCameraOffset.x,
            CAR_CONFIG.chaseCameraOffset.y + portraitLiftY,
            CAR_CONFIG.chaseCameraOffset.z + portraitPullbackZ,
          )
          .applyQuaternion(_carQuat)
          .add(_carPos);
        _chaseDesiredPos.y = Math.max(1.2, _chaseDesiredPos.y);
        _chaseDesiredLook
          .set(
            CAR_CONFIG.chaseLookOffset.x,
            CAR_CONFIG.chaseLookOffset.y,
            CAR_CONFIG.chaseLookOffset.z,
          )
          .applyQuaternion(_carQuat)
          .add(_carPos);
        if (isSoftwareGl) {
          camera.position.copy(_chaseDesiredPos);
          controls.target.copy(_chaseDesiredLook);
          controls.update();
          if (!contextLost) renderer.render(scene, camera);
        }
      }
      return;
    }

    // Reset FOV gently back to base for fixed inspection presets
    if (camera.fov !== CAR_CONFIG.baseFov) {
      camera.fov = CAR_CONFIG.baseFov;
      camera.updateProjectionMatrix();
    }

    _targetCamPos.set(preset.position.x, preset.position.y, preset.position.z);
    _targetLookAt.set(preset.target.x, preset.target.y, preset.target.z);
    if (isSoftwareGl) {
      camera.position.copy(_targetCamPos);
      controls.target.copy(_targetLookAt);
      controls.update();
      transitionActive = false;
      if (!contextLost) renderer.render(scene, camera);
    } else {
      transitionActive = true;
    }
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
      setCameraPreset('chase');
    },
    resetCar() {
      resetCarToOrigin();
    },
    setTouchInput(partial: Partial<DrivingInputState>) {
      Object.assign(touchInput, partial);
    },
    getStateSnapshot() {
      return {
        gridVisible,
        axesVisible,
        physicsSteps: totalSteps,
        cameraPreset: activePresetId,
        speedKmh: formatSpeedKmh(currentSpeedMs),
        carReady: Boolean(chassisBody && vehicleController),
      };
    },
    dispose() {
      disposed = true;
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
      controls.removeEventListener('start', cancelTransition);
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', handleContextRestored);

      if (chassisVisualGroup) {
        scene.remove(chassisVisualGroup);
        disposeObjectTree(chassisVisualGroup);
        chassisVisualGroup = null;
        loadedCarGroup = null;
      }

      controls.dispose();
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
