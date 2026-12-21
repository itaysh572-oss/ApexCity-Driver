import * as THREE from 'three';
import type { Vehicle } from './vehicle';

/**
 * Tyre effects: skid marks (a ring buffer of dark quads laid on the road) and tyre smoke
 * (pooled soft particles that rise, grow and fade). One draw call each.
 */
const MAX_SEG = 2400;
const MAX_SMOKE = 360;

export function wheelSlip(w: { contact: boolean; slipAngle: number; slipRatio: number }, speed: number): number {
  if (!w.contact) return 0;
  const lat = (Math.abs(w.slipAngle) - 0.14) / 0.3;
  const lon = (Math.abs(w.slipRatio) - 0.2) / 0.5;
  return Math.max(0, Math.min(1, Math.max(lat * Math.min(1, Math.abs(speed) / 5), lon)));
}

export class TireFx {
  private segGeo = new THREE.BufferGeometry();
  private segPos = new Float32Array(MAX_SEG * 4 * 3);
  private segAlpha = new Float32Array(MAX_SEG * 4);
  private segIdx = 0;
  private last = new Map<object, THREE.Vector3>();
  private smoke: THREE.Points;
  private sPos = new Float32Array(MAX_SMOKE * 3);
  private sData = new Float32Array(MAX_SMOKE * 2); // age, size
  private sVel: THREE.Vector3[] = [];
  private sLife = new Float32Array(MAX_SMOKE);
  private sNext = 0;

  constructor(scene: THREE.Scene) {
    // skid marks
    const idx: number[] = [];
    for (let i = 0; i < MAX_SEG; i++) {
      const b = i * 4;
      idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
    }
    this.segGeo.setIndex(idx);
    this.segGeo.setAttribute('position', new THREE.BufferAttribute(this.segPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.segGeo.setAttribute('alpha', new THREE.BufferAttribute(this.segAlpha, 1).setUsage(THREE.DynamicDrawUsage));
    const segMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
      side: THREE.DoubleSide,
      vertexShader: 'attribute float alpha; varying float vA; void main(){ vA = alpha; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'varying float vA; void main(){ gl_FragColor = vec4(0.02, 0.02, 0.02, vA * 0.55); }',
    });
    const segMesh = new THREE.Mesh(this.segGeo, segMat);
    segMesh.frustumCulled = false;
    segMesh.renderOrder = 1;
    scene.add(segMesh);
    // smoke
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.sPos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('data', new THREE.BufferAttribute(this.sData, 2).setUsage(THREE.DynamicDrawUsage));
    for (let i = 0; i < MAX_SMOKE; i++) {
      this.sVel.push(new THREE.Vector3());
      this.sPos[i * 3 + 1] = -1000;
    }
    const sm = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uScale: { value: 600 } },
      vertexShader: `attribute vec2 data; varying float vA; uniform float uScale;
        void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv;
          float life = clamp(data.x, 0.0, 1.0); vA = (1.0 - life) * smoothstep(0.0, 0.08, life);
          gl_PointSize = data.y * uScale / max(1.0, -mv.z); }`,
      fragmentShader: `varying float vA; void main(){ vec2 c = gl_PointCoord - 0.5; float d = dot(c, c) * 4.0;
          float a = (1.0 - d) * vA * 0.3; if (a <= 0.0) discard; gl_FragColor = vec4(vec3(0.82), a); }`,
    });
    this.smoke = new THREE.Points(g, sm);
    this.smoke.frustumCulled = false;
    scene.add(this.smoke);
  }

  private addSegment(a: THREE.Vector3, b: THREE.Vector3, width: number, alpha: number): void {
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const L = Math.hypot(dx, dz);
    if (L < 0.05 || L > 4) return;
    const nx = (-dz / L) * width * 0.5;
    const nz = (dx / L) * width * 0.5;
    const i = this.segIdx;
    this.segIdx = (this.segIdx + 1) % MAX_SEG;
    const p = this.segPos;
    const o = i * 12;
    const y0 = a.y + 0.03;
    const y1 = b.y + 0.03;
    p.set([a.x + nx, y0, a.z + nz, a.x - nx, y0, a.z - nz, b.x + nx, y1, b.z + nz, b.x - nx, y1, b.z - nz], o);
    this.segAlpha.fill(alpha, i * 4, i * 4 + 4);
    const pos = this.segGeo.attributes.position as THREE.BufferAttribute;
    const al = this.segGeo.attributes.alpha as THREE.BufferAttribute;
    pos.needsUpdate = true;
    al.needsUpdate = true;
  }

  private puff(at: THREE.Vector3, vel: THREE.Vector3, size: number): void {
    const i = this.sNext;
    this.sNext = (this.sNext + 1) % MAX_SMOKE;
    this.sPos.set([at.x, at.y + 0.25, at.z], i * 3);
    this.sVel[i]!.copy(vel).multiplyScalar(0.25).add(new THREE.Vector3((Math.random() - 0.5) * 1.5, 0.8 + Math.random() * 0.6, (Math.random() - 0.5) * 1.5));
    this.sData[i * 2] = 0;
    this.sData[i * 2 + 1] = size;
    this.sLife[i] = 1.4 + Math.random() * 0.8;
  }

  update(dt: number, vehicles: Vehicle[], wet: number): void {
    for (const v of vehicles) {
      const lv = v.body.linvel();
      const vel = new THREE.Vector3(lv.x, lv.y, lv.z);
      v.wheels.forEach((w) => {
        const s = wheelSlip(w, v.speed);
        const prev = this.last.get(w);
        if (s > 0.15) {
          const p = w.hitPoint.clone();
          if (prev) this.addSegment(prev, p, 0.24, Math.min(1, s * 1.3));
          this.last.set(w, p);
          // smoke from the driven/sliding wheels, less on wet roads
          if (s > 0.35 && Math.random() < dt * 25 * s * (1 - wet * 0.7)) this.puff(p, vel, 1 + s * 1.2);
        } else this.last.delete(w);
      });
    }
    // smoke simulation
    for (let i = 0; i < MAX_SMOKE; i++) {
      const age = this.sData[i * 2]!;
      if (age >= 1) continue;
      const life = this.sLife[i]!;
      const na = age + dt / life;
      this.sData[i * 2] = na;
      this.sData[i * 2 + 1] = this.sData[i * 2 + 1]! + dt * 1.4;
      const v = this.sVel[i]!;
      v.multiplyScalar(1 - dt * 1.5);
      this.sPos[i * 3] = this.sPos[i * 3]! + v.x * dt;
      this.sPos[i * 3 + 1] = this.sPos[i * 3 + 1]! + v.y * dt;
      this.sPos[i * 3 + 2] = this.sPos[i * 3 + 2]! + v.z * dt;
      if (na >= 1) this.sPos[i * 3 + 1] = -1000;
    }
    (this.smoke.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.smoke.geometry.attributes.data as THREE.BufferAttribute).needsUpdate = true;
  }

  setPixelScale(h: number): void {
    (this.smoke.material as THREE.ShaderMaterial).uniforms.uScale!.value = h * 0.22;
  }
}

