import * as THREE from 'three';
import type { SceneTape, TraceActor } from '../domain/trace.ts';
import type { Character } from './character.ts';
import type { CampusView } from './campus.ts';
import type { Assets } from './room.ts';

const WIDTH = 94,
  HEIGHT = 29,
  MAX_LABELS = 3;
const TOOL = 'Tool pulse',
  LINK = 'Link active',
  REASONING = 'Reasoning',
  RESEARCH = 'Context scan',
  DRAFTING = 'Drafting',
  OPS = 'Ops queue';

type CaptionText =
  | typeof TOOL
  | typeof LINK
  | typeof REASONING
  | typeof RESEARCH
  | typeof DRAFTING
  | typeof OPS;

/** This is a short illustration of a sample, not a claim about the timing or content of a tool call. */
export function inCueWindow(tape: SceneTape, atMs: number) {
  if (tape.sampleAtMs === undefined) return false; // Presence without a dated sample cannot date an event.
  const age = atMs - tape.sampleAtMs;
  return age >= 0 && age < 4800;
}

export function actorHasSceneCue(actor: TraceActor): boolean {
  if (actor.signal !== 'presence' && actor.signal !== 'tool') return false;
  if (actor.signal === 'tool' || actor.parentId !== undefined) return true;
  return (
    actor.activity === 'reasoning' ||
    actor.activity === 'research' ||
    actor.activity === 'synthesis' ||
    actor.activity === 'ops'
  );
}

