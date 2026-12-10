import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { Assets, createRoom } from '../src/scene/room.ts';
import { ZONE_STATION_SPECS } from '../src/scene/layout.ts';
import type { Team } from '../src/domain/types.ts';

const teams: Team[] = ['general', 'studio', 'development', 'game', 'science'];

test('permanent swarm zones pre-build fixed multi-activity stations independent of roster count', () => {
  const assets = new Assets();
  assets.texture = () => {
    const t = new THREE.CanvasTexture({ width: 128, height: 80 } as HTMLCanvasElement);
    assets.textures.add(t);
    return t;
  };
  const restAreas = new Set<string>();
  let totalTriangles = 0;

  try {
    for (const team of teams) {
      const emptyRoom = createRoom(assets, { team, count: 0 });
      const busyRoom = createRoom(assets, { team, count: 25 });
      try {
        const expectedScreens = ZONE_STATION_SPECS[team].filter(s => s.hasScreen).length;
        assert.equal(emptyRoom.screens.length, expectedScreens);
        assert.equal(
          busyRoom.screens.length,
          expectedScreens,
          `${team} station geometry must not regenerate with agent count`,
        );
        assert.equal(emptyRoom.stations.length, ZONE_STATION_SPECS[team].length);
        assert.equal(emptyRoom.group.userData.team, team);
        assert.equal(typeof emptyRoom.group.userData.restArea, 'string');
        restAreas.add(emptyRoom.group.userData.restArea);

        const countTris = (root: THREE.Group) => {
          let tris = 0;
          root.traverse(o => {
            if (o instanceof THREE.Mesh) {
              const g = o.geometry;
              const per = (g.index ? g.index.count : g.attributes.position.count) / 3;
              tris += per * (o instanceof THREE.InstancedMesh ? o.count : 1);
            }
          });
          return tris;
        };
        const trisA = countTris(emptyRoom.group);
        const trisB = countTris(busyRoom.group);
        assert.equal(trisA, trisB, `${team} triangle count is constant`);
        totalTriangles += trisA;
      } finally {
        emptyRoom.dispose();
        emptyRoom.dispose();
        busyRoom.dispose();
      }
    }
    assert.equal(restAreas.size, 5, 'each zone retains distinct rest-area identity');
    assert.ok(
      totalTriangles > 1500 && totalTriangles < 8000,
      `5-zone continuous hall stays well within static triangle budget (${totalTriangles})`,
    );
  } finally {
    assets.dispose();
  }
});
