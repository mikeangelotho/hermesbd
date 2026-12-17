import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { OfficeAgent, Team } from '../domain/types.ts';
import type { SceneTape } from '../domain/trace.ts';
import { cursorAt, scanSeconds } from './tape.ts';
import { actorHasSceneCue, createTapeCues, inCueWindow } from './tape-cues.ts';
import { Assets, createRoom, type RoomModel } from './room.ts';
import { Character } from './character.ts';
import { type CampusStation } from './layout.ts';
import { createCourtyard } from './courtyard.ts';
import { createCampusInterior } from './campus-interior.ts';
import { pixelRatioFor } from './camera.ts';
import { planCampus, boundsFor, pickRandomCampusStation, ROOM_TITLES, type CampusView } from './campus.ts';
import { campusCamera } from './campus-camera.ts';
import { PALETTE as P } from './palette.ts';
import { createMemoryField } from './memory-field.ts';
import { createFiberField } from './fibers.ts';
import { createSpatialGlass } from './spatial-glass.ts';
import { createDataTrails, type TrailSubject } from './data-trails.ts';
import { createSleepCues } from './sleep-cues.ts';

export type RosterSource = 'office' | 'recording';
export interface OfficeEngine {
  update(agents: OfficeAgent[], source?: RosterSource): void;
  setTape(tape: SceneTape | undefined): void;
  focus(view: CampusView): void;
  select(id: string | null): void;
  setNight(value: boolean): void;
  setMotion(value: boolean): void;
  zoom(direction: number): void;
  reset(): void;
  dispose(): void;
}
export interface RoomProjection {
  id: string;
  team: Team;
  title: string;
  total: number;
  working: number;
  x: number;
  y: number;
  visible: boolean;
}