function captionMaterial(assets: Assets, caption: CaptionText) {
  const pulse = caption === TOOL;
  const link = caption === LINK;
  const ink = pulse ? '#79efda' : link ? '#ccbdff' : '#86b6ff';
  const bg = pulse ? '#0a1d30' : link ? '#191a34' : '#091830';
  const border = pulse ? '#51a99f' : link ? '#9b8bc4' : '#3c6db8';
  const textFill = pulse ? '#e0fbf6' : link ? '#eee9ff' : '#e3eeff';

  const map = assets.texture(256, 80, ctx => {
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    // Chamfered precision BD instrument callout tag + targeting reticle dot
    ctx.fillStyle = ink;
    ctx.beginPath();
    ctx.arc(12, 74, 3.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(12, 74);
    ctx.lineTo(24, 57);
    ctx.lineTo(42, 57);
    ctx.strokeStyle = ink;
    ctx.lineWidth = 2.6;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(20, 5);
    ctx.lineTo(241, 5);
    ctx.lineTo(251, 15);
    ctx.lineTo(251, 50);
    ctx.lineTo(244, 57);
    ctx.lineTo(20, 57);
    ctx.closePath();
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = border;
    ctx.stroke();

    // Accent bar along left spine of tag
    ctx.fillStyle = ink;
    ctx.fillRect(20, 5, 4, 52);

    ctx.strokeStyle = ink;
    ctx.lineWidth = 3.8;
    ctx.beginPath();
    if (pulse) {
      ctx.moveTo(30, 33);
      ctx.lineTo(38, 33);
      ctx.lineTo(43, 19);
      ctx.lineTo(48, 42);
      ctx.lineTo(53, 29);
      ctx.lineTo(59, 29);
    } else if (link) {
      ctx.moveTo(30, 30);
      ctx.lineTo(38, 21);
      ctx.lineTo(46, 30);
      ctx.lineTo(38, 39);
      ctx.closePath();
      ctx.moveTo(44, 30);
      ctx.lineTo(52, 21);
      ctx.lineTo(60, 30);
      ctx.lineTo(52, 39);
      ctx.closePath();
    } else if (caption === REASONING) {
      ctx.moveTo(45, 17);
      ctx.lineTo(58, 30);
      ctx.lineTo(45, 43);
      ctx.lineTo(32, 30);
      ctx.closePath();
    } else if (caption === RESEARCH) {
      for (const y of [21, 30, 39]) {
        ctx.moveTo(31, y);
        ctx.lineTo(58, y);
      }
    } else if (caption === DRAFTING) {
      ctx.moveTo(33, 21);
      ctx.lineTo(44, 30);
      ctx.lineTo(33, 39);
      ctx.moveTo(47, 39);
      ctx.lineTo(59, 39);
    } else {
      ctx.rect(33, 20, 24, 20);
    }
    ctx.stroke();

    ctx.font = caption === RESEARCH ? '600 24px system-ui, sans-serif' : '600 28px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = textFill;
    ctx.fillText(caption, 69, 30);
  });
  map.name = caption;
  map.magFilter = THREE.LinearFilter;
  return new THREE.SpriteMaterial({
    map,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    toneMapped: false,
    fog: false,
  });
}

/** Lazily allocated only for observed cues. A fixed pool, not a DOM overlay or a texture per person. */
export function createTapeCues(assets: Assets) {
  const group = new THREE.Group();
  group.name = 'sample-annotations';
  group.visible = false;

  const materials = new Map<CaptionText, THREE.SpriteMaterial>();
  const getMaterial = (caption: CaptionText) => {
    let m = materials.get(caption);
    if (!m) {
      m = captionMaterial(assets, caption);
      materials.set(caption, m);
    }
    return m;
  };
  const tool = getMaterial(TOOL);
  getMaterial(LINK);

  const labels = Array.from({ length: MAX_LABELS }, () => {
    const sprite = new THREE.Sprite(tool);
    sprite.center.set(0.05, -0.12);
    sprite.renderOrder = 10;
    sprite.visible = false;
    group.add(sprite);
    return { sprite, screen: new THREE.Vector2() };
  });

  const world = new THREE.Vector3(),
    screen = new THREE.Vector3();
  const dashes = 8,
    ends = new THREE.BufferAttribute(new Float32Array(dashes * 2 * 3), 3).setUsage(
      THREE.DynamicDrawUsage,
    );
  const geometry = new THREE.BufferGeometry().setAttribute('position', ends);
  const stroke = new THREE.LineBasicMaterial({
    color: '#c3b6fb',
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
    toneMapped: false,
  });
  const wire = new THREE.LineSegments(geometry, stroke);
  wire.name = 'observed-link';
  wire.frustumCulled = false;
  wire.visible = false;
  group.add(wire);

  const from = new THREE.Vector3(),
    to = new THREE.Vector3();
  type Pair = readonly [Character, Character];
  type ActivityTag = { character: Character; caption: CaptionText };
  let tools: Character[] = [],
    pairs: Pair[] = [],
    activityTags: ActivityTag[] = [],
    used = 0;

  function join([child, parent]: Pair) {
    child.head.getWorldPosition(from);
    parent.head.getWorldPosition(to);
    from.y += 0.22;
    to.y += 0.22;
    const arch = Math.min(0.65, from.distanceTo(to) * 0.16);
    for (let i = 0; i < dashes * 2; i++) {
      const u = i === dashes * 2 - 1 ? 1 : (Math.floor(i / 2) + (i % 2) * 0.68) / dashes;
      world.lerpVectors(from, to, u);
      ends.setXYZ(i, world.x, world.y + 4 * u * (1 - u) * arch, world.z);
    }
    ends.needsUpdate = true;
    wire.visible = true;
  }

  function label(
    c: Character,
    material: THREE.SpriteMaterial,
    camera: THREE.PerspectiveCamera,
    width: number,
    height: number,
  ) {
    if (used === labels.length) return;
    c.head.getWorldPosition(world);
    world.y += 0.25;
    screen.copy(world).project(camera);
    const x = ((screen.x + 1) * width) / 2,
      y = ((1 - screen.y) * height) / 2;
    if (screen.z < -1 || screen.z > 1 || x < 5 || x > width - WIDTH || y < HEIGHT + 6 || y > height)
      return;
    for (let i = 0; i < used; i++) {
      if (Math.abs(x - labels[i].screen.x) < WIDTH && Math.abs(y - labels[i].screen.y) < HEIGHT)
        return;
    }
    const { sprite, screen: anchor } = labels[used++];
    anchor.set(x, y);
    const depth = -screen.copy(world).applyMatrix4(camera.matrixWorldInverse).z;
    const unit = (2 * depth) / (height * camera.projectionMatrix.elements[5]);
    sprite.material = material;
    sprite.position.copy(world);
    sprite.scale.set(WIDTH * unit, HEIGHT * unit, 1);
    sprite.visible = true;
  }

  return {
    group,
    bind(actors: readonly TraceActor[], figures: ReadonlyMap<string, Character>) {
      tools = [];
      pairs = [];
      activityTags = [];
      const seen = new Map<string, Character>();
      // Never use a name, activity string, counter value or unknown signal as a gesture or a caption.
      for (const a of actors) {
        const c = figures.get(a.id);
        if (!c || c.agent.state !== a.state || c.agent.team !== a.team) continue;
        if (a.signal !== 'presence' && a.signal !== 'tool') continue;
        if ((a.kind === 'session' || a.kind === 'subagent') && a.state === 'working') {
          seen.set(a.id, c);
          if (a.signal === 'tool') tools.push(c);
        }
      }
      tools.sort((a, b) => a.agent.id.localeCompare(b.agent.id));
      const paired = new Set<Character>();
      // At a busy hub one rig cannot face several partners at once. Prefer a stable direct edge.
      for (const a of actors.filter(a => a.parentId).sort((a, b) => a.id.localeCompare(b.id))) {
        const child = seen.get(a.id),
          parent = seen.get(a.parentId!);
        if (
          !child ||
          !parent ||
          child === parent ||
          child.agent.team !== parent.agent.team ||
          paired.has(child) ||
          paired.has(parent)
        )
          continue;
        paired.add(child);
        paired.add(parent);
        pairs.push([child, parent]);
      }

      for (const a of [...actors].sort((x, y) => x.id.localeCompare(y.id))) {
        if (a.signal !== 'presence' || !a.activity) continue;
        if (a.kind !== 'profile' && a.kind !== 'session' && a.kind !== 'subagent') continue;
        const c = figures.get(a.id);
        if (!c || paired.has(c) || c.agent.state !== a.state || c.agent.team !== a.team) continue;
        if (a.state === 'working') {
          if (a.activity === 'reasoning') activityTags.push({ character: c, caption: REASONING });
          else if (a.activity === 'research') activityTags.push({ character: c, caption: RESEARCH });
          else if (a.activity === 'synthesis') activityTags.push({ character: c, caption: DRAFTING });
          else if (a.activity === 'ops') activityTags.push({ character: c, caption: OPS });
        } else if ((a.state === 'waiting' || a.state === 'blocked') && a.activity === 'ops') {
          activityTags.push({ character: c, caption: OPS });
        }
      }
    },
    draw(
      active: boolean,
      atMs: number,
      reduced: boolean,
      camera: THREE.PerspectiveCamera,
      width: number,
      height: number,
      focus: CampusView,
    ) {
      used = 0;
      wire.visible = false;
      group.visible = active && (tools.length > 0 || pairs.length > 0 || activityTags.length > 0);
      if (!group.visible) return;
      camera.updateMatrixWorld();
      for (const c of tools) c.toolPose(atMs, reduced);
      for (const pair of pairs) {
        const [child, parent] = pair;
        child.acknowledge(parent);
        parent.acknowledge(child);
        if (!wire.visible && (focus === 'all' || focus === child.agent.team)) {
          join(pair);
          label(child, getMaterial(LINK), camera, width, height);
        }
      }
      for (const c of tools) {
        if (focus === 'all' || focus === c.agent.team) label(c, tool, camera, width, height);
      }
      for (const tag of activityTags) {
        if (focus === 'all' || focus === tag.character.agent.team) {
          label(tag.character, getMaterial(tag.caption), camera, width, height);
        }
      }
      for (let i = used; i < labels.length; i++) labels[i].sprite.visible = false;
    },
    dispose() {
      if (group.userData.disposed) return;
      group.userData.disposed = true;
      group.removeFromParent();
      group.clear();
      materials.forEach(m => m.dispose());
      materials.clear();
      stroke.dispose();
      geometry.dispose();
      tools = [];
      pairs = [];
      activityTags = [];
    },
  };
}
