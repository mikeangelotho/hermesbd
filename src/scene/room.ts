import * as THREE from 'three';
import { PALETTE as P } from './palette.ts';
import { hologramMaterial, type SurfaceRole } from './hologram.ts';
import type { GlassUniforms } from './spatial-glass.ts';
import type { Team } from '../domain/types.ts';
import { ZONE_STATION_SPECS, zoneFootprint, type StationSpec } from './layout.ts';
import { ROOM_REST } from './campus.ts';

/** Shared primitives and instanced static geometry keep the continuous cyber-hall cheap to draw. */
export class Assets {
  geometries = new Map<string, THREE.BufferGeometry>();
  materials = new Map<string, THREE.MeshLambertMaterial>();
  textures = new Set<THREE.Texture>();
  private disposed = false;
  private hologramTime = { value: 0 };
  readonly glass: GlassUniforms = {
    texture: { value: null },
    viewport: { value: new THREE.Vector2(1, 1) },
    ready: { value: 0 },
  };
  tickHolograms(time: number, reduced: boolean) {
    if (!reduced) this.hologramTime.value = time;
  }
  geometry(kind = 'box') {
    if (!this.geometries.has(kind)) {
      this.geometries.set(
        kind,
        kind === 'torso'
          ? new THREE.CylinderGeometry(0.5, 0.36, 1, 8)
          : kind === 'limb'
            ? new THREE.CylinderGeometry(0.5, 0.39, 1, 8)
            : kind === 'head'
              ? new THREE.SphereGeometry(0.5, 8, 6)
              : kind === 'hand'
                ? new THREE.IcosahedronGeometry(0.5, 0)
                : kind === 'octa'
                  ? new THREE.OctahedronGeometry(0.5, 0)
                  : kind === 'plane'
                    ? new THREE.PlaneGeometry(1, 1)
                    : kind === 'cylinder'
                      ? new THREE.CylinderGeometry(0.5, 0.5, 1, 8)
                      : kind === 'cone'
                        ? new THREE.ConeGeometry(0.5, 1, 6)
                        : kind === 'leaf'
                          ? new THREE.IcosahedronGeometry(0.5, 0)
                          : kind === 'sphere'
                            ? new THREE.SphereGeometry(0.5, 8, 6)
                            : new THREE.BoxGeometry(1, 1, 1),
      );
    }
    return this.geometries.get(kind)!;
  }
  material(color: string, kind = 'box', role: SurfaceRole = 'environment') {
    const key = `${role}:${color}:${kind}`;
    if (!this.materials.has(key)) {
      this.materials.set(key, hologramMaterial(color, kind, this.hologramTime, role, this.glass));
    }
    return this.materials.get(key)!;
  }
  mesh(
    color: string,
    size: number[],
    position: number[],
    kind = 'box',
    parent?: THREE.Object3D,
    role: SurfaceRole = 'environment',
  ) {
    const mesh = new THREE.Mesh(this.geometry(kind), this.material(color, kind, role));
    mesh.scale.set(size[0], size[1], size[2]);
    mesh.position.set(position[0], position[1], position[2]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent?.add(mesh);
    return mesh;
  }
  texture(width: number, height: number, paint: (ctx: CanvasRenderingContext2D) => void) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    paint(canvas.getContext('2d')!);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = THREE.LinearFilter;
    this.textures.add(texture);
    return texture;
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.geometries.forEach(g => g.dispose());
    this.materials.forEach(m => m.dispose());
    this.textures.forEach(t => t.dispose());
  }
}

interface StaticPart {
  color: string;
  kind: string;
  matrix: THREE.Matrix4;
}

export interface RoomModel {
  group: THREE.Group;
  screens: THREE.Mesh[];
  stations: readonly StationSpec[];
  screenOn: THREE.MeshLambertMaterial;
  screenOff: THREE.MeshLambertMaterial;
  dispose: () => void;
}

