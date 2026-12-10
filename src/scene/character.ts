import * as THREE from 'three';
import type { ActivityKind, OfficeAgent, Team } from '../domain/types.ts';
import {
  agentColor,
  isRestStation,
  resolveAgentActivity,
  routeFor,
  routeFromCurrent,
  seatFor,
  type Point,
  type Seat,
} from './layout.ts';
import { Assets } from './room.ts';
import { PALETTE as P } from './palette.ts';
import { actorPhase } from './tape.ts';

// Keep the lowest fragment above .80m in resting poses so lounge cushions,
// calibration perches and observation platforms fit cleanly below the rig.
const INACTIVE_POSES = {
  studio: { name: 'lounge', height: 1.21, pitch: -0.42, forward: 0.02, hand: [0.36, -0.07, 0.36] },
  development: { name: 'docked', height: 1.17, pitch: 0, forward: 0, hand: [0.13, -0.07, 0.37] },
  game: { name: 'controller', height: 1.26, pitch: 0.24, forward: 0.07, hand: [0.09, -0.04, 0.46] },
  science: { name: 'meditative', height: 1.58, pitch: 0, forward: 0, hand: [0.36, -0.14, 0.32] },
  general: { name: 'resting', height: 1.2, pitch: 0.025, forward: 0, hand: [0.3, -0.12, 0.35] },
} as const satisfies Record<
  Team,
  {
    name: string;
    height: number;
    pitch: number;
    forward: number;
    hand: readonly [number, number, number];
  }
>;

/** Nine shared-primitive fragments: no armature, skin or grounded feet. */
export class Character {
  root = new THREE.Group();
  body = new THREE.Group();
  head = new THREE.Group();
  hands: THREE.Mesh[] = [];
  pick: THREE.Mesh;
  ring: THREE.Mesh;
  shadow: THREE.Mesh;
  seat: Seat;
  activity: ActivityKind;
  path: Point[] = [];
  phase: number;
  agent: OfficeAgent;
  private capacity: number;
  private readonly tapePhase: number;
  private disposed = false;
  private ringMaterial: THREE.MeshBasicMaterial;
  private shadowMaterial: THREE.MeshBasicMaterial;
  private fins: THREE.Mesh[] = [];
  private gazeYaw: number | null = null;
  private gazePitch: number | null = null;
  private gazePosition = new THREE.Vector3();
  private gazeCamera = new THREE.Vector3();

  constructor(
    a: Assets,
    agent: OfficeAgent,
    index: number,
    shadowTexture: THREE.Texture,
    capacity = 10,
    initialSeat?: Seat,
  ) {
    this.capacity = capacity;
    this.tapePhase = actorPhase(agent.id);
    this.agent = agent;
    this.activity = resolveAgentActivity(agent.id, agent.team, agent.state, agent.activityKind);
    this.seat =
      initialSeat ??
      seatFor(
        index,
        agent.activityKind !== undefined ? agent.activityKind : agent.state,
        this.capacity,
      );
    this.phase = index * 1.73;
    this.root.position.set(this.seat.x, 0, this.seat.z);
    this.root.rotation.y = this.seat.rotation;
    this.root.name = 'signal-being';
    this.body.name = 'signal-fragments';
    this.head.name = 'signal-lens';
    this.root.add(this.body);

    const part = (
      name: string,
      color: string,
      size: number[],
      at: number[],
      kind = 'box',
      parent: THREE.Object3D = this.body,
    ) => {
      const mesh = a.mesh(color, size, at, kind, parent, 'agent');
      mesh.name = name;
      return mesh;
    };

    const shell = part('signal-shell', agentColor(agent.id), [0.64, 0.64, 0.46], [0, 0, 0], 'cone');
    shell.rotation.z = Math.PI;
    part('signal-core', P.azure, [0.055, 0.2, 0.035], [0.065, 0.12, 0.21]).rotation.z = -0.17;
    this.head.position.set(0, 0.49, 0.025);
    this.body.add(this.head);
    part('lens-housing', P.metal, [0.38, 0.26, 0.24], [0, 0, 0], 'cylinder', this.head).rotation.x =
      Math.PI / 2;
    part(
      'signal-aperture',
      P.azure,
      [0.29, 0.024, 0.155],
      [0, 0, 0.143],
      'cylinder',
      this.head,
    ).rotation.x = Math.PI / 2;
    part('lens-highlight', P.ice, [0.065, 0.032, 0.012], [0.035, 0.012, 0.163], 'box', this.head);
    const left = part('signal-fin-left', P.frame, [0.095, 0.35, 0.15], [-0.35, 0.13, -0.05], 'cone');
    const right = part('signal-fin-right', P.frame, [0.085, 0.19, 0.12], [0.32, 0.015, -0.07], 'cone');
    left.rotation.z = -0.35;
    right.rotation.z = 0.45;
    this.fins.push(left, right);
    for (const [i, sign] of [-1, 1].entries()) {
      this.hands.push(
        part(
          `manipulator-${i ? 'right' : 'left'}`,
          P.azure,
          [0.13, 0.08, 0.17],
          [sign * 0.3, -0.12, 0.35],
          'hand',
        ),
      );
    }

    this.pick = new THREE.Mesh(
      new THREE.BoxGeometry(0.94, 2.25, 1.12),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    this.pick.position.set(0, 1.16, 0.15);
    this.pick.userData.agentId = agent.id;
    this.root.add(this.pick);

    this.ringMaterial = new THREE.MeshBasicMaterial({
      color: P.azure,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
    });
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.52, 0.59, 24), this.ringMaterial);
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.y = 0.125;
    this.ring.visible = false;
    this.root.add(this.ring);