export function createOffice(
  canvas: HTMLCanvasElement,
  options: {
    onSelect: (id: string | null) => void;
    onError: (message: string) => void;
    interactive: boolean;
    onRooms?: (rooms: RoomProjection[]) => void;
  },
): OfficeEngine {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    powerPreference: 'low-power',
  });
  renderer.info.autoReset = false;
  renderer.setClearColor(0, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(P.void);
  scene.fog = new THREE.Fog(P.void, 70, 180);

  const camera = new THREE.PerspectiveCamera(34, 16 / 9, 0.1, 2000);
  const initialPosition = new THREE.Vector3(32, 55, 65);
  const target = new THREE.Vector3(0, 1.2, 4.3);
  camera.position.copy(initialPosition);
  camera.lookAt(target);

  const controls = new OrbitControls(camera, canvas);
  controls.target.copy(target);
  controls.enablePan = false;
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;
  controls.minPolarAngle = 0.55;
  controls.maxPolarAngle = 1.32;
  const angle = Math.atan2(32, 65);
  controls.minAzimuthAngle = angle - 1.1;
  controls.maxAzimuthAngle = angle + 1.1;
  controls.minZoom = 0.7;
  controls.maxZoom = 2.4;
  controls.minDistance = 8;
  controls.maxDistance = 250;
  controls.zoomSpeed = 0.65;
  controls.enabled = options.interactive;
  controls.update();

  const ambient = new THREE.HemisphereLight(P.ice, P.metal, 0.78);
  scene.add(ambient);
  const sun = new THREE.DirectionalLight(P.azure, 1.05);
  sun.position.set(-1, 11, 1);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1536, 1536);
  sun.shadow.camera.left = -12;
  sun.shadow.camera.right = 12;
  sun.shadow.camera.top = 10;
  sun.shadow.camera.bottom = -10;
  sun.shadow.camera.near = 0.1;
  sun.shadow.camera.far = 35;
  sun.shadow.normalBias = 0.045;
  sun.shadow.bias = -0.00025;
  sun.shadow.radius = 3;
  scene.add(sun);

  // Build the continuous 5-zone architectural environment ONCE at startup.
  const a = new Assets();
  let plan = planCampus([]);
  let focused: CampusView = 'all';
  const rooms = new Map<string, RoomModel>();
  for (const spec of plan.rooms) {
    const room = createRoom(a, { team: spec.team });
    room.group.position.set(spec.x, 0, spec.z);
    rooms.set(spec.id, room);
    scene.add(room.group);
  }
  const interior = createCampusInterior(plan.rooms);
  scene.add(interior.group);

  const staticBounds = plan.bounds;
  const courtyard = createCourtyard(a, {
    width: staticBounds.maxX - staticBounds.minX,
    depth: staticBounds.maxZ - staticBounds.minZ,
  });
  courtyard.group.position.set(
    (staticBounds.minX + staticBounds.maxX) / 2,
    0,
    (staticBounds.minZ + staticBounds.maxZ) / 2,
  );
  scene.add(courtyard.group);

  const memory = createMemoryField([...rooms.values()].map(r => r.group), 28000);
  scene.add(memory.group);

  const fibers = createFiberField();
  scene.add(fibers.group);

  const charactersGroup = new THREE.Group();
  charactersGroup.name = 'campus-agents';
  scene.add(charactersGroup);

  const glassSources = () =>
    [...rooms.values()]
      .map(r => r.group)
      .concat([charactersGroup, courtyard.group, memory.group, interior.group]);
  const glass = createSpatialGlass(renderer, camera, glassSources(), a.glass);

  const trails = createDataTrails(128);
  scene.add(trails.points);
  const sleepCues = createSleepCues();
  scene.add(sleepCues.group);
  let trailSubjects: TrailSubject[] = [];
  const towardCamera = new THREE.Vector3();

  const shadowTexture = a.texture(64, 64, ctx => {
    const gradient = ctx.createRadialGradient(32, 32, 2, 32, 32, 32);
    gradient.addColorStop(0, 'rgba(0,3,15,.85)');
    gradient.addColorStop(1, 'rgba(0,3,15,0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 64, 64);
  });

  const characters = new Map<string, Character>();
  let characterSignature = '';
  let selected: string | null = null,
    disposed = false,
    motion = true,
    intersecting = true,
    dirty = true;
  const media = window.matchMedia('(prefers-reduced-motion: reduce)');
  const reduced = () => media.matches || !motion;
  const desiredPosition = new THREE.Vector3(),
    desiredTarget = new THREE.Vector3(),
    prevCameraPos = new THREE.Vector3(),
    prevCameraQuat = new THREE.Quaternion(),
    prevCameraMatrix = new THREE.Matrix4(),
    prevCameraMatrixWorld = new THREE.Matrix4();
  interface RoamEntry {
    station: CampusStation;
    active: boolean;
    preferredActivity?: OfficeAgent['activityKind'];
    nextAt: number;
  }
  const roamAssignments = new Map<string, RoamEntry>();
  const isActiveState = (state: OfficeAgent['state']) =>
    state === 'working' || state === 'waiting' || state === 'blocked';
  const nextRoamDelay = () => 20 + Math.random() * 20;

  function syncScreens() {
    rooms.forEach(room => {
      for (const screen of room.screens) screen.material = room.screenOff;
    });
    characters.forEach(c => {
      if (!isActiveState(c.agent.state) || c.seat.screenIndex === undefined) return;
      const roomId = roamAssignments.get(c.agent.id)?.station.roomId
        ?? (c.seat.zone ? `${c.seat.zone}-0` : undefined);
      const room = roomId ? rooms.get(roomId) : undefined;
      if (room && room.screens[c.seat.screenIndex]) {
        room.screens[c.seat.screenIndex].material = room.screenOn;
      }
    });
  }

  let flying = false,
    labelsAt = -Infinity,
    previousSource: RosterSource | undefined,
    seededOffice = false,
    lastSource: RosterSource = 'office';

  function settleFlight() {
    if (!flying) return;
    flying = false;
    camera.position.copy(desiredPosition);
    controls.target.copy(desiredTarget);
    controls.update();
    dirty = true;
    projectRooms();
  }

  function viewedBounds(layout: typeof plan) {
    return focused === 'all'
      ? layout.bounds
      : boundsFor(layout.rooms.filter(room => room.team === focused));
  }

  function fitView(instant = false, bounds = viewedBounds(plan)) {
    const rect = canvas.getBoundingClientRect();
    const pose = campusCamera(bounds, rect.width, rect.height);
    desiredPosition.fromArray(pose.position);
    desiredTarget.fromArray(pose.target);
    camera.fov = pose.fov;
    camera.aspect = pose.aspect;
    camera.zoom = 1;
    camera.updateProjectionMatrix();
    controls.minDistance = Math.max(6, pose.distance * 0.35);
    controls.maxDistance = Math.max(250, pose.distance * 2);
    (scene.fog as THREE.Fog).near = pose.distance * 0.85;
    (scene.fog as THREE.Fog).far = pose.distance + 100;
    flying = !(instant || reduced());
    if (!flying) {
      camera.position.copy(desiredPosition);
      controls.target.copy(desiredTarget);
      controls.update();
    }
    dirty = true;
  }

  controls.addEventListener('start', () => {
    flying = false;
  });

  const labelPoint = new THREE.Vector3();
  function projectRooms() {
    const assignments = JSON.stringify(
      [...characters.values()].map(c => ({
        id: c.agent.id,
        team: c.agent.team,
        state: c.agent.state,
        activity: c.activity,
        seat: c.seat.kind,
        pose: c.root.userData.inactivePose ?? null,
        x: c.root.position.x,
        z: c.root.position.z,
      })),
    );
    if (canvas.dataset.assignments !== assignments) canvas.dataset.assignments = assignments;
    if (!options.onRooms) return;
    const rect = canvas.getBoundingClientRect();
    camera.updateMatrixWorld();
    options.onRooms(
      plan.rooms.map(room => {
        labelPoint.set(room.x, 0, room.z + room.depth / 2 - 0.2).project(camera);
        return {
          id: room.id,
          team: room.team,
          title: ROOM_TITLES[room.team],
          total: room.agents.length,
          working: room.agents.filter(ag => ag.state === 'working').length,
          x: ((labelPoint.x + 1) * rect.width) / 2,
          y: ((1 - labelPoint.y) * rect.height) / 2,
          visible:
            labelPoint.z < 1 &&
            Math.abs(labelPoint.x) < 0.92 &&
            Math.abs(labelPoint.y) < 0.89 &&
            (focused === 'all' || room.team === focused),
        };
      }),
    );
  }

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const cursor = new THREE.Vector2();
  let cursorActive = false;
  let ambientTime = 0,
    tapeReceived = 0,
    tape: SceneTape | undefined;
  const recordedIds = new Set<string>();
  const sampled = (id: string) => !!tape && (tape.rate !== 1 || recordedIds.has(id));
  let cues: ReturnType<typeof createTapeCues> | undefined,
    cuesShown = false;

  function bindCues() {
    if (!cues && tape?.actors.some(actorHasSceneCue)) {
      cues = createTapeCues(a);
      scene.add(cues.group);
    }
    cues?.bind(tape?.actors ?? [], characters);
  }

  let pointerDown = { x: 0, y: 0 };
  let lastFrame = 0;
  let frames = 0;
  let statsAt = performance.now();
  let width = 1,
    height = 1;

  function resize() {
    if (disposed) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    width = rect.width;
    height = rect.height;
    cursorActive = false;
    fitView(true);
    renderer.setPixelRatio(pixelRatioFor(rect.width, rect.height, window.devicePixelRatio || 1));
    renderer.setSize(rect.width, rect.height, false);
    glass.resize(rect.width, rect.height);
    memory.setPixelRatio(renderer.getPixelRatio());
    courtyard.setPixelRatio(renderer.getPixelRatio());
    dirty = true;
  }

  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(canvas);
  const intersectionObserver = new IntersectionObserver(
    entries => {
      intersecting = entries[0].isIntersecting;
      schedule();
    },
    { threshold: 0.01 },
  );
  intersectionObserver.observe(canvas);

  function frame(now: number) {
    if (disposed) return;
    if (now - lastFrame < 1000 / 30 - 1) return;
    const dt = Math.min((now - lastFrame) / 1000 || 0, 0.06);
    lastFrame = now;
    if (flying) {
      const mix = 1 - Math.exp(-dt * 5);
      camera.position.lerp(desiredPosition, mix);
      controls.target.lerp(desiredTarget, mix);
      if (camera.position.distanceTo(desiredPosition) < 0.03) {
        camera.position.copy(desiredPosition);
        controls.target.copy(desiredTarget);
        flying = false;
      }
    }
    prevCameraPos.copy(camera.position);
    prevCameraQuat.copy(camera.quaternion);
    prevCameraMatrix.copy(camera.matrix);
    prevCameraMatrixWorld.copy(camera.matrixWorld);
    const orbitChanged = controls.update();
    if (!orbitChanged && !flying) {
      camera.position.copy(prevCameraPos);
      camera.quaternion.copy(prevCameraQuat);
      camera.matrix.copy(prevCameraMatrix);
      camera.matrixWorld.copy(prevCameraMatrixWorld);
    }
    const cameraChanged = orbitChanged || flying;
    const replayMode = lastSource === 'recording' || (!!tape && tape.rate !== 1);
    const moving = !replayMode && [...characters.values()].some(c => c.path.length > 0);
    const atMs = tape ? cursorAt(tape, tapeReceived, now) : 0;
    const showCues = !!(cues && tape && inCueWindow(tape, atMs));
    if ((reduced() || tape?.rate === 0) && !dirty && !cameraChanged && !moving && cuesShown === showCues)
      return;
    if (cuesShown !== showCues) dirty = true;
    cuesShown = showCues;
    if ((!tape || tape.rate === 1) && !reduced()) ambientTime += dt;
    const visualTime = tape ? (reduced() ? 0 : scanSeconds(atMs)) : ambientTime;
    const holdUniforms = !tape && reduced();
    memory.tick(visualTime, holdUniforms);
    courtyard.tick(visualTime, holdUniforms);
    canvas.dataset.memoryPoints = String(memory.pointCount + courtyard.pointCount);
    canvas.dataset.memoryTime = visualTime.toFixed(3);
    canvas.dataset.projection = 'perspective';
    fibers.tick(visualTime, holdUniforms);
    a.tickHolograms(visualTime, holdUniforms);
    canvas.dataset.fiberTime = visualTime.toFixed(3);

    let firstRest: Character | undefined;
    let following = 0;
    const activeCursor = cursorActive && !reduced() ? cursor : null;
    characters.forEach(c => {
      const walking = c.path.length > 0;
      if (!walking && !replayMode && !reduced() && lastSource === 'office') {
        const roam = roamAssignments.get(c.agent.id);
        if (roam && ambientTime >= roam.nextAt) {
          const usedIds = new Set<string>();
          roamAssignments.forEach((entry, id) => {
            if (id !== c.agent.id) usedIds.add(entry.station.spec.id);
          });
          const nextStation = pickRandomCampusStation(roam.active, usedIds, {
            excludeId: roam.station.spec.id,
          });
          if (nextStation) {
            roam.station = nextStation;
            roam.nextAt = ambientTime + nextRoamDelay();
            const nextSeat = { ...nextStation.seat, activity: nextStation.spec.activity };
            c.updateSeat({ ...c.agent, activityKind: nextStation.spec.activity }, nextSeat, false);
            syncScreens();
            dirty = true;
          } else {
            roam.nextAt = ambientTime + nextRoamDelay();
          }
        }
      }
      const onTape = sampled(c.agent.id) && (replayMode || c.path.length === 0);
      const tracking = !onTape && c.lookAtCursor(activeCursor, camera);
      if (onTape) c.poseAt(atMs, reduced());
      else c.tick(ambientTime, dt, reduced());
      if (c.isResting() && !c.path.length) firstRest ??= c;
      if (tracking) following++;
    });
    canvas.dataset.gazeTracking = String(following);
    canvas.dataset.gazeYaw = (firstRest?.head.rotation.y ?? 0).toFixed(4);
    canvas.dataset.gazePitch = (firstRest?.head.rotation.x ?? 0).toFixed(4);

    cues?.draw(showCues, atMs, reduced(), camera, width, height, focused);
    canvas.dataset.sleepCues = String(
      sleepCues.update(visualTime, reduced(), camera, characters.values()),
    );
    camera.getWorldDirection(towardCamera).negate();
    trails.setView(towardCamera, renderer.getPixelRatio());
    trails.update(visualTime, trailSubjects, reduced() || replayMode);

    renderer.info.reset();
    const capture = glass.render(tape ? now / 1000 : visualTime, dirty || cameraChanged);
    renderer.render(scene, camera);
    dirty = false;
    frames++;
    if (reduced() || now - labelsAt >= 140) {
      projectRooms();
      labelsAt = now;
    }
    canvas.dataset.glassReady = String(a.glass.ready.value);
    canvas.dataset.glassPixels = String(capture.pixels);
    canvas.dataset.dataTrails = String(trails.active);
    canvas.dataset.glassDrawCalls = String(capture.calls);
    if (now - statsAt >= 1000) {
      canvas.dataset.fps = String(Math.round((frames * 1000) / (now - statsAt)));
      canvas.dataset.drawCalls = String(renderer.info.render.calls);
      canvas.dataset.triangles = String(renderer.info.render.triangles - capture.triangles);
      canvas.dataset.totalTriangles = String(renderer.info.render.triangles);
      frames = 0;
      statsAt = now;
    }
  }

  function schedule() {
    if (disposed) return;
    lastFrame = 0;
    dirty = true;
    renderer.setAnimationLoop(!document.hidden && intersecting ? frame : null);
  }
  function onVisibility() {
    if (document.hidden) cursorActive = false;
    schedule();
  }
  function onMediaChange() {
    controls.enableDamping = !reduced();
    if (reduced()) {
      cursorActive = false;
      settleFlight();
    }
    dirty = true;
  }
  function onLeave() {
    cursorActive = false;
  }
  function onMove(e: PointerEvent) {
    if (reduced() || e.pointerType === 'touch' || e.buttons) {
      onLeave();
      return;
    }
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      onLeave();
      return;
    }
    cursor.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    cursorActive = true;
  }
  function onDown(e: PointerEvent) {
    onLeave();
    pointerDown = { x: e.clientX, y: e.clientY };
  }
  function onUp(e: PointerEvent) {
    if (
      !options.interactive ||
      Math.hypot(e.clientX - pointerDown.x, e.clientY - pointerDown.y) > 7
    )
      return;
    const rect = canvas.getBoundingClientRect();
    pointer.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    raycaster.setFromCamera(pointer, camera);
    const hit = raycaster.intersectObjects(
      [...characters.values()].map(c => c.pick),
      false,
    )[0];
    options.onSelect(hit ? String(hit.object.userData.agentId) : null);
  }
  function onKey(e: KeyboardEvent) {
    if (!options.interactive) return;
    if (e.key === '+' || e.key === '=') {
      api.zoom(1);
      e.preventDefault();
    }
    if (e.key === '-') {
      api.zoom(-1);
      e.preventDefault();
    }
    if (e.key === 'Home') {
      api.reset();
      e.preventDefault();
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const spherical = new THREE.Spherical().setFromVector3(
        camera.position.clone().sub(controls.target),
      );
      spherical.theta += e.key === 'ArrowLeft' ? -0.1 : 0.1;
      camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(spherical));
      const damping = controls.enableDamping;
      controls.enableDamping = false;
      controls.update();
      controls.enableDamping = damping;
      camera.updateMatrixWorld();
      dirty = true;
      e.preventDefault();
    }
  }
  function onContextLost(e: Event) {
    e.preventDefault();
    renderer.setAnimationLoop(null);
    options.onError(
      'The 3D view was interrupted. Reload to restore it; your roster is still available.',
    );
  }

  controls.addEventListener('change', () => {
    dirty = true;
  });
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('keydown', onKey);
  canvas.addEventListener('webglcontextlost', onContextLost);
  if (options.interactive) {
    canvas.addEventListener('pointermove', onMove, { passive: true });
    canvas.addEventListener('pointerleave', onLeave);
    canvas.addEventListener('pointercancel', onLeave);
  }
  document.addEventListener('visibilitychange', onVisibility);
  media.addEventListener('change', onMediaChange);

  canvas.dataset.rooms = String(rooms.size);
  canvas.dataset.focus = focused;

  const api: OfficeEngine = {
    setTape(next) {
      if (next === tape) return;
      const now = performance.now();
      if (
        !next ||
        !tape ||
        next.rate === 0 ||
        next.rate !== tape.rate ||
        next.actors !== tape.actors ||
        Math.abs(next.atMs - cursorAt(tape, tapeReceived, now)) > 100
      )
        dirty = true;
      const signalsChanged = tape?.actors !== next?.actors;
      tape = next;
      tapeReceived = now;
      if (signalsChanged) {
        recordedIds.clear();
        if (next) for (const actor of next.actors) recordedIds.add(actor.id);
        bindCues();
      }
    },
    update(agents, source = tape ? 'recording' : 'office') {
      plan = planCampus(agents);
      lastSource = source;
      const replayMode = source === 'recording' || (!!tape && tape.rate !== 1);
      const nextIds = new Set(plan.assignments.map(x => x.agent.id));
      characters.forEach((c, id) => {
        if (!nextIds.has(id)) {
          c.dispose();
          characters.delete(id);
          roamAssignments.delete(id);
        }
      });

      const canWalkSpawn =
        seededOffice && previousSource === 'office' && source === 'office' && !replayMode && !reduced();
      const roamLive = source === 'office' && !replayMode && !reduced();
      const usedStations = new Set<string>();
      if (roamLive) {
        roamAssignments.forEach((entry, id) => {
          const assignment = plan.assignments.find(x => x.agent.id === id);
          if (
            assignment &&
            entry.active === isActiveState(assignment.agent.state) &&
            entry.preferredActivity === assignment.agent.activityKind &&
            !usedStations.has(entry.station.spec.id)
          ) {
            usedStations.add(entry.station.spec.id);
          } else {
            roamAssignments.delete(id);
          }
        });
      } else {
        roamAssignments.clear();
      }

      for (const assignment of plan.assignments) {
        let { agent, slot, seat } = assignment;
        if (roamLive) {
          let entry = roamAssignments.get(agent.id);
          if (!entry) {
            const wantActive = isActiveState(agent.state);
            const existingChar = characters.get(agent.id);
            const station = pickRandomCampusStation(wantActive, usedStations, {
              excludeId: existingChar?.seat.id,
              preferredActivity: agent.activityKind,
            });
            if (station) {
              usedStations.add(station.spec.id);
              entry = {
                station,
                active: wantActive,
                preferredActivity: agent.activityKind,
                nextAt: ambientTime + nextRoamDelay(),
              };
              roamAssignments.set(agent.id, entry);
            }
          }
          if (entry) {
            slot = entry.station.slot;
            seat = { ...entry.station.seat, activity: entry.station.spec.activity };
            agent = { ...agent, activityKind: entry.station.spec.activity };
          }
        }
        const instant = reduced() || (replayMode && sampled(agent.id));
        const existing = characters.get(agent.id);
        if (existing) {
          existing.updateSeat(agent, seat, instant);
        } else if (canWalkSpawn && seat.zone !== undefined) {
          const entrance = {
            ...seat,
            x: 0,
            z: Number((staticBounds.maxZ - 0.6).toFixed(4)),
            rotation: Math.PI,
            aisleZ: Number((staticBounds.maxZ - 0.6).toFixed(4)),
          };
          const c = new Character(a, agent, slot, shadowTexture, seat.capacity, entrance);
          c.updateSeat(agent, seat, false);
          characters.set(agent.id, c);
          charactersGroup.add(c.root);
        } else {
          const c = new Character(a, agent, slot, shadowTexture, seat.capacity, seat);
          characters.set(agent.id, c);
          charactersGroup.add(c.root);
        }
      }
      syncScreens();

      if (source === 'office' && plan.assignments.length > 0) seededOffice = true;

      const nextSignature = plan.assignments.map(x => x.agent.id).join('|');
      if (nextSignature !== characterSignature) {
        characterSignature = nextSignature;
        glass.setSources(glassSources());
        trailSubjects = plan.assignments
          .map(x => characters.get(x.agent.id))
          .filter((c): c is Character => Boolean(c))
          .map(c => ({ head: c.head, hands: c.hands }));
      }

      const firstLayout = previousSource === undefined;
      if (firstLayout) fitView(true, viewedBounds(plan));
      previousSource = source;

      api.select(selected);
      dirty = true;
      canvas.dataset.agents = String(characters.size);
      if (tape) bindCues();
      canvas.dataset.rooms = String(rooms.size);
      canvas.dataset.focus = focused;
      projectRooms();
    },
    focus(view) {
      if (focused === view) return;
      focused = view;
      canvas.dataset.focus = view;
      cursorActive = false;
      fitView();
      projectRooms();
    },
    select(id) {
      selected = id;
      characters.forEach(c => c.select(c.agent.id === id));
      dirty = true;
    },
    setNight(value) {
      const sky = value ? P.night : P.void;
      (scene.background as THREE.Color).set(sky);
      (scene.fog as THREE.Fog).color.set(sky);
      ambient.color.set(value ? P.azure : P.ice);
      ambient.intensity = value ? 0.5 : 0.78;
      sun.color.set(P.azure);
      sun.intensity = value ? 0.65 : 1.05;
      renderer.toneMappingExposure = value ? 0.9 : 1.1;
      renderer.shadowMap.needsUpdate = true;
      dirty = true;
    },
    setMotion(value) {
      motion = value;
      controls.enableDamping = !reduced();
      if (reduced()) {
        cursorActive = false;
        settleFlight();
        characters.forEach(c => {
          c.path = [];
          c.root.position.set(c.seat.x, 0, c.seat.z);
          c.tick(0, 0, true);
        });
      }
      dirty = true;
    },
    zoom(direction) {
      camera.zoom = THREE.MathUtils.clamp(
        camera.zoom * (direction > 0 ? 1.16 : 1 / 1.16),
        0.7,
        2.1,
      );
      camera.updateProjectionMatrix();
      dirty = true;
    },
    reset() {
      fitView();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      renderer.setAnimationLoop(null);
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      controls.dispose();
      document.removeEventListener('visibilitychange', onVisibility);
      media.removeEventListener('change', onMediaChange);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('pointercancel', onLeave);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('keydown', onKey);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      cues?.dispose();
      sleepCues.dispose();
      characters.forEach(c => c.dispose());
      characters.clear();
      charactersGroup.removeFromParent();
      charactersGroup.clear();
      glass.dispose();
      trails.dispose();
      memory.dispose();
      rooms.forEach(room => room.dispose());
      rooms.clear();
      courtyard.dispose();
      fibers.dispose();
      interior.dispose();
      sun.shadow.dispose();
      a.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };

  resize();
  renderer.shadowMap.needsUpdate = true;
  schedule();
  return api;
}
