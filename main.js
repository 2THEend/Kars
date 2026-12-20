import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------
const GROUND_SIZE = 200; // meters (width & depth)
const GROUND_HALF_THICKNESS = 0.5; // solid slab collider thickness = 1.0 m
const GRID_DIVISIONS = 40; // 5 m grid cells across 200 m
const GRAVITY = { x: 0.0, y: -9.81, z: 0.0 };
const FIXED_TIMESTEP = 1 / 60;

async function init() {
  // 1. Initialize Three.js scene, PerspectiveCamera, and WebGLRenderer
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xdce5ee);
  scene.fog = new THREE.Fog(0xdce5ee, 80, 220);

  const camera = new THREE.PerspectiveCamera(
    60,
    window.innerWidth / window.innerHeight,
    0.5,
    1000,
  );
  camera.position.set(26, 18, 32);
  camera.lookAt(0, 0, 0);

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  document.body.appendChild(renderer.domElement);

  // 2. Add AmbientLight and DirectionalLight to the scene
  const ambientLight = new THREE.AmbientLight(0xdbe6f2, 0.48);
  scene.add(ambientLight);

  const directionalLight = new THREE.DirectionalLight(0xfff4e0, 1.45);
  directionalLight.position.set(35, 55, 28);
  directionalLight.castShadow = true;
  directionalLight.shadow.mapSize.set(2048, 2048);
  directionalLight.shadow.camera.near = 1;
  directionalLight.shadow.camera.far = 160;
  const shadowExtent = 55;
  directionalLight.shadow.camera.left = -shadowExtent;
  directionalLight.shadow.camera.right = shadowExtent;
  directionalLight.shadow.camera.top = shadowExtent;
  directionalLight.shadow.camera.bottom = -shadowExtent;
  directionalLight.shadow.bias = -0.0005;
  directionalLight.shadow.normalBias = 0.02;
  scene.add(directionalLight);

  // 3. Initialize the Rapier physics world
  await RAPIER.init();
  const world = new RAPIER.World(GRAVITY);
  world.timestep = FIXED_TIMESTEP;

  // 4. Create a static rigid body and collider for the ground
  // Offset the rigid body downward by half its thickness so the top surface sits at y = 0.
  const groundBodyDesc = RAPIER.RigidBodyDesc.fixed().setTranslation(
    0,
    -GROUND_HALF_THICKNESS,
    0,
  );
  const groundBody = world.createRigidBody(groundBodyDesc);

  const groundColliderDesc = RAPIER.ColliderDesc.cuboid(
    GROUND_SIZE / 2,
    GROUND_HALF_THICKNESS,
    GROUND_SIZE / 2,
  )
    .setFriction(0.9)
    .setRestitution(0.0);
  world.createCollider(groundColliderDesc, groundBody);

  // 5. Create the visual ground mesh (gray plane + grid helper) and sync with physics
  const groundGroup = new THREE.Group();

  const groundGeometry = new THREE.PlaneGeometry(GROUND_SIZE, GROUND_SIZE);
  groundGeometry.rotateX(-Math.PI / 2);

  const groundMaterial = new THREE.MeshStandardMaterial({
    color: 0x626a75,
    roughness: 0.88,
    metalness: 0.04,
  });

  const groundMesh = new THREE.Mesh(groundGeometry, groundMaterial);
  groundMesh.position.y = GROUND_HALF_THICKNESS; // aligns top plane with collider surface
  groundMesh.receiveShadow = true;
  groundGroup.add(groundMesh);

  const gridHelper = new THREE.GridHelper(
    GROUND_SIZE,
    GRID_DIVISIONS,
    0xe2e8f0, // center lines
    0x8893a1, // minor grid lines
  );
  gridHelper.position.y = GROUND_HALF_THICKNESS + 0.05; // slight lift to prevent Z-fighting
  gridHelper.material.depthWrite = false;
  groundGroup.add(gridHelper);

  scene.add(groundGroup);

  // Helper to sync the Three.js ground group transform with the Rapier rigid body
  function syncGroundWithPhysics() {
    const translation = groundBody.translation();
    const rotation = groundBody.rotation();
    groundGroup.position.set(translation.x, translation.y, translation.z);
    groundGroup.quaternion.set(rotation.x, rotation.y, rotation.z, rotation.w);
  }
  syncGroundWithPhysics();

  // 6. Set up the requestAnimationFrame game loop
  const clock = new THREE.Clock();
  let accumulator = 0;

  function animate() {
    requestAnimationFrame(animate);

    // Clamp delta to avoid huge physics jumps when returning to the tab
    const delta = Math.min(clock.getDelta(), 0.1);
    accumulator += delta;

    // Step Rapier at a deterministic fixed timestep (60 Hz)
    while (accumulator >= FIXED_TIMESTEP) {
      world.step();
      accumulator -= FIXED_TIMESTEP;
    }

    // Keep visual ground synced with the physics rigid body
    syncGroundWithPhysics();

    renderer.render(scene, camera);
  }

  // 7. Handle window resize events
  function onWindowResize() {
    const width = window.innerWidth;
    const height = window.innerHeight;

    camera.aspect = width / height;
    camera.updateProjectionMatrix();

    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  }
  window.addEventListener('resize', onWindowResize);

  // Start the loop
  animate();
}

init().catch((error) => {
  console.error('Failed to initialize 3D scene or Rapier physics:', error);
});