/** Builds one permanent open-plan architectural wing with its fixed multi-activity station catalog. */
export function createRoom(a: Assets, options: { team?: Team; count?: number } = {}): RoomModel {
  const team = options.team ?? 'studio';
  const zone = zoneFootprint(team);
  const { width, depth } = zone;
  const halfW = width / 2;
  const halfD = depth / 2;
  const stations = ZONE_STATION_SPECS[team];

  const group = new THREE.Group();
  group.name = `swarm-room-${team}`;
  group.userData = { team, restArea: ROOM_REST[team], stationCount: stations.length };

  const parts: StaticPart[] = [];
  const transform = new THREE.Object3D();

  const part = (color: string, size: number[], at: number[], kind = 'box', rotationY = 0) => {
    transform.position.set(at[0], at[1], at[2]);
    transform.scale.set(size[0], size[1], size[2]);
    transform.rotation.set(0, rotationY, 0);
    transform.updateMatrix();
    parts.push({ color, kind, matrix: transform.matrix.clone() });
  };

  const localPart = (
    ox: number,
    oz: number,
    yaw: number,
    color: string,
    size: number[],
    offset: [number, number, number],
    kind = 'box',
    extraYaw = 0,
  ) => {
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const wx = ox + offset[0] * c + offset[2] * s;
    const wz = oz - offset[0] * s + offset[2] * c;
    part(color, size, [wx, offset[1], wz], kind, yaw + extraYaw);
  };

  // Continuous translucent floor finish resting directly on the contact-deck datum (underside = -0.0045).
  part(P.floor, [width, 0.045, depth], [0, 0.018, 0]);

  // Open-plan cutaway perimeter: glazed rear/outer boundaries, wide-open inner corridor portals.
  const isRearWing = team === 'development' || team === 'science';
  const isWestWing = team === 'development' || team === 'studio';
  const isEastWing = team === 'science' || team === 'game';

  if (isRearWing) {
    part(P.metal, [width, 0.18, 0.13], [0, 0.12, -halfD + 0.08]);
    part(P.azure, [width * 0.74, 0.035, 0.045], [-width * 0.08, 3.22, -halfD + 0.12]);
    part(P.frame, [0.045, 3.2, 0.045], [-halfW + 0.08, 1.6, -halfD + 0.12]);
    part(P.frame, [0.045, 2.2, 0.045], [halfW - 0.08, 1.1, -halfD + 0.12]);
    const windowCount = Math.max(1, Math.floor(width / 3.4));
    for (let i = 0; i < windowCount; i++) {
      const wx = -halfW + 1.8 + i * 3.55;
      part(P.glass, [2.95, 1.48, 0.035], [wx, 2.26, -halfD + 0.18]);
      part(P.frame, [2.98, 0.025, 0.035], [wx, 3.01, -halfD + 0.2]);
    }
  } else {
    // Low open-plan rear threshold bands leaving sightlines and central spine portals unobstructed
    part(P.metal, [width * 0.34, 0.12, 0.11], [-width * 0.31, 0.08, -halfD + 0.08]);
    part(P.metal, [width * 0.34, 0.12, 0.11], [width * 0.31, 0.08, -halfD + 0.08]);
    part(P.azure, [width * 0.28, 0.024, 0.04], [-width * 0.31, 0.16, -halfD + 0.08]);
    part(P.azure, [width * 0.28, 0.024, 0.04], [width * 0.31, 0.16, -halfD + 0.08]);
  }

  if (isWestWing) {
    part(P.metal, [0.13, 0.36, depth * 0.68], [-halfW + 0.06, 0.19, -depth * 0.12]);
    part(P.azure, [0.025, 0.025, depth * 0.54], [-halfW + 0.06, 0.4, -depth * 0.14]);
    // Open portal threshold markers toward the Grand Central Spine (+X edge)
    part(P.frame, [0.06, 1.85, 0.06], [halfW - 0.06, 0.94, -halfD + 0.16]);
    part(P.azure, [0.035, 0.02, 2.2], [halfW - 0.04, 0.05, 0.35]);
  } else if (isEastWing) {
    part(P.metal, [0.13, 0.36, depth * 0.68], [halfW - 0.06, 0.19, -depth * 0.12]);
    part(P.azure, [0.025, 0.025, depth * 0.54], [halfW - 0.06, 0.4, -depth * 0.14]);
    // Open portal threshold markers toward the Grand Central Spine (-X edge)
    part(P.frame, [0.06, 1.85, 0.06], [-halfW + 0.06, 0.94, -halfD + 0.16]);
    part(P.azure, [0.035, 0.02, 2.2], [-halfW + 0.04, 0.05, 0.35]);
  } else {
    // General / Central Nexus: side boundary curbs + central crossing threshold strips
    part(P.metal, [0.12, 0.3, depth * 0.62], [-halfW + 0.06, 0.16, -0.3]);
    part(P.metal, [0.12, 0.3, depth * 0.62], [halfW - 0.06, 0.16, -0.3]);
    // Subtle Nexus bridge guide rails flanking the x = 0 Grand Central Spine (away from crossing sample points)
    part(P.frame, [0.045, 0.016, 15.2], [-1.72, 0.024, -12.6]);
    part(P.frame, [0.045, 0.016, 15.2], [1.72, 0.024, -12.6]);
  }

  // Front scan-edge floor accents
  part(P.azure, [width * 0.3, 0.025, 0.04], [-width * 0.31, 0.08, halfD - 0.08]);
  part(P.azure, [width * 0.24, 0.025, 0.04], [width * 0.33, 0.08, halfD - 0.08]);

  const screenOn = a.material(P.azure, 'plane', 'screen');
  if (!screenOn.map) {
    const texture = a.texture(128, 80, ctx => {
      ctx.fillStyle = P.screen;
      ctx.fillRect(0, 0, 128, 80);
      for (let i = 0; i < 9; i++) {
        ctx.fillStyle = i % 4 === 0 ? P.ice : P.azure;
        ctx.fillRect(9 + (i % 2) * 6, 10 + i * 7, 22 + ((i * 13) % 74), 1);
      }
    });
    screenOn.map = texture;
    screenOn.emissiveMap = texture;
  }
  const screenOff = a.material(P.metal, 'plane');
  const planeGeometry = a.geometry('plane');
  const screens: THREE.Mesh[] = [];

  const addLocalScreen = (
    ox: number,
    oz: number,
    yaw: number,
    w: number,
    h: number,
    offset: [number, number, number],
  ) => {
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const wx = ox + offset[0] * c + offset[2] * s;
    const wz = oz - offset[0] * s + offset[2] * c;
    const screen = new THREE.Mesh(planeGeometry, screenOff);
    screen.scale.set(w, h, 1);
    screen.position.set(wx, offset[1], wz);
    screen.rotation.set(0, yaw + Math.PI, 0);
    group.add(screen);
    screens.push(screen);
  };

  const builtHolotables = new Set<string>();

  for (const spec of stations) {
    const { lx, lz, rotation: yaw, kind } = spec;
    if (kind === 'desk') {
      localPart(lx, lz, yaw, P.glass, [1.9, 0.065, 1.12], [0, 1.065, 1.05]);
      for (const dx of [-0.79, 0.79]) {
        localPart(lx, lz, yaw, P.metal, [0.055, 1.03, 0.64], [dx, 0.515, 1.05]);
      }
      localPart(lx, lz, yaw, P.metal, [0.035, 0.3, 0.035], [0, 1.31, 1.31]);
      localPart(lx, lz, yaw, P.metal, [1.08, 0.65, 0.045], [0, 1.72, 1.35]);
      localPart(lx, lz, yaw, P.frame, [1.08, 0.025, 0.05], [0, 2.055, 1.35]);
      addLocalScreen(lx, lz, yaw, 0.98, 0.58, [0, 1.73, 1.318]);
      localPart(lx, lz, yaw, P.muted, [0.67, 0.018, 0.23], [0, 1.165, 0.75]);
      localPart(lx, lz, yaw, P.metal, [0.58, 0.09, 0.58], [0, 0.55, 0]);
      localPart(lx, lz, yaw, P.metal, [0.1, 0.5, 0.1], [0, 0.26, 0]);
    } else if (kind === 'rack') {
      // Upright Server / Fabrication / Diagnostics Terminal Rack
      localPart(lx, lz, yaw, P.furniture, [1.04, 2.02, 0.54], [0, 1.02, 0.98]);
      localPart(lx, lz, yaw, P.glass, [0.9, 0.68, 0.035], [0, 1.58, 0.69]);
      localPart(lx, lz, yaw, P.metal, [1.0, 0.055, 0.34], [0, 1.06, 0.62]);
      localPart(lx, lz, yaw, P.azure, [0.028, 1.52, 0.024], [-0.42, 1.06, 0.69]);
      localPart(lx, lz, yaw, P.azure, [0.48, 0.02, 0.024], [0.12, 0.66, 0.69]);
      addLocalScreen(lx, lz, yaw, 0.66, 0.44, [0.05, 1.58, 0.668]);
    } else if (kind === 'prism') {
      // Logic Prism / Holographic Analysis Plinth
      localPart(lx, lz, yaw, P.metal, [1.02, 0.76, 1.02], [0, 0.39, 0.96], 'cylinder');
      localPart(lx, lz, yaw, P.frame, [0.8, 0.05, 0.8], [0, 0.79, 0.96], 'cylinder');
      localPart(lx, lz, yaw, P.azure, [0.52, 0.52, 0.52], [0, 1.44, 0.96], 'hand');
      localPart(lx, lz, yaw, P.ice, [0.18, 0.38, 0.18], [0, 1.44, 0.96], 'octa');
      localPart(lx, lz, yaw, P.glass, [0.64, 0.36, 0.035], [0, 1.05, 0.58]);
      addLocalScreen(lx, lz, yaw, 0.56, 0.3, [0, 1.05, 0.558]);
    } else if (kind === 'archive') {
      // Memory Archive Stacks (translucent library monoliths + illuminated index bands)
      localPart(lx, lz, yaw, P.furniture, [0.64, 2.16, 0.44], [-0.38, 1.09, 1.04]);
      localPart(lx, lz, yaw, P.furniture, [0.64, 2.16, 0.44], [0.38, 1.09, 1.04]);
      localPart(lx, lz, yaw, P.glass, [0.16, 2.0, 0.4], [0, 1.05, 1.04]);
      for (const bandY of [0.76, 1.26, 1.76]) {
        localPart(lx, lz, yaw, P.azure, [1.34, 0.02, 0.024], [0, bandY, 0.8]);
      }
      localPart(lx, lz, yaw, P.metal, [0.66, 0.38, 0.04], [0, 1.34, 0.78]);
      addLocalScreen(lx, lz, yaw, 0.58, 0.32, [0, 1.34, 0.755]);
    } else if (kind === 'holotable') {
      // Circular Frosted-Glass Briefing Holotable shared by inward-facing spots
      const [hx, hz] = spec.holotableCenter ?? [lx, lz - 1.1];
      const key = `${hx.toFixed(2)},${hz.toFixed(2)}`;
      if (!builtHolotables.has(key)) {
        builtHolotables.add(key);
        part(P.metal, [0.76, 0.78, 0.76], [hx, 0.4, hz], 'cylinder');
        part(P.frame, [1.66, 0.055, 1.66], [hx, 0.82, hz], 'cylinder');
        part(P.glass, [1.54, 0.065, 1.54], [hx, 0.86, hz], 'cylinder');
        part(P.azure, [0.3, 0.44, 0.3], [hx, 1.13, hz], 'cone');
        part(P.ice, [0.26, 0.26, 0.26], [hx, 1.5, hz], 'octa');
      }
      localPart(lx, lz, yaw, P.metal, [0.46, 0.28, 0.03], [0, 1.02, 0.58]);
      addLocalScreen(lx, lz, yaw, 0.4, 0.22, [0, 1.02, 0.56]);
    } else if (kind === 'ops') {
      // Operations & Queue Relay Wall / Console
      localPart(lx, lz, yaw, P.metal, [1.32, 0.88, 0.46], [0, 0.45, 0.82]);
      localPart(lx, lz, yaw, P.glass, [1.38, 0.055, 0.54], [0, 0.92, 0.82]);
      localPart(lx, lz, yaw, P.furniture, [1.44, 0.86, 0.07], [0, 1.62, 1.02]);
      localPart(lx, lz, yaw, P.ice, [1.28, 0.026, 0.03], [0, 1.99, 0.98]);
      addLocalScreen(lx, lz, yaw, 1.28, 0.68, [0, 1.6, 0.978]);
    } else if (kind === 'couch') {
      // Reclined cyber-lounge alcove (all surfaces < 0.78m so floating shells >= 0.80m never clip)
      localPart(lx, lz, yaw, P.furniture, [1.1, 0.18, 0.94], [0, 0.25, -0.06]);
      localPart(lx, lz, yaw, P.cushion, [1.0, 0.18, 0.8], [0, 0.43, -0.02]);
      localPart(lx, lz, yaw, P.furniture, [1.1, 0.44, 0.16], [0, 0.53, -0.46]);
    } else if (kind === 'dock') {
      // Upright calibration / levitation dock (rear spine behind shell at dz = -0.52)
      localPart(lx, lz, yaw, P.metal, [0.9, 0.13, 0.9], [0, 0.13, 0], 'cylinder');
      localPart(lx, lz, yaw, P.azure, [0.62, 0.024, 0.62], [0, 0.21, 0], 'cylinder');
      localPart(lx, lz, yaw, P.furniture, [0.58, 1.44, 0.11], [0, 0.9, -0.52]);
      localPart(lx, lz, yaw, P.azure, [0.026, 0.88, 0.022], [-0.19, 0.96, -0.45]);
    } else if (kind === 'lookout') {
      // Perimeter observation rail overlooking the memory scan edge
      localPart(lx, lz, yaw, P.metal, [1.16, 0.04, 0.7], [0, 0.06, 0.18]);
      for (const dx of [-0.56, 0.56]) {
        localPart(lx, lz, yaw, P.frame, [0.045, 0.94, 0.045], [dx, 0.49, 0.68]);
      }
      localPart(lx, lz, yaw, P.azure, [1.22, 0.036, 0.05], [0, 0.97, 0.68]);
      localPart(lx, lz, yaw, P.glass, [1.06, 0.54, 0.028], [0, 0.55, 0.68]);
    }
  }

  // Distinct wing architectural accents along the rear datum
  if (team === 'development') {
    for (let i = 0; i < 2; i++) {
      const rx = -halfW + 1.15 + i * 0.85;
      part(P.furniture, [0.56, 1.65, 0.46], [rx, 0.86, -halfD + 0.68]);
      for (let k = 0; k < 4; k++) {
        part(P.azure, [0.34, 0.014, 0.016], [rx, 0.44 + k * 0.28, -halfD + 0.92]);
      }
    }
  } else if (team === 'studio') {
    for (let i = 0; i < 2; i++) {
      const sx = -halfW + 1.6 + i * 2.1;
      part(P.muted, [1.3, 1.25, 0.035], [sx, 1.52, -halfD + 0.55], 'box', i * 0.09 - 0.05);
      part(P.frame, [0.035, 1.55, 0.035], [sx, 0.8, -halfD + 0.55]);
    }
  } else if (team === 'game') {
    for (const dx of [halfW - 2.3, halfW - 1.05]) {
      part(P.furniture, [1.02, 1.76, 0.58], [dx, 0.9, -halfD + 0.62]);
      part(P.glass, [0.78, 0.52, 0.04], [dx, 1.52, -halfD + 0.94]);
    }
  } else if (team === 'science') {
    part(P.metal, [1.32, 0.78, 1.32], [0, 0.42, -halfD + 0.88], 'cylinder');
    part(P.azure, [0.62, 0.62, 0.62], [0, 1.28, -halfD + 0.88], 'hand');
  } else {
    part(P.frame, [1.5, 0.025, 0.025], [0, 2.35, -halfD + 0.22]);
    part(P.frame, [0.025, 1.35, 0.025], [0, 2.35, -halfD + 0.22]);
  }

  const batches = new Map<string, StaticPart[]>();
  for (const item of parts) {
    const key = `${item.kind}:${item.color}`;
    const batch = batches.get(key) ?? [];
    batch.push(item);
    batches.set(key, batch);
  }
  for (const items of batches.values()) {
    const mesh = new THREE.InstancedMesh(
      a.geometry(items[0].kind),
      a.material(items[0].color, items[0].kind),
      items.length,
    );
    items.forEach((item, i) => mesh.setMatrixAt(i, item.matrix));
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    group.add(mesh);
  }

  let disposed = false;
  return {
    group,
    screens,
    stations,
    screenOn,
    screenOff,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      group.removeFromParent();
      group.traverse(o => {
        if (o instanceof THREE.InstancedMesh) o.dispose();
      });
      group.clear();
    },
  };
}