/** A small pool of camera-facing soft particles (engine smoke, sparks). */
export class ParticlePool {
  private pts: THREE.Points;
  private pos: Float32Array;
  private data: Float32Array; // age 0..1, size
  private vel: THREE.Vector3[] = [];
  private life: Float32Array;
  private next = 0;

  constructor(
    scene: THREE.Scene,
    private max: number,
    color: THREE.Color,
    private opts: { additive?: boolean; gravity?: number; grow?: number; drag?: number; alpha?: number } = {},
  ) {
    this.pos = new Float32Array(max * 3);
    this.data = new Float32Array(max * 2).fill(1);
    this.life = new Float32Array(max);
    for (let i = 0; i < max; i++) {
      this.vel.push(new THREE.Vector3());
      this.pos[i * 3 + 1] = -1000;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('data', new THREE.BufferAttribute(this.data, 2).setUsage(THREE.DynamicDrawUsage));
    const m = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: opts.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: { uScale: { value: 160 }, uColor: { value: color }, uAlpha: { value: opts.alpha ?? 0.5 } },
      vertexShader: `attribute vec2 data; varying float vA; uniform float uScale;
        void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv;
          float life = clamp(data.x, 0.0, 1.0); vA = 1.0 - life;
          gl_PointSize = data.y * uScale / max(1.0, -mv.z); }`,
      fragmentShader: `varying float vA; uniform vec3 uColor; uniform float uAlpha;
        void main(){ vec2 c = gl_PointCoord - 0.5; float d = dot(c, c) * 4.0; float a = (1.0 - d) * vA * uAlpha;
          if (a <= 0.0) discard; gl_FragColor = vec4(uColor, a); }`,
    });
    this.pts = new THREE.Points(g, m);
    this.pts.frustumCulled = false;
    scene.add(this.pts);
  }

  emit(at: THREE.Vector3, vel: THREE.Vector3, size: number, life: number): void {
    const i = this.next;
    this.next = (this.next + 1) % this.max;
    this.pos.set([at.x, at.y, at.z], i * 3);
    this.vel[i]!.copy(vel);
    this.data[i * 2] = 0;
    this.data[i * 2 + 1] = size;
    this.life[i] = life;
  }

  update(dt: number): void {
    const gr = this.opts.gravity ?? 0;
    const grow = this.opts.grow ?? 0;
    const drag = this.opts.drag ?? 1;
    for (let i = 0; i < this.max; i++) {
      const age = this.data[i * 2]!;
      if (age >= 1) continue;
      const na = age + dt / this.life[i]!;
      this.data[i * 2] = na;
      this.data[i * 2 + 1] = this.data[i * 2 + 1]! + dt * grow;
      const v = this.vel[i]!;
      v.y -= gr * dt;
      v.multiplyScalar(Math.max(0, 1 - dt * drag));
      this.pos[i * 3] = this.pos[i * 3]! + v.x * dt;
      this.pos[i * 3 + 1] = this.pos[i * 3 + 1]! + v.y * dt;
      this.pos[i * 3 + 2] = this.pos[i * 3 + 2]! + v.z * dt;
      if (na >= 1) this.pos[i * 3 + 1] = -1000;
    }
    (this.pts.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.pts.geometry.attributes.data as THREE.BufferAttribute).needsUpdate = true;
  }

  setPixelScale(h: number): void {
    (this.pts.material as THREE.ShaderMaterial).uniforms.uScale!.value = h * 0.22;
  }
}
