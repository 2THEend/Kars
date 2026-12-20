import * as THREE from 'three';

export interface GroundTextureSet {
  colorMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  dispose(): void;
}

/**
 * Generates deterministic seeded pseudo-random values for repeatable surface grain.
 */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Creates a tileable procedural concrete/tarmac texture set representing one 5x5m pad cell.
 */
export function createGroundTextures(
  repeatCount: number,
  maxAnisotropy: number,
): GroundTextureSet {
  const size = 512;
  const rand = mulberry32(20261220);

  // Albedo canvas (SRGBColorSpace)
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const colorCtx = colorCanvas.getContext('2d');

  // Roughness / bump canvas (linear NoColorSpace)
  const dataCanvas = document.createElement('canvas');
  dataCanvas.width = size;
  dataCanvas.height = size;
  const dataCtx = dataCanvas.getContext('2d');

  if (colorCtx && dataCtx) {
    // Base neutral cool-gray tarmac tone (calibrated for ACESFilmic daylight exposure)
    colorCtx.fillStyle = '#5e6670';
    colorCtx.fillRect(0, 0, size, size);

    // Base high roughness (~0.88) for non-glossy asphalt/concrete feel
    dataCtx.fillStyle = '#e2e2e2';
    dataCtx.fillRect(0, 0, size, size);

    // Fine aggregate speckle
    const imgColor = colorCtx.getImageData(0, 0, size, size);
    const imgData = dataCtx.getImageData(0, 0, size, size);
    const cd = imgColor.data;
    const dd = imgData.data;

    for (let i = 0; i < cd.length; i += 4) {
      const grain = (rand() - 0.5) * 16;
      const micro = rand() > 0.92 ? (rand() - 0.5) * 24 : 0;
      const delta = grain + micro;

      cd[i] = Math.max(0, Math.min(255, 94 + delta));
      cd[i + 1] = Math.max(0, Math.min(255, 102 + delta));
      cd[i + 2] = Math.max(0, Math.min(255, 112 + delta));
      cd[i + 3] = 255;

      const rough = Math.max(185, Math.min(250, 226 + grain * 1.4));
      dd[i] = rough;
      dd[i + 1] = rough;
      dd[i + 2] = rough;
      dd[i + 3] = 255;
    }

    colorCtx.putImageData(imgColor, 0, 0);
    dataCtx.putImageData(imgData, 0, 0);

    // Subtle 1m engineering expansion joints inside each 5m cell (5 subdivisions)
    const subStep = size / 5;
    colorCtx.strokeStyle = 'rgba(42, 48, 56, 0.28)';
    colorCtx.lineWidth = 1.5;
    for (let k = 1; k < 5; k++) {
      const p = k * subStep;
      colorCtx.beginPath();
      colorCtx.moveTo(p, 0);
      colorCtx.lineTo(p, size);
      colorCtx.moveTo(0, p);
      colorCtx.lineTo(size, p);
      colorCtx.stroke();
    }

    // Crisp outer perimeter seam defining each 5m proving-ground pad
    colorCtx.strokeStyle = 'rgba(30, 36, 44, 0.52)';
    colorCtx.lineWidth = 2.5;
    colorCtx.strokeRect(1, 1, size - 2, size - 2);
  }

  const anisotropy = Math.max(1, maxAnisotropy);

  const colorMap = new THREE.CanvasTexture(colorCanvas);
  colorMap.colorSpace = THREE.SRGBColorSpace;
  colorMap.wrapS = THREE.RepeatWrapping;
  colorMap.wrapT = THREE.RepeatWrapping;
  colorMap.repeat.set(repeatCount, repeatCount);
  colorMap.anisotropy = anisotropy;

  const roughnessMap = new THREE.CanvasTexture(dataCanvas);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(repeatCount, repeatCount);
  roughnessMap.anisotropy = anisotropy;

  const bumpMap = new THREE.CanvasTexture(dataCanvas);
  bumpMap.colorSpace = THREE.NoColorSpace;
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(repeatCount, repeatCount);
  bumpMap.anisotropy = anisotropy;

  return {
    colorMap,
    roughnessMap,
    bumpMap,
    dispose() {
      colorMap.dispose();
      roughnessMap.dispose();
      bumpMap.dispose();
    },
  };
}

/**
 * Generates a subtle radial horizon apron disc fade texture so the ground plane blends naturally.
 */
export function createOriginRingTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    const c = size / 2;
    ctx.clearRect(0, 0, size, size);

    // Outer technical calibration ring
    ctx.strokeStyle = 'rgba(241, 245, 249, 0.72)';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.arc(c, c, 96, 0, Math.PI * 2);
    ctx.stroke();

    // Inner dashed ring
    ctx.setLineDash([10, 8]);
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.9)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(c, c, 54, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Fine crosshair ticks
    ctx.strokeStyle = 'rgba(248, 250, 252, 0.8)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(c - 114, c);
    ctx.lineTo(c - 18, c);
    ctx.moveTo(c + 18, c);
    ctx.lineTo(c + 114, c);
    ctx.moveTo(c, c - 114);
    ctx.lineTo(c, c - 18);
    ctx.moveTo(c, c + 18);
    ctx.lineTo(c, c + 114);
    ctx.stroke();

    // Small center datum dot
    ctx.fillStyle = '#f59e0b';
    ctx.beginPath();
    ctx.arc(c, c, 5, 0, Math.PI * 2);
    ctx.fill();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
