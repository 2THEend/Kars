import * as THREE from 'three';

/**
 * Pure helper returning drift/burnout smoke intensity in [0, 1] from chassis
 * horizontal velocity, heading forward vector, and handbrake state.
 */
export function computeDriftSlipIntensity(params: {
  linvel: { x: number; y: number; z: number };
  forwardWorld: { x: number; y: number; z: number };
  rightWorld: { x: number; y: number; z: number };
  handbrake: boolean;
  rearWheelLockSpeedThreshold?: number;
}): number {
  const {
    linvel,
    forwardWorld,
    rightWorld,
    handbrake,
    rearWheelLockSpeedThreshold = 1.2,
  } = params;

  const vx = Number.isFinite(linvel.x) ? linvel.x : 0;
  const vz = Number.isFinite(linvel.z) ? linvel.z : 0;
  const horizSpeed = Math.hypot(vx, vz);

  if (horizSpeed < rearWheelLockSpeedThreshold) {
    return 0;
  }

  const fwdSpeed = vx * forwardWorld.x + vz * forwardWorld.z;
  const latSpeed = Math.abs(vx * rightWorld.x + vz * rightWorld.z);

  // Handbrake slide emits thick smoke as soon as the car is rolling
  const handbrakeFactor = handbrake ? Math.min(1, horizSpeed / 7) : 0;

  // Slip angle ratio captures organic power-oversteer drifts without handbrake
  const slipRatio = latSpeed / Math.max(2.5, Math.abs(fwdSpeed) + latSpeed * 0.35);
  const slipFactor = Math.max(0, Math.min(1, (slipRatio - 0.16) / 0.38));
  const speedScale = Math.min(1, horizSpeed / 6);

  return Math.min(1, Math.max(handbrakeFactor * 0.95, slipFactor * speedScale));
}

function createSmokePuffTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    const grad = ctx.createRadialGradient(
      size / 2,
      size / 2,
      size * 0.06,
      size / 2,
      size / 2,
      size * 0.48,
    );
    grad.addColorStop(0, 'rgba(242, 245, 248, 0.92)');
    grad.addColorStop(0.42, 'rgba(226, 232, 240, 0.52)');
    grad.addColorStop(0.75, 'rgba(203, 213, 225, 0.16)');
    grad.addColorStop(1, 'rgba(203, 213, 225, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

interface SmokeParticle {
  sprite: THREE.Sprite;
  material: THREE.SpriteMaterial;
  velocity: THREE.Vector3;
  age: number;
  maxAge: number;
  startScale: number;
  endScale: number;
  baseOpacity: number;
  active: boolean;
}

export interface TireSmokeSystem {
  group: THREE.Group;
  update(
    dt: number,
    intensity: number,
    emitPoints: Array<{ x: number; y: number; z: number }>,
    carVelocity: { x: number; y: number; z: number },
  ): void;
  reset(): void;
  dispose(): void;
}

/**
 * Lightweight pooled billboard smoke system emitting soft drifting tire puffs
 * directly behind the rear wheel contact patches. Zero per-frame allocations.
 */
export function createTireSmokeSystem(poolSize = 48): TireSmokeSystem {
  const group = new THREE.Group();
  group.name = 'tire_smoke_system';

  const texture = createSmokePuffTexture();
  const particles: SmokeParticle[] = [];

  for (let i = 0; i < poolSize; i++) {
    const material = new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      color: 0xffffff,
    });
    const sprite = new THREE.Sprite(material);
    sprite.visible = false;
    sprite.renderOrder = 5;
    group.add(sprite);

    particles.push({
      sprite,
      material,
      velocity: new THREE.Vector3(),
      age: 0,
      maxAge: 0.45,
      startScale: 0.28,
      endScale: 1.05,
      baseOpacity: 0.22,
      active: false,
    });
  }

  let cursor = 0;
  let spawnAccumulator = 0;

  const spawnPuff = (
    origin: { x: number; y: number; z: number },
    intensity: number,
    carVelocity: { x: number; y: number; z: number },
  ) => {
    const p = particles[cursor];
    cursor = (cursor + 1) % particles.length;

    p.active = true;
    p.age = 0;
    p.maxAge = 0.32 + Math.random() * 0.24;
    p.startScale = 0.24 + intensity * 0.14 + Math.random() * 0.06;
    p.endScale = 0.92 + intensity * 0.48 + Math.random() * 0.2;
    p.baseOpacity = 0.15 + intensity * 0.18;

    p.sprite.position.set(
      origin.x + (Math.random() - 0.5) * 0.14,
      Math.max(0.08, origin.y + 0.04 + Math.random() * 0.04),
      origin.z + (Math.random() - 0.5) * 0.14,
    );
    p.velocity.set(
      carVelocity.x * 0.12 + (Math.random() - 0.5) * 0.55,
      0.28 + Math.random() * 0.26,
      carVelocity.z * 0.12 + (Math.random() - 0.5) * 0.55,
    );
    p.sprite.scale.setScalar(p.startScale);
    p.material.opacity = p.baseOpacity;
    p.sprite.visible = true;
  };

  return {
    group,
    update(dt, intensity, emitPoints, carVelocity) {
      const safeDt = Math.min(Math.max(dt, 0), 0.05);

      if (intensity > 0.08 && emitPoints.length > 0 && safeDt > 0) {
        // Subtle trail: up to ~12 puffs/sec per rear tire at full drift intensity
        const ratePerSec = 4 + intensity * 8;
        spawnAccumulator += safeDt * ratePerSec;
        while (spawnAccumulator >= 1) {
          spawnAccumulator -= 1;
          for (const pt of emitPoints) {
            spawnPuff(pt, intensity, carVelocity);
          }
        }
      } else {
        spawnAccumulator = 0;
      }

      for (const p of particles) {
        if (!p.active) continue;
        p.age += safeDt;
        if (p.age >= p.maxAge) {
          p.active = false;
          p.sprite.visible = false;
          p.material.opacity = 0;
          continue;
        }
        const t = p.age / p.maxAge;
        const easeOut = 1 - Math.pow(1 - t, 2);
        p.sprite.position.addScaledVector(p.velocity, safeDt);
        // Gentle air drag slows puff expansion sideways while letting it rise softly
        p.velocity.multiplyScalar(Math.max(0, 1 - 1.8 * safeDt));
        p.velocity.y += 0.25 * safeDt;
        const scale = p.startScale + (p.endScale - p.startScale) * easeOut;
        p.sprite.scale.setScalar(scale);
        // Quick fade-in, soft lingering fade-out
        const fadeIn = Math.min(1, t / 0.14);
        const fadeOut = Math.pow(1 - t, 1.35);
        p.material.opacity = p.baseOpacity * fadeIn * fadeOut;
      }
    },
    reset() {
      spawnAccumulator = 0;
      for (const p of particles) {
        p.active = false;
        p.sprite.visible = false;
        p.material.opacity = 0;
      }
    },
    dispose() {
      for (const p of particles) {
        group.remove(p.sprite);
        p.material.dispose();
      }
      texture.dispose();
    },
  };
}
