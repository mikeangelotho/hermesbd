import * as THREE from 'three';
import type { Character } from './character.ts';

function createZzzTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 48;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '700 28px system-ui, -apple-system, sans-serif';
  ctx.shadowColor = 'rgba(51, 102, 255, 0.75)';
  ctx.shadowBlur = 10;
  ctx.fillStyle = '#c4dcff';
  ctx.fillText('Zzz...', 64, 25);

  const texture = new THREE.CanvasTexture(canvas);
  texture.name = 'sleep-zzz';
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  return texture;
}

/** Shared billboarded Zzz... indicator pool for settled inactive agents. */
export function createSleepCues() {
  const group = new THREE.Group();
  group.name = 'sleep-cues';

  let geometry: THREE.PlaneGeometry | undefined;
  let texture: THREE.CanvasTexture | undefined;
  let material: THREE.MeshBasicMaterial | undefined;
  const pool: THREE.Mesh[] = [];
  const headPos = new THREE.Vector3();

  function ensureShared() {
    if (!geometry) geometry = new THREE.PlaneGeometry(0.95, 0.36);
    if (!texture) texture = createZzzTexture();
    if (!material) {
      material = new THREE.MeshBasicMaterial({
        map: texture,
        transparent: true,
        opacity: 0.92,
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
    for (const c of characters) {
      const inactive =
        !c.path.length && (c.agent.state === 'idle' || c.agent.state === 'paused');
      if (!inactive) continue;
      const mesh = acquire(used++);
      c.head.getWorldPosition(headPos);
      const wave = reduced ? 0 : Math.sin(time * 1.9 + c.phase);
      const drift = reduced ? 0 : Math.cos(time * 1.1 + c.phase) * 0.04;
      const pulse = reduced ? 1 : 0.9 + 0.1 * Math.sin(time * 1.9 + c.phase);
      mesh.position.set(headPos.x + drift, headPos.y + 0.48 + wave * 0.09, headPos.z);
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
