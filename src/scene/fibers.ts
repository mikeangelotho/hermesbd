import * as THREE from 'three';
import { PALETTE as P } from './palette.ts';

/** Edgar-inspired connected contours, slow travelling highlights and corner nodes.
 * Three draws, fixed buffers, no noise textures, postprocessing or per-frame allocation.
 */
export function createFiberField(): { group: THREE.Group; tick(time: number, reduced: boolean): void; dispose(): void } {
  const group = new THREE.Group(); group.name = 'memory-scan-traces';
  const time = { value: 0 };
  const positions: number[] = [], along: number[] = [], phases: number[] = [], lifts: number[] = [];
  function vertex(p: THREE.Vector3, u: number, phase: number, lift: number) {
    positions.push(p.x, p.y, p.z); along.push(u); phases.push(phase); lifts.push(lift);
  }
  // Interrupted vertical scan traces replace decorative orbital rings and the tiled grid.
  for (let line=0;line<32;line++) {
    const phase=(line*.61803398875%1)*Math.PI*2;
    const x=-18+line*1.15,z=-10.2-Math.sin(line*1.7)*1.3;
    for(let i=0;i<24;i++){
      if((i*7+line*11)%9<4)continue;
      const y=.1+i*.29;
      vertex(new THREE.Vector3(x,y,z),i/24,phase,.25);
      vertex(new THREE.Vector3(x,y+.08+(line%3)*.035,z),(i+.4)/24,phase,.25);
    }
  }
  // Calibrated orthogonal isometric spatial grid ticks outside the campus footprint
  for (let gx = -28; gx <= 28; gx += 4) {
    for (let gz = -22; gz <= 26; gz += 4) {
      if (Math.abs(gx) < 17.5 && gz > -16 && gz < 21) continue;
      const dist = Math.hypot(gx * 0.95, (gz - 2) * 1.05);
      if (dist > 31) continue;
      const tick = dist < 24 ? 0.24 : 0.16;
      vertex(new THREE.Vector3(gx - tick, 0.04, gz), 0, -1, 0);
      vertex(new THREE.Vector3(gx + tick, 0.04, gz), 1, -1, 0);
      vertex(new THREE.Vector3(gx, 0.04, gz - tick), 0, -1, 0);
      vertex(new THREE.Vector3(gx, 0.04, gz + tick), 1, -1, 0);
    }
  }
  // Peripheral BD volumetric horizon frame arcs + elevation calibration ticks
  for(let ring=0;ring<3;ring++){
    const radius=20.4+ring*3.6,segs=36;
    const phase=((ring*1.618)%1)*Math.PI*2;
    const elev=ring===0?.04:ring===1?.88:1.85;
    for(let s=0;s<segs;s++){
      if((s*5+ring*3)%7<3)continue;
      const a0=(s/segs)*Math.PI*2+ring*.19,a1=((s+.52)/segs)*Math.PI*2+ring*.19;
      const x0=Math.cos(a0)*radius*1.05,z0=Math.sin(a0)*radius*.93+2.1;
      const x1=Math.cos(a1)*radius*1.05,z1=Math.sin(a1)*radius*.93+2.1;
      vertex(new THREE.Vector3(x0,elev,z0),s/segs,phase,0);
      vertex(new THREE.Vector3(x1,elev,z1),(s+.52)/segs,phase,0);
      if(s%6===0){
        vertex(new THREE.Vector3(x0,elev,z0),s/segs,phase,0);
        vertex(new THREE.Vector3(x0,elev+.26,z0),(s+.1)/segs,phase,0);
      }
    }
  }
  for(let col=0;col<32;col++){
    const angle=(col/32)*Math.PI*2+.17;
    const radius=19.8+((col*7)%4)*2.7;
    const x=Math.cos(angle)*radius*1.02,z=Math.sin(angle)*radius*.92+2.0;
    const phase=((col*.61803398875)%1)*Math.PI*2;
    const steps=4+(col%4);
    for(let k=0;k<steps;k++){
      const y=.18+k*.62;
      vertex(new THREE.Vector3(x,y,z),k/8,phase,.14);
      vertex(new THREE.Vector3(x,y+.22,z),(k+.5)/8,phase,.14);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('aAlong', new THREE.Float32BufferAttribute(along, 1));
  geometry.setAttribute('aPhase', new THREE.Float32BufferAttribute(phases, 1));
  geometry.setAttribute('aLift', new THREE.Float32BufferAttribute(lifts, 1));
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uTime: time, uColor: { value: new THREE.Color(P.azure) } },
    vertexShader: `uniform float uTime; attribute float aAlong; attribute float aPhase; attribute float aLift;
      varying float vAlong; varying float vPhase;
      void main() { vAlong = aAlong; vPhase = aPhase; vec3 p = position;
        p.y += aLift * sin(aAlong * 12.56637 + uTime * .22 + aPhase) * .14;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0); }`,
    fragmentShader: `uniform float uTime; uniform vec3 uColor; varying float vAlong; varying float vPhase;
      void main() { float distance = abs(fract(vAlong - uTime * .019 + vPhase) - .5);
        float pulse = exp(-distance * distance * 1900.0);
        float alpha = vPhase < 0.0 ? .14 : .145 + pulse * .46;
        gl_FragColor = vec4(mix(uColor, vec3(.72, .83, 1.0), pulse * .65), alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  group.add(new THREE.LineSegments(geometry, material));
  const nodes: number[] = [], links: number[] = [];
  let seed = 7341;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < 96; i++) {
    const side = i % 2 ? 1 : -1;
    const p = new THREE.Vector3(side * (12 + random() * 16), .2 + random() * 8, -17 + random() * 34);
    nodes.push(p.x, p.y, p.z);
    if (i % 3 === 0) links.push(p.x, p.y, p.z, p.x + side * (1 + random() * 2), p.y + .8, p.z + 1.5);
  }
  const pointsGeometry = new THREE.BufferGeometry(); pointsGeometry.setAttribute('position', new THREE.Float32BufferAttribute(nodes, 3));
  const pointsMaterial = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uTime: time, uColor: { value: new THREE.Color(P.ice) } },
    vertexShader: `uniform float uTime; varying float vPhase; varying float vSparkle;
      void main() {
        float id = fract(sin(dot(position, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
        vPhase = position.x + position.y;
        float t = uTime * (.65 + id * 1.15) + id * 19.7;
        float env = sin(fract(t) * 3.14159265);
        float pick = step(.72, fract(sin(dot(position + floor(t), vec3(39.346, 11.135, 83.155))) * 43758.5453));
        vSparkle = pick * env * env;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = 2.8 + vSparkle * 2.6;
      }`,
    fragmentShader: `uniform float uTime; uniform vec3 uColor; varying float vPhase; varying float vSparkle;
      void main() { vec2 q = gl_PointCoord - .5; float r = length(q); if (r > .5) discard;
        float core = 1.0 - smoothstep(.08, .5, r);
        float star = exp(-min(abs(q.x), abs(q.y)) * 18.0) * core * vSparkle;
        vec3 color = uColor * (1.0 + vSparkle * .65);
        float alpha = (.28 + .08 * sin(uTime * .35 + vPhase)) * core + vSparkle * .52 * core + star * .35;
        gl_FragColor = vec4(color, min(alpha, 1.0));
        #include <colorspace_fragment>
      }`,
  });
  group.add(new THREE.Points(pointsGeometry, pointsMaterial));
  const linksGeometry = new THREE.BufferGeometry(); linksGeometry.setAttribute('position', new THREE.Float32BufferAttribute(links, 3));
  const linksMaterial = new THREE.LineBasicMaterial({ color: P.muted, transparent: true, opacity: .2, depthWrite: false });
  group.add(new THREE.LineSegments(linksGeometry, linksMaterial));
  let disposed = false;
  return { group, tick(value, reduced) { if (!disposed && !reduced) time.value = value; }, dispose() {
    if (disposed) return; disposed = true;
    geometry.dispose(); material.dispose(); pointsGeometry.dispose(); pointsMaterial.dispose(); linksGeometry.dispose(); linksMaterial.dispose();
  } };
}
