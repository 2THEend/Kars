import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import RAPIER from '@dimforge/rapier3d-compat';
import {
  WORLD_CONFIG,
  CAMERA_PRESETS,
  type CameraPresetId,
  getGroundBodyCenterY,
  syncObjectTransform,
  advanceFixedStepAccumulator,
  computeSafeAspect,
} from './worldConfig';
import { createGroundTextures, createOriginRingTexture } from './textures';

export interface WorldTelemetry {
  physicsSteps: number;
  groundY: number;
  ready: boolean;
  rendererLabel: string;
}

export interface WorldController {
  setGridVisible(visible: boolean): void;
  setAxesVisible(visible: boolean): void;
  setCameraPreset(presetId: CameraPresetId): void;
  resetView(): void;
  getStateSnapshot(): {
    gridVisible: boolean;
    axesVisible: boolean;
    physicsSteps: number;
    cameraPreset: CameraPresetId;
  };
  dispose(): void;
}

export interface CreateWorldOptions {
  container: HTMLElement;
  onTelemetry?: (data: WorldTelemetry) => void;
  onError?: (message: string) => void;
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
    55,
    computeSafeAspect(initialWidth, initialHeight),
    0.5,
    1000,
  );
  const startPreset = CAMERA_PRESETS.overview;
  camera.position.set(startPreset.position.x, startPreset.position.y, startPreset.position.z);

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
  renderer.toneMappingExposure = 1.0;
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

  // Studio environment reflection for natural PBR surface balance
  const pmremGenerator = new THREE.PMREMGenerator(renderer);
  const envTarget = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
  scene.environment = envTarget.texture;
  pmremGenerator.dispose();

  // Interactive OrbitControls to inspect the foundational environment
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(startPreset.target.x, startPreset.target.y, startPreset.target.z);
  controls.enableDamping = !isSoftwareGl;
  controls.dampingFactor = 0.07;
  controls.maxPolarAngle = Math.PI * 0.485;
  controls.minDistance = 4;
  controls.maxDistance = 120;
  controls.update();

  // Camera transition state (pre-allocated scratch vectors for zero GC in loop)
  let activePresetId: CameraPresetId = 'overview';
  let transitionActive = false;
  const _targetCamPos = new THREE.Vector3(
    startPreset.position.x,
    startPreset.position.y,
    startPreset.position.z,
  );
  const _targetLookAt = new THREE.Vector3(
    startPreset.target.x,
    startPreset.target.y,
    startPreset.target.z,
  );

  const cancelTransition = () => {
    transitionActive = false;
  };
  controls.addEventListener('start', cancelTransition);

  // 2. Lighting: AmbientLight + DirectionalLight (+ cool HemisphereLight for sky/ground contrast)
  const ambientLight = new THREE.AmbientLight(0xdbe6f2, 0.28);
  scene.add(ambientLight);

  const hemiLight = new THREE.HemisphereLight(0xd8e8fa, 0x525b66, 0.44);
  hemiLight.position.set(0, 60, 0);
  scene.add(hemiLight);

  const directionalLight = new THREE.DirectionalLight(0xfff4e0, 1.35);
  directionalLight.position.set(38, 56, 28);
  directionalLight.castShadow = !isSoftwareGl;
  directionalLight.shadow.mapSize.set(1024, 1024);
  directionalLight.shadow.camera.near = 1;
  directionalLight.shadow.camera.far = 170;
  const shadowBounds = 58;
  directionalLight.shadow.camera.left = -shadowBounds;
  directionalLight.shadow.camera.right = shadowBounds;
  directionalLight.shadow.camera.top = shadowBounds;
  directionalLight.shadow.camera.bottom = -shadowBounds;
  directionalLight.shadow.bias = -0.0005;
  directionalLight.shadow.normalBias = 0.02;
  scene.add(directionalLight);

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
      getStateSnapshot: () => ({
        gridVisible: true,
        axesVisible: true,
        physicsSteps: 0,
        cameraPreset: 'overview',
      }),
      dispose: () => undefined,
    };
  }

  const world = new RAPIER.World(WORLD_CONFIG.gravity);
  world.timestep = WORLD_CONFIG.fixedTimestep;

  // 4. Create static rigid body and collider for the flat ground (top surface exactly at y = 0)
  const bodyCenterY = getGroundBodyCenterY(WORLD_CONFIG.groundHalfThickness);
  const groundBodyDesc = RAPIER.RigidBodyDesc.fixed().setTranslation(0, bodyCenterY, 0);
  const groundBody = world.createRigidBody(groundBodyDesc);

  const groundColliderDesc = RAPIER.ColliderDesc.cuboid(
    WORLD_CONFIG.groundSize / 2,
    WORLD_CONFIG.groundHalfThickness,
    WORLD_CONFIG.groundSize / 2,
  )
    .setFriction(0.9)
    .setRestitution(0.0);
  world.createCollider(groundColliderDesc, groundBody);

  // 5. Create visual ground mesh (gray plane + procedural tarmac texture + grid helper) synced to Rapier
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
    color: 0xffffff,
    map: groundTextures.colorMap,
    roughnessMap: groundTextures.roughnessMap,
    bumpMap: groundTextures.bumpMap,
    bumpScale: 0.015,
    roughness: 1.0,
    metalness: 0.04,
  });

  const groundMesh = new THREE.Mesh(groundGeometry, groundMaterial);
  groundMesh.position.y = WORLD_CONFIG.groundHalfThickness;
  groundMesh.receiveShadow = true;
  groundMesh.name = 'ground_visual_plane';
  groundGroup.add(groundMesh);

  // Outer horizon apron so the gray pad fades naturally into the horizon fog
  const apronGeometry = new THREE.PlaneGeometry(900, 900, 1, 1);
  apronGeometry.rotateX(-Math.PI / 2);
  const apronMaterial = new THREE.MeshStandardMaterial({
    color: 0xbcc7d2,
    roughness: 0.96,
    metalness: 0.0,
  });
  const apronMesh = new THREE.Mesh(apronGeometry, apronMaterial);
  apronMesh.position.y = WORLD_CONFIG.groundHalfThickness - 0.12;
  apronMesh.receiveShadow = false;
  groundGroup.add(apronMesh);

  // Primary GridHelper (5 m cells across 200 m) lifted +0.05 m with crisp opaque lines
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

  // Crisp flat origin calibration ring marker (datum reference at world 0,0,0)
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

  // Subtle low-profile perimeter track markers (thin painted border frame marking the 200m physics slab)
  const borderGeo = new THREE.EdgesGeometry(
    new THREE.BoxGeometry(WORLD_CONFIG.groundSize, 0.04, WORLD_CONFIG.groundSize),
  );
  const borderMat = new THREE.LineBasicMaterial({
    color: 0xd97706,
  });
  const borderLines = new THREE.LineSegments(borderGeo, borderMat);
  borderLines.position.y = WORLD_CONFIG.groundHalfThickness + 0.06;
  borderLines.renderOrder = 3;
  groundGroup.add(borderLines);

  // Distance marker bollards along the far edge (low slim vertical pylons for clear depth & scale in view)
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

  // 8 subtle perimeter reference markers at ±25m intervals along the outer proving pad ring
  const markerPositions: Array<[number, number]> = [
    [-25, -25],
    [25, -25],
    [-25, 25],
    [25, 25],
    [0, -45],
    [-45, 0],
    [45, 0],
    [0, 45],
  ];
  const pylonsInst = new THREE.InstancedMesh(pylonGeo, pylonMat, markerPositions.length);
  const capsInst = new THREE.InstancedMesh(capGeo, capMat, markerPositions.length);
  const _dummyMat = new THREE.Matrix4();
  markerPositions.forEach(([x, z], idx) => {
    // Bottom-center grounded flush at y = groundHalfThickness (world y = 0)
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

  // Sync helper using pure transform math
  const syncGround = () => {
    const t = groundBody.translation();
    const r = groundBody.rotation();
    syncObjectTransform(groundGroup, t, r, 0);
  };
  syncGround();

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

  // 6. Game loop: step Rapier physics world & render Three.js scene
  let accumulator = 0;
  let totalSteps = 0;
  let lastTimeMs = performance.now();
  let lastTelemetryMs = 0;
  let gridVisible = true;
  let axesVisible = true;
  const rendererLabel = isSoftwareGl ? 'Software WebGL' : 'Hardware WebGL';

  const emitTelemetry = (nowMs: number, force = false) => {
    if (!onTelemetry) return;
    if (!force && nowMs - lastTelemetryMs < 250) return;
    lastTelemetryMs = nowMs;
    const t = groundBody.translation();
    onTelemetry({
      physicsSteps: totalSteps,
      groundY: t.y + WORLD_CONFIG.groundHalfThickness,
      ready: true,
      rendererLabel,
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

  function tick() {
    if (disposed) return;

    const nowMs = performance.now();
    const dt = (nowMs - lastTimeMs) / 1000;
    lastTimeMs = nowMs;

    // Advance Rapier physics world using clamped fixed-timestep accumulator
    const stepState = advanceFixedStepAccumulator(accumulator, dt, totalSteps);
    accumulator = stepState.accumulator;
    totalSteps = stepState.totalSteps;

    for (let i = 0; i < stepState.stepsExecuted; i++) {
      world.step();
    }

    // Keep visual ground mesh group strictly synced with the Rapier rigid body
    syncGround();

    // Smooth exponential camera preset damping
    if (transitionActive) {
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
    // Render one clean initial frame then pace subsequent frames with afterDraw
    renderer.render(scene, camera);
    afterDraw(tick);
  } else {
    frameId = window.requestAnimationFrame(tick);
  }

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
    setCameraPreset(presetId: CameraPresetId) {
      const preset = CAMERA_PRESETS[presetId];
      if (!preset) return;
      activePresetId = presetId;
      _targetCamPos.set(preset.position.x, preset.position.y, preset.position.z);
      _targetLookAt.set(preset.target.x, preset.target.y, preset.target.z);
      if (isSoftwareGl) {
        // Jump promptly on software GL so preset changes show immediately in one frame
        camera.position.copy(_targetCamPos);
        controls.target.copy(_targetLookAt);
        controls.update();
        transitionActive = false;
        if (!contextLost) renderer.render(scene, camera);
      } else {
        transitionActive = true;
      }
    },
    resetView() {
      const preset = CAMERA_PRESETS.overview;
      activePresetId = 'overview';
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
    },
    getStateSnapshot() {
      return {
        gridVisible,
        axesVisible,
        physicsSteps: totalSteps,
        cameraPreset: activePresetId,
      };
    },
    dispose() {
      disposed = true;
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(frameId);
      window.removeEventListener('resize', handleResize);
      controls.removeEventListener('start', cancelTransition);
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', handleContextRestored);

      controls.dispose();
      groundTextures.dispose();
      originRingTex.dispose();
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