    this.shadowMaterial = new THREE.MeshBasicMaterial({
      map: shadowTexture,
      transparent: true,
      opacity: 0.3,
      depthWrite: false,
    });
    this.shadow = new THREE.Mesh(new THREE.PlaneGeometry(1.25, 1.25), this.shadowMaterial);
    this.shadow.rotation.x = -Math.PI / 2;
    this.shadow.position.y = 0.12;
    this.root.add(this.shadow);

    this.root.traverse(o => {
      if (o instanceof THREE.Mesh) o.castShadow = false;
    });
    this.tick(0, 0, true);
  }

  isResting(): boolean {
    return isRestStation(this.seat.kind);
  }

  update(agent: OfficeAgent, index: number, reduced: boolean) {
    if (this.disposed) return;
    const next = seatFor(
      index,
      agent.activityKind !== undefined ? agent.activityKind : agent.state,
      this.capacity,
    );
    this.updateSeat(agent, next, reduced);
  }

  updateSeat(agent: OfficeAgent, next: Seat, reduced: boolean) {
    if (this.disposed) return;
    this.agent = agent;
    this.activity =
      next.zone !== undefined
        ? next.activity
        : resolveAgentActivity(agent.id, agent.team, agent.state, agent.activityKind);

    if (reduced) {
      this.seat = next;
      this.settleAtSeat();
      return;
    }

    const moved =
      Math.hypot(next.x - this.seat.x, next.z - this.seat.z) > 0.001 ||
      next.kind !== this.seat.kind;
    if (moved) {
      if (this.path.length > 0) {
        this.path = routeFromCurrent(
          { x: this.root.position.x, z: this.root.position.z },
          this.path[0],
          this.seat,
          next,
        );
      } else {
        this.path = routeFor(this.seat, next).slice(1);
      }
      this.seat = next;
    } else {
      this.seat = next;
      if (!this.path.length) this.root.rotation.y = this.seat.rotation;
    }
  }

  private settleAtSeat() {
    this.path = [];
    this.root.position.set(this.seat.x, 0, this.seat.z);
    this.root.rotation.y = this.seat.rotation;
  }

  /** Aim relative to this head's screen position; enabled for all off-duty rest stations when settled. */
  lookAtCursor(pointer: THREE.Vector2 | null, camera: THREE.Camera) {
    this.gazeYaw = this.gazePitch = null;
    if (
      this.disposed ||
      !pointer ||
      !isRestStation(this.seat.kind) ||
      this.path.length ||
      !Number.isFinite(pointer.x) ||
      !Number.isFinite(pointer.y)
    ) {
      return false;
    }
    camera.updateWorldMatrix(true, false);
    this.head.getWorldPosition(this.gazePosition).project(camera);
    camera.getWorldPosition(this.gazeCamera);
    this.root.worldToLocal(this.gazeCamera);
    if (!Number.isFinite(this.gazePosition.x) || !Number.isFinite(this.gazePosition.y)) return false;
    const facing = Math.atan2(this.gazeCamera.x, this.gazeCamera.z);
    this.gazeYaw = THREE.MathUtils.clamp(
      facing * 0.45 + (pointer.x - this.gazePosition.x) * 0.45,
      -0.75,
      0.75,
    );
    this.gazePitch = THREE.MathUtils.clamp(
      0.025 - (pointer.y - this.gazePosition.y) * 0.32,
      -0.32,
      0.32,
    );
    return true;
  }

  private applyActiveStationPose(phaseAngle: number, reduced: boolean, onTape: boolean) {
    const freeze = reduced || !['working', 'waiting', 'blocked'].includes(this.agent.state);
    const swing = freeze ? 0 : Math.sin(phaseAngle);
    const lift = freeze ? 0 : Math.cos(phaseAngle);
    const act = this.seat.kind === 'desk' && this.activity === 'synthesis' ? 'synthesis' : this.activity;

    if (act === 'tool' || this.seat.kind === 'rack') {
      this.body.position.set(-0.05, 1.38 + 0.03 * lift, 0.03);
      this.body.rotation.set(-0.09, 0.22 + 0.06 * swing, -0.1);
      this.head.rotation.set(0.04 + 0.04 * lift, -0.22 + 0.08 * swing, 0);
      this.fins[0].position.x = -0.35;
      this.fins[0].rotation.z = -0.48;
      this.fins[1].position.x = 0.34;
      this.fins[1].rotation.z = 0.84;
      this.hands[0].position.set(-0.26, 0.04, 0.6);
      this.hands[0].rotation.set(-0.2, 0.15, 0);
      this.hands[1].position.set(0.36, 0.28 + 0.1 * swing, 0.54);
      this.hands[1].rotation.set(-0.48, 0.22, -0.26);
      return;
    }

    if (act === 'reasoning' || this.seat.kind === 'prism') {
      this.body.position.set(0, 1.48 + 0.035 * lift, -0.03);
      this.body.rotation.set(-0.14 + 0.025 * swing, 0, 0);
      this.head.rotation.set(-0.21 + 0.04 * lift, 0.14 * swing, 0);
      this.fins[0].position.x = -0.38;
      this.fins[0].rotation.z = -0.78;
      this.fins[1].position.x = 0.36;
      this.fins[1].rotation.z = 0.82;
      this.hands[0].position.set(-0.35, 0.18 + 0.06 * swing, 0.48);
      this.hands[0].rotation.set(-0.3, 0.25, 0.34);
      this.hands[1].position.set(0.35, 0.18 - 0.06 * swing, 0.48);
      this.hands[1].rotation.set(-0.3, -0.25, -0.34);
      return;
    }

    if (act === 'research' || this.seat.kind === 'archive') {
      this.body.position.set(0, 1.36 + 0.025 * lift, 0.02);
      this.body.rotation.set(-0.06, 0.15 * swing, 0);
      this.head.rotation.set(-0.16 + 0.11 * lift, 0.3 * swing, 0);
      this.fins[0].position.x = -0.35;
      this.fins[0].rotation.z = -0.46;
      this.fins[1].position.x = 0.33;
      this.fins[1].rotation.z = 0.68;
      this.hands[0].position.set(-0.24, 0.02, 0.52);
      this.hands[0].rotation.set(-0.2, 0.2, 0);
      this.hands[1].position.set(0.3, 0.34 + 0.13 * lift, 0.58);
      this.hands[1].rotation.set(-0.55, -0.18, -0.22);
      return;
    }

    if (act === 'collab' || this.seat.kind === 'holotable') {
      this.body.position.set(0, 1.31 + 0.028 * lift, 0.03);
      this.body.rotation.set(0.06, 0.08 * swing, 0);
      this.head.rotation.set(-0.11, 0.15 * swing, 0);
      this.fins[0].position.x = -0.36;
      this.fins[0].rotation.z = -0.58;
      this.fins[1].position.x = 0.34;
      this.fins[1].rotation.z = 0.62;
      this.hands[0].position.set(-0.28, 0.12 + 0.08 * swing, 0.56);
      this.hands[0].rotation.set(-0.25, 0.3, 0.18);
      this.hands[1].position.set(0.28, 0.16 - 0.08 * swing, 0.56);
      this.hands[1].rotation.set(-0.25, -0.3, -0.18);
      return;
    }

    if (act === 'ops' || this.seat.kind === 'ops') {
      const alert =
        this.agent.state === 'waiting' || this.agent.state === 'blocked'
          ? 0.032 * lift
          : 0.015 * lift;
      this.body.position.set(0, 1.32 + (reduced ? 0 : alert), 0);
      this.body.rotation.set(-0.05, 0, 0);
      this.head.rotation.set(-0.08, onTape && !reduced ? 0.12 * swing : 0, 0);
      this.fins[0].position.x = -0.31;
      this.fins[0].rotation.z = -0.22;
      this.fins[1].position.x = 0.3;
      this.fins[1].rotation.z = 0.28;
      this.hands[0].position.set(-0.21, 0.06, 0.48);
      this.hands[0].rotation.set(-0.15, 0.12, 0);
      this.hands[1].position.set(0.21, 0.06, 0.48);
      this.hands[1].rotation.set(-0.15, -0.12, 0);
      return;
    }

    // Default 'synthesis' ('desk')
    if (onTape && !reduced) {
      this.body.position.set(0, 1.23 + 0.045 * lift, 0);
      this.body.rotation.set(0.09 + 0.045 * lift, 0, 0);
      this.head.rotation.set(-0.09 + 0.045 * lift, 0.18 * swing, 0);
      this.fins[0].position.x = -0.35;
      this.fins[0].rotation.z = -0.35;
      this.fins[1].position.x = 0.32;
      this.fins[1].rotation.z = 0.45;
      this.hands[0].position.set(-0.29, 0.08 + 0.13 * swing, 0.63 + 0.09 * lift);
      this.hands[0].rotation.set(0, 0, 0);
      this.hands[1].position.set(0.29, 0.08 - 0.13 * swing, 0.63 - 0.09 * lift);
      this.hands[1].rotation.set(0, 0, 0);
    } else {
      const working = this.agent.state === 'working';
      this.body.position.set(0, 1.23, 0);
      this.body.rotation.set(0, 0, 0);
      this.head.rotation.set(working ? -0.035 : 0, 0, 0);
      this.fins[0].position.x = -0.35;
      this.fins[0].rotation.z = -0.35;
      this.fins[1].position.x = 0.32;
      this.fins[1].rotation.z = 0.45;
      this.hands.forEach((hand, i) => {
        const sign = i ? 1 : -1;
        hand.position.set(
          sign * (working ? 0.19 : 0.3),
          working ? -0.01 + (reduced ? 0 : Math.sin(phaseAngle * (9 + i * 2)) * 0.008) : -0.12,
          working ? 0.75 : 0.35,
        );
        hand.rotation.set(0, 0, 0);
      });
    }
  }

  tick(time: number, dt: number, reduced: boolean) {
    if (this.disposed) return;
    if (reduced && this.path.length) this.settleAtSeat();
    let walking = this.path.length > 0;
    if (walking) {
      const next = this.path[0];
      const dx = next.x - this.root.position.x;
      const dz = next.z - this.root.position.z;
      const distance = Math.hypot(dx, dz);
      const step = dt * 3.1;
      if (distance <= step + 0.025) {
        this.root.position.x = next.x;
        this.root.position.z = next.z;
        this.path.shift();
        walking = this.path.length > 0;
      } else {
        this.root.position.x += (dx / distance) * step;
        this.root.position.z += (dz / distance) * step;
        this.root.rotation.y = Math.atan2(dx, dz);
      }
    }
    if (!walking) this.root.rotation.y = this.seat.rotation;
    const t = reduced ? 0 : time + this.phase;
    const inactive = !walking && isRestStation(this.seat.kind);
    const pose = INACTIVE_POSES[this.agent.team];
    this.root.userData.inactivePose = inactive ? pose.name : null;
    this.root.userData.activityPose = walking ? 'walking' : inactive ? pose.name : this.activity;

    if (walking) {
      this.body.position.set(0, 1.35 + (reduced ? 0 : Math.sin(t * 3) * 0.025), 0);
      this.body.rotation.set(0.08, 0, 0);
      this.head.rotation.set(0, 0, 0);
      this.fins[0].position.x = -0.35;
      this.fins[0].rotation.z = -0.35;
      this.fins[1].position.x = 0.32;
      this.fins[1].rotation.z = 0.45;
      this.hands.forEach((hand, i) => {
        hand.position.set((i ? 1 : -1) * 0.3, -0.12, 0.35);
        hand.rotation.set(0, 0, 0);
      });
    } else if (inactive) {
      const hover =
        !reduced && this.agent.state === 'idle'
          ? Math.sin(t * 1.5) * (this.agent.team === 'science' ? 0.024 : 0.012)
          : 0;
      this.body.position.set(0, pose.height + hover, pose.forward);
      this.body.rotation.set(pose.pitch, 0, 0);
      const docked = this.agent.team === 'development';
      const meditative = this.agent.team === 'science';
      this.fins[0].position.x = docked ? -0.24 : meditative ? -0.33 : -0.35;
      this.fins[1].position.x = docked ? 0.24 : 0.32;
      this.fins[0].rotation.z = docked ? -0.05 : meditative ? -0.65 : -0.35;
      this.fins[1].rotation.z = docked ? 0.06 : meditative ? 0.55 : 0.45;
      const restPitch = 0.025;
      if (reduced) {
        this.head.rotation.set(restPitch, 0, 0);
      } else {
        const seconds = Number.isFinite(dt) ? THREE.MathUtils.clamp(dt, 0, 0.1) : 0;
        this.head.rotation.y = THREE.MathUtils.damp(
          this.head.rotation.y,
          this.gazeYaw ?? 0,
          9,
          seconds,
        );
        this.head.rotation.x = THREE.MathUtils.damp(
          this.head.rotation.x,
          this.gazePitch ?? restPitch,
          9,
          seconds,
        );
        this.head.rotation.z = 0;
      }
      this.hands.forEach((hand, i) => {
        const sign = i ? 1 : -1;
        hand.position.set(sign * pose.hand[0], pose.hand[1], pose.hand[2]);
        hand.rotation.set(
          0,
          sign * (this.agent.team === 'game' ? -0.25 : 0.15),
          sign * (meditative ? 0.32 : 0),
        );
      });
    } else {
      this.applyActiveStationPose(t * 1.8, reduced, false);
    }

    this.shadowMaterial.opacity = this.agent.state === 'offline' ? 0.14 : 0.28;
  }

  /** Sample the actual rig from an observation. No travel, cursor gaze, easing or remembered pose. */
  poseAt(atMs: number, reduced: boolean) {
    if (this.disposed) return;
    this.tick(0, 0, true); // Settles any untaped route and establishes deterministic station silhouette.
    if (reduced) return;
    const mod = ((atMs % 2400) + 2400) % 2400;
    const beat = (mod / 2400) * Math.PI * 2 + this.tapePhase;
    const swing = Math.sin(beat);
    const lift = Math.cos(beat);
    if (isRestStation(this.seat.kind)) {
      if (this.agent.state === 'idle') this.body.position.y += 0.018 * lift;
      if (this.seat.kind === 'lookout') this.head.rotation.y = 0.18 * swing;
      return;
    }
    if (['working', 'waiting', 'blocked'].includes(this.agent.state)) {
      this.applyActiveStationPose(beat, false, true);
    }
  }

  /** Manipulators brace and lift away from their ordinary two-handed work pose. */
  toolPose(atMs: number, reduced: boolean) {
    const mod = ((atMs % 1600) + 1600) % 1600;
    const lift = reduced ? 0 : Math.sin((mod / 1600) * Math.PI * 2 + this.tapePhase);
    this.body.position.set(-0.11, 1.52 + 0.055 * lift, 0.04);
    this.body.rotation.set(-0.18, 0.44, -0.24);
    this.head.rotation.set(0.09, -0.44, 0);
    this.fins[1].rotation.z = 1.17;
    this.hands[0].position.set(-0.32, -0.1, 0.69);
    this.hands[1].position.set(0.52, 0.53 + 0.13 * lift, 0.44);
    this.hands[1].rotation.set(-0.7, 0.35, -0.42);
  }

  /** The mate is a verified figure from this very sample, not the nearest available neighbor. */
  acknowledge(mate: Character) {
    mate.root.getWorldPosition(this.gazePosition);
    this.root.worldToLocal(this.gazePosition);
    this.body.rotation.y = Math.atan2(this.gazePosition.x, this.gazePosition.z);
    this.head.rotation.set(-0.12, 0, 0);
    this.fins[0].rotation.z = -0.94;
    this.hands[0].position.set(-0.42, 0.39, 0.53);
    this.hands[0].rotation.set(-0.6, -0.28, 0.24);
  }

  select(selected: boolean) {
    if (!this.disposed) this.ring.visible = selected;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.path = [];
    this.gazeYaw = this.gazePitch = null;
    this.root.removeFromParent();
    this.pick.geometry.dispose();
    (this.pick.material as THREE.Material).dispose();
    this.ring.geometry.dispose();
    this.ringMaterial.dispose();
    this.shadow.geometry.dispose();
    this.shadowMaterial.dispose();
  }
}
