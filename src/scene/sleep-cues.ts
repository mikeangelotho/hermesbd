import * as THREE from 'three';
import type { Character } from './character.ts';

function createZzzTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 160;
  canvas.height = 56;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // Precision Braindance standby micro-reticle: hairline corner ticks + crisp monospace ZZZ
  ctx.strokeStyle = 'rgba(146, 198, 255, 0.68)';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(30, 16); ctx.lineTo(20, 16); ctx.lineTo(20, 40); ctx.lineTo(30, 40);
  ctx.moveTo(130, 16); ctx.lineTo(140, 16); ctx.lineTo(140, 40); ctx.lineTo(130, 40);
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '600 22px "Cascadia Code", Consolas, ui-monospace, monospace';
  ctx.shadowColor = 'rgba(72, 146, 255, 0.62)';
  ctx.shadowBlur = 7;
  ctx.fillStyle = '#c4e0ff';
  ctx.fillText('ZZZ', 80, 29);

  // Subtle BD horizontal scanline cut through the text only (never clipping outer brackets)
  ctx.shadowBlur = 0;
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = 'rgba(0, 0, 0, 0.24)';
  for (let y = 18; y < 40; y += 4) ctx.fillRect(36, y, 88, 1);
  ctx.globalCompositeOperation = 'source-over';

  const texture = new THREE.CanvasTexture(canvas);
  texture.name = 'sleep-zzz';
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  return texture;
}

/** Shared billboarded ZZZ standby telemetry pool for settled inactive agents. */
export function createSleepCues() {
  const group = new THREE.Group();
  group.name = 'sleep-cues';

  let geometry: THREE.PlaneGeometry | undefined;
  let texture: THREE.CanvasTexture | undefined;
  let material: THREE.MeshBasicMaterial | undefined;
  const pool: THREE.Mesh[] = [];
  const headPos = new THREE.Vector3();
  const camPos = new THREE.Vector3();

  function ensureShared() {
    if (!geometry) geometry = new THREE.PlaneGeometry(0.92, 0.32);
    if (!texture) texture = createZzzTexture();
    if (!material) {
      material = new THREE.MeshBasicMaterial({
        map: texture,
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
        depthTest: false,
        toneMapped: false,
        fog: false,
      });
    }
    return { geometry, material };
  }

  function acquire(index: number): THREE.Mesh {
    const existing = pool[index];
    if (existing) return existing;
    const shared = ensureShared();
    const mesh = new THREE.Mesh(shared.geometry, shared.material);
    mesh.name = 'sleep-zzz-cue';
    mesh.renderOrder = 9;
    mesh.frustumCulled = false;
    pool.push(mesh);
    group.add(mesh);
    return mesh;
  }

  function update(
    time: number,
    reduced: boolean,
    camera: THREE.Camera,
    characters: Iterable<Character>,
  ) {
    let used = 0;
    camera.getWorldPosition(camPos);
    const camDist = camPos.length();
    // Fade subtly when zoomed far out to campus overview so distant idle agents stay calm,
    // while keeping full clarity on room focus and close-up inspection.
    if (material) {
      const clarity = THREE.MathUtils.clamp(1.25 - (camDist - 42) / 58, 0.38, 0.84);
      material.opacity = clarity;
    }
    for (const c of characters) {
      const inactive =
        !c.path.length && (c.agent.state === 'idle' || c.agent.state === 'paused');
      if (!inactive) continue;
      const mesh = acquire(used++);
      c.head.getWorldPosition(headPos);
      const wave = reduced ? 0 : Math.sin(time * 1.65 + c.phase);
      const drift = reduced ? 0 : Math.cos(time * 0.95 + c.phase) * 0.03;
      const pulse = reduced ? 1 : 0.94 + 0.06 * Math.sin(time * 1.65 + c.phase);
      mesh.position.set(headPos.x + drift, headPos.y + 0.46 + wave * 0.075, headPos.z);
      mesh.quaternion.copy(camera.quaternion);
      mesh.scale.setScalar(pulse);
      mesh.visible = true;
    }
    for (let i = used; i < pool.length; i++) {
      pool[i].visible = false;
    }
    group.visible = used > 0;
    return used;
  }

  function dispose() {
    for (const mesh of pool) mesh.removeFromParent();
    pool.length = 0;
    group.removeFromParent();
    geometry?.dispose();
    material?.dispose();
    texture?.dispose();
    geometry = undefined;
    material = undefined;
    texture = undefined;
  }

  return { group, update, dispose };
}
