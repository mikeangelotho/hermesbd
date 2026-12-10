import * as THREE from 'three';
import type { CampusRoom } from './campus.ts';
import { interiorSurface, type InteriorLighting } from './interior-surface.ts';

type Footprint = Pick<CampusRoom, 'x' | 'z' | 'width' | 'depth'>;
type Point = [number, number, number];
type Section = { z: number; left: number; right: number };
// The room's thin translucent finish sits directly on this structural datum.
const DECK = -0.0045;

function floorSections(rooms: readonly Footprint[]): Section[] {
  const rows = new Map<number, { left: number; right: number; depth: number }>();
  for (const { x, z, width, depth } of rooms) {
    const row = rows.get(z) ?? { left: Infinity, right: -Infinity, depth: 0 };
    row.left = Math.min(row.left, x - width / 2 - 1.65);
    row.right = Math.max(row.right, x + width / 2 + 1.15);
    row.depth = Math.max(row.depth, depth);
    rows.set(z, row);
  }
  const sections: Section[] = [];
  for (const [z, { left, right, depth }] of [...rows].sort(([a], [b]) => a - b)) {
    sections.push({ z: z - depth / 2, left, right }, { z: z + depth / 2, left, right });
  }
  if (sections.length) {
    const back = sections[0];
    const front = sections[sections.length - 1];
    sections.unshift({ ...back, z: back.z - 2.35 });
    sections.push(
      { ...front, z: front.z + 0.35 },
      { z: front.z + 1.05, left: front.left + 0.75, right: front.right - 0.5 },
    );
  }
  return sections;
}

/** Small fixed meshes in world coordinates; no room-sized textures or per-frame rebuild. */
class SurfaceBatch {
  positions: number[] = [];
  colors: number[] = [];
  private tint = new THREE.Color();
  quad(a: Point, b: Point, c: Point, d: Point, ink: string, shade = 1) {
    this.tint.set(ink).multiplyScalar(shade);
    for (const p of [a, b, c, a, c, d]) {
      this.positions.push(...p);
      this.colors.push(this.tint.r, this.tint.g, this.tint.b);
    }
  }
  box(x: number, y: number, z: number, w: number, h: number, d: number, ink: string) {
    const l = x - w / 2,
      r = x + w / 2,
      b = y - h / 2,
      t = y + h / 2,
      n = z - d / 2,
      f = z + d / 2;
    this.quad([l, t, n], [l, t, f], [r, t, f], [r, t, n], ink, 1.16);
    this.quad([l, b, f], [r, b, f], [r, t, f], [l, t, f], ink);
    this.quad([r, b, n], [l, b, n], [l, t, n], [r, t, n], ink, 0.6);
    this.quad([r, b, f], [r, b, n], [r, t, n], [r, t, f], ink, 0.79);
    this.quad([l, b, n], [l, b, f], [l, t, f], [l, t, n], ink, 0.66);
    this.quad([l, b, n], [r, b, n], [r, b, f], [l, b, f], ink, 0.48);
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}

function buildDeck(sections: Section[]) {
  const batch = new SurfaceBatch(),
    bottom = DECK - 0.46;
  const floor = '#34444a',
    edge = '#232d37',
    apron = '#2c373e',
    low = DECK - 0.27;
  const reach = (i: number) => 0.92 + ((i * 7) % 5) * 0.2;
  for (let i = 1; i < sections.length; i++) {
    const a = sections[i - 1],
      b = sections[i];
    const al: Point = [a.left, DECK, a.z],
      ar: Point = [a.right, DECK, a.z],
      bl: Point = [b.left, DECK, b.z],
      br: Point = [b.right, DECK, b.z];
    batch.quad(al, bl, br, ar, floor);
    batch.quad(al, [a.left, bottom, a.z], [b.left, bottom, b.z], bl, edge);
    batch.quad(br, [b.right, bottom, b.z], [a.right, bottom, a.z], ar, edge);
    // Fragments of the substrate continue below the cut; the outer scan dissolves
    // there, not under the inhabited zones or in their connecting corridors.
    batch.quad(
      [a.left - reach(i - 1), low, a.z],
      [b.left - reach(i), low, b.z],
      [b.left, low, b.z],
      [a.left, low, a.z],
      apron,
    );
    batch.quad(
      [a.right, low, a.z],
      [b.right, low, b.z],
      [b.right + reach(i + 1), low, b.z],
      [a.right + reach(i), low, a.z],
      apron,
    );
    if (i === 1) batch.quad(ar, [a.right, bottom, a.z], [a.left, bottom, a.z], al, edge);
    if (i === sections.length - 1) {
      batch.quad(bl, [b.left, bottom, b.z], [b.right, bottom, b.z], br, edge);
      batch.quad(
        [b.left, low, b.z],
        [b.left + 0.55, low, b.z + 1.15],
        [b.right - 0.55, low, b.z + 1.15],
        [b.right, low, b.z],
        apron,
      );
    }
  }
  const geometry = batch.geometry(),
    p = geometry.getAttribute('position'),
    clearance: number[] = [];
  const byZ = new Map(sections.map(s => [Math.fround(s.z), s]));
  for (let i = 0; i < p.count; i++) {
    const section = byZ.get(p.getZ(i)) ?? sections[sections.length - 1];
    clearance.push(p.getX(i) - section.left, section.right - p.getX(i));
  }
  geometry.setAttribute('aSideDistance', new THREE.Float32BufferAttribute(clearance, 2));
  return geometry;
}

// A stamped, stationary extraction grille. A few face strips give it a real
// silhouette at room scale without another primitive, material or moving part.
function extractor(bay: SurfaceBatch, x: number, y: number, z: number) {
  const point = (r: number, a: number, offset = 0): Point => [
    x + offset,
    y + r * Math.cos(a),
    z + r * Math.sin(a),
  ];
  for (let i = 0; i < 12; i++) {
    const a = (i * Math.PI) / 6,
      b = ((i + 1) * Math.PI) / 6;
    bay.quad(
      point(0.52, a),
      point(0.52, b),
      point(0.42, b),
      point(0.42, a),
      i < 6 ? '#51616a' : '#384850',
    );
    if (i % 2 === 0)
      bay.quad(
        point(0.4, a, 0.012),
        point(0.4, a + 0.54, 0.012),
        point(0.1, a + 1.0, 0.012),
        point(0.1, a + 0.38, 0.012),
        '#3b4c55',
      );
  }
}

function accessCover(bay: SurfaceBatch, x: number, z: number, w: number, d: number) {
  const y = 0.019,
    l = x - w / 2,
    r = x + w / 2,
    b = z - d / 2,
    f = z + d / 2,
    cut = 0.11;
  bay.quad([l + cut, y, b], [l, y, b + cut], [r, y, b + cut], [r - cut, y, b], '#465358');
  bay.quad([l, y, b + cut], [l, y, f - cut], [r, y, f - cut], [r, y, b + cut], '#344249');
  bay.quad([l, y, f - cut], [l + cut, y, f], [r - cut, y, f], [r, y, f - cut], '#29363b');
  for (const xx of [l + 0.16, r - 0.16])
    for (const zz of [b + 0.14, f - 0.14])
      bay.quad(
        [xx - 0.045, 0.035, zz - 0.025],
        [xx - 0.045, 0.035, zz + 0.025],
        [xx + 0.045, 0.035, zz + 0.025],
        [xx + 0.045, 0.035, zz - 0.025],
        '#66716f',
      );
  bay.box(x, 0.027, z, w * 0.34, 0.018, 0.105, '#202e34');
}

// The high masonry and services belong to the two far faces of the cutaway.
// Elsewhere, only low kickplates flanking open corridor portals sit under the glass.
function buildServices(sections: Section[], rooms: readonly Footprint[], lights: InteriorLighting) {
  const bay = new SurfaceBatch();
  if (!sections.length) return bay.geometry();
  const back = sections[0],
    left = back.left + 0.32,
    right = back.right - 0.34,
    length = right - left,
    z = back.z + 0.39;
  const cement = '#374349',
    steel = '#49575d',
    jamb = '#536067',
    recess = '#222c31',
    graphite = '#28363d';
  const box = bay.box.bind(bay);

  box((left + right) / 2, 0.17, z + 0.07, length, 0.35, 0.68, graphite);
  const stops = [0, 0.18, 0.51, 0.7, 0.94, 1],
    heights = [3.05, 3.65, 2.64, 3.24, 1.94];
  for (let i = 0; i < heights.length; i++) {
    const x = left + (length * (stops[i] + stops[i + 1])) / 2,
      w = length * (stops[i + 1] - stops[i]),
      h = heights[i];
    box(x, h / 2, z, w - 0.035, h, 0.4, i % 2 ? cement : graphite);
    box(x, h - 0.055, z + 0.02, w - 0.055, 0.12, 0.49, steel);
    if (i < heights.length - 1) box(x - w / 2 + 0.14, h * 0.48, z + 0.17, 0.22, h * 0.96, 0.28, steel);
  }
  // Inset goods hatch: thick lintel, shutter, raised jambs and a threshold.
  const hatch = left + length * 0.36,
    hw = Math.min(4.65, length * 0.25);
  box(hatch, 1.44, z + 0.245, hw + 0.43, 2.88, 0.18, recess);
  box(hatch, 1.38, z + 0.34, hw, 2.55, 0.08, '#3b484b');
  for (let j = 0; j < 6; j++) box(hatch, 0.38 + j * 0.385, z + 0.39, hw - 0.1, 0.055, 0.055, graphite);
  for (const s of [-1, 1]) box(hatch + s * (hw / 2 + 0.14), 1.45, z + 0.37, 0.18, 2.9, 0.38, jamb);
  box(hatch, 2.95, z + 0.38, hw + 0.6, 0.22, 0.52, steel);
  box(hatch, 0.082, z + 0.64, hw + 0.62, 0.17, 0.92, steel);
  const tube = Math.min(2.55, hw * 0.7);
  lights.hatch.set(hatch, 3.09, z + 0.69);
  box(hatch, 3.17, z + 0.47, tube + 0.32, 0.24, 0.47, graphite);
  box(hatch, 3.09, z + 0.69, tube, 0.115, 0.15, '#ac8454');
  for (const s of [-1, 1]) box(hatch + s * tube * 0.34, 3.09, z + 0.73, 0.055, 0.15, 0.15, steel);

  // Upper cable tray turns down into a louvred heat exchanger.
  const plant = left + length * 0.79,
    pw = Math.min(3.9, length * 0.19);
  box(plant, 1.22, z + 0.38, pw + 0.32, 2.44, 0.62, steel);
  box(plant, 1.31, z + 0.71, pw - 0.12, 1.72, 0.13, recess);
  for (let i = 0; i < 5; i++) box(plant, 0.66 + i * 0.3, z + 0.81, pw - 0.33, 0.11, 0.17, steel);
  const start = left + length * 0.51,
    end = plant - pw * 0.42;
  for (const y of [2.21, 2.48]) {
    box((start + end) / 2, y, z + 0.31, end - start, 0.1, 0.17, jamb);
    box(end, y - 0.25, z + 0.31, 0.12, 0.59, 0.17, jamb);
  }
  // Grounded west side return stepping down from cable gallery to sill.
  const side = back.left + 0.37,
    run = Math.min(14.2, sections[2].z - back.z - 0.42);
  for (const [a, b, h] of [
    [0, 0.41, 3.18],
    [0.41, 0.72, 2.32],
    [0.72, 1, 1.22],
  ]) {
    const mid = z + ((a + b) * run) / 2,
      d = (b - a) * run;
    box(side, h / 2, mid, 0.43, h, d - 0.035, cement);
    box(side + 0.04, h - 0.045, mid, 0.54, 0.11, d - 0.05, steel);
  }
  for (const y of [0.51, 0.77]) box(side + 0.25, y, z + run * 0.46, 0.17, 0.11, run * 0.85, jamb);
  box(side + 0.29, 1.36, z + run * 0.3, 0.48, 2.72, 1.77, graphite);
  box(side + 0.54, 1.44, z + run * 0.3, 0.06, 1.9, 1.38, steel);
  box(side + 0.59, 2.05, z + run * 0.3, 0.055, 0.07, 0.7, '#567f89');
  box(side + 0.59, 1.26, z + run * 0.3, 0.065, 1.17, 1.15, recess);
  extractor(bay, side + 0.64, 1.26, z + run * 0.3);

  const rearMinZ = Math.min(...rooms.map(r => r.z - r.depth / 2));
  for (const room of rooms) {
    const rz = room.z - room.depth / 2 - 0.12,
      w = room.width;
    const isRear = Math.abs(room.z - room.depth / 2 - rearMinZ) < 0.05;
    // Leave wide central/corridor portals open on interior thresholds while flanking outer bays.
    const spans: readonly [number, number][] = isRear
      ? [
          [-0.49, -0.18],
          [-0.14, 0.48],
        ]
      : [
          [-0.44, -0.2],
          [0.2, 0.44],
        ];
    for (const [lo, hi] of spans) {
      const x = room.x + (w * (lo + hi)) / 2,
        span = w * (hi - lo);
      box(x, 0.28, rz, span, 0.56, 0.28, graphite);
      box(x, 0.57, rz, span, 0.06, 0.32, steel);
    }
  }
  // A low relay at the front threshold gives the foreground a second, smaller amber practical.
  const front = rooms.reduce((a, b) => (a.z + a.depth / 2 >= b.z + b.depth / 2 ? a : b));
  const px = front.x - front.width / 2 + 0.55,
    pz = front.z - front.depth / 2 + 0.08;
  lights.relay.set(px, 1.17, pz + 0.38);
  lights.trench.set(front.x, front.z - front.depth / 2 - 0.4);
  box(px, 0.66, pz, 1.12, 1.32, 0.64, graphite);
  box(px, 1.33, pz, 1.2, 0.12, 0.69, steel);
  box(px, 0.94, pz + 0.34, 0.92, 0.56, 0.11, recess);
  box(px, 1.17, pz + 0.38, 0.77, 0.12, 0.12, '#a78054');
  box(px, 0.17, pz + 0.06, 1.28, 0.32, 0.84, steel);
  const rows = [...new Set(rooms.map(r => r.z))].sort((a, b) => a - b);
  if (rows.length >= 3) accessCover(bay, front.x + 2.4, (rows.at(-2)! + rows.at(-3)!) / 2, 2.12, 1.12);
  accessCover(bay, front.x + front.width * 0.23, front.z + front.depth * 0.32, 1.34, 1.48);
  return bay.geometry();
}

export function createCampusInterior(rooms: readonly Footprint[]) {
  const group = new THREE.Group();
  group.name = 'inhabited-campus';
  const sections = floorSections(rooms),
    deck = buildDeck(sections);
  const lights: InteriorLighting = {
    hatch: new THREE.Vector3(0, -100, 0),
    relay: new THREE.Vector3(0, -100, 0),
    depth: new THREE.Vector2(sections[0]?.z ?? 0, sections.at(-1)?.z ?? 0),
    trench: new THREE.Vector2(),
  };
  const services = buildServices(sections, rooms, lights);
  const floor = new THREE.Mesh(deck, interiorSurface(lights, true));
  floor.name = 'contact-deck';
  group.add(floor);
  const shell = new THREE.Mesh(services, interiorSurface(lights, false));
  shell.name = 'service-shell';
  group.add(shell);
  let disposed = false;
  return {
    group,
    dispose() {
      if (disposed) return;
      disposed = true;
      group.removeFromParent();
      group.clear();
      deck.dispose();
      services.dispose();
      floor.material.dispose();
      shell.material.dispose();
    },
  };
}
