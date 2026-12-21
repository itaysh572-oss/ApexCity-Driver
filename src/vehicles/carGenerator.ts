import { carModel, fitModel } from './models';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { BodyParams, CarDef } from '../data/cars';

/**
 * Parametric procedural car generator.
 * Frame: origin at axle height, +Z forward, +X left, ground at y = -wheelRadius.
 * Builds a lower body and a greenhouse from extruded side profiles, then adds wheels, lights and kit parts.
 */
export type PaintFinish = 'gloss' | 'metallic' | 'matte' | 'pearl' | 'chrome';

export interface CarVisual {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  wheels: THREE.Group[]; // same order as Vehicle.wheels
  bodyMat: THREE.MeshPhysicalMaterial;
  brakeMat: THREE.MeshStandardMaterial;
  headMat: THREE.MeshStandardMaterial;
  sirenMats?: [THREE.MeshStandardMaterial, THREE.MeshStandardMaterial];
  underglow?: THREE.Mesh;
  def: CarDef;
}

const shared = {
  // tinted, see-through glass: the cabin (seats, wheel, dash) shows behind it
  glass: new THREE.MeshStandardMaterial({ color: 0x0b1118, metalness: 0.9, roughness: 0.06, envMapIntensity: 1.4, transparent: true, opacity: 0.9, depthWrite: false }),
  tire: new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 0.92, metalness: 0 }),
  rim: new THREE.MeshStandardMaterial({ color: 0xd4d8de, metalness: 0.85, roughness: 0.32 }),
  rimDark: new THREE.MeshStandardMaterial({ color: 0x2a2c30, metalness: 0.9, roughness: 0.35 }),
  trim: new THREE.MeshStandardMaterial({ color: 0x18191b, roughness: 0.6, metalness: 0.2 }),
  chrome: new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: 0.08 }),
  interior: new THREE.MeshStandardMaterial({ color: 0x23211f, roughness: 0.9 }),
  taxiSign: new THREE.MeshStandardMaterial({ color: 0xfff1a0, emissive: 0xffd040, emissiveIntensity: 0.6 }),
};

const paintCache = new Map<string, THREE.MeshPhysicalMaterial>();

export function paintMaterial(color: string, finish: PaintFinish = 'metallic'): THREE.MeshPhysicalMaterial {
  const key = color + finish;
  let m = paintCache.get(key);
  if (m) return m;
  // near-white paint plus clearcoat reflecting a bright sky blooms into a glowing blob: keep it just off white
  const col = new THREE.Color(color);
  const hsl = { h: 0, s: 0, l: 0 };
  col.getHSL(hsl);
  if (hsl.l > 0.78) col.setHSL(hsl.h, hsl.s, 0.78);
  const base = {
    color: col,
    clearcoat: 1,
    clearcoatRoughness: 0.06,
    metalness: 0.55,
    roughness: 0.32,
    envMapIntensity: 1.2,
  };
  if (finish === 'gloss') Object.assign(base, { metalness: 0.1, roughness: 0.25 });
  if (finish === 'matte') Object.assign(base, { metalness: 0.1, roughness: 0.75, clearcoat: 0 });
  if (finish === 'pearl') Object.assign(base, { metalness: 0.4, roughness: 0.2, iridescence: 0.6, sheen: 0.4 } as object);
  if (finish === 'chrome') Object.assign(base, { metalness: 1, roughness: 0.05, clearcoat: 0.3 });
  m = new THREE.MeshPhysicalMaterial(base);
  // a faint self-light of the paint colour, raised at night so cars keep their colour in the dark
  m.emissive = new THREE.Color(color);
  m.emissiveIntensity = lastNight > 0 ? lastNight * 0.1 : 0;
  paintCache.set(key, m);
  return m;
}

/** At night the sky environment is nearly black, so painted cars vanish; boost their reflections. */
let lastNight = -1;
export function setPaintNight(night: number): void {
  if (Math.abs(night - lastNight) < 0.01) return;
  lastNight = night;
  for (const m of paintCache.values()) {
    m.envMapIntensity = 1.2 + night * 7;
    m.emissiveIntensity = night * 0.16;
  }
}

interface Template {
  body: THREE.BufferGeometry; // painted parts
  glass: THREE.BufferGeometry;
  trim: THREE.BufferGeometry;
  chrome: THREE.BufferGeometry | null;
  interior: THREE.BufferGeometry | null;
  head: THREE.BufferGeometry;
  brake: THREE.BufferGeometry;
  tire: THREE.BufferGeometry;
  rim: THREE.BufferGeometry;
  wheelPos: THREE.Vector3[];
  wheelWidth: number;
  roofY: number;
}

const templates = new Map<string, Template>();

function profileShape(points: [number, number][]): THREE.Shape {
  // shape x = -z (see note above: rotating the extrusion by +90° about Y maps shape x to world -z)
  const s = new THREE.Shape();
  s.moveTo(-points[0]![0], points[0]![1]);
  for (let i = 1; i < points.length; i++) s.lineTo(-points[i]![0], points[i]![1]);
  s.closePath();
  return s;
}

function extrude(points: [number, number][], width: number, bevel: number): THREE.BufferGeometry {
  const g = new THREE.ExtrudeGeometry(profileShape(points), {
    depth: Math.max(0.05, width - bevel * 2),
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel * 0.8,
    bevelSegments: 3,
    steps: 1,
    curveSegments: 4,
  });
  g.translate(0, 0, -(width - bevel * 2) / 2);
  g.rotateY(Math.PI / 2);
  return g;
}

function smooth01(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

function box(w: number, h: number, d: number, x: number, y: number, z: number, rx = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rx) g.rotateX(rx);
  g.translate(x, y, z);
  return g;
}

function toNonIndexed(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  // keep only position/normal/uv so merges are compatible
  for (const name of Object.keys(n.attributes)) if (!['position', 'normal', 'uv'].includes(name)) n.deleteAttribute(name);
  if (!n.attributes.uv) {
    n.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((n.attributes.position!.count) * 2), 2));
  }
  n.clearGroups();
  return n;
}

function merge(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const g = mergeGeometries(list.map(toNonIndexed), false);
  if (!g) throw new Error('merge failed');
  return g;
}

/** Split a greenhouse geometry into glass (sides, windshield, rear window) and roof (painted). */
function splitGreenhouse(g: THREE.BufferGeometry): { glass: THREE.BufferGeometry; roof: THREE.BufferGeometry } {
  const ng = g.index ? g.toNonIndexed() : g;
  ng.computeVertexNormals();
  const pos = ng.attributes.position!;
  const glass: number[] = [];
  const roof: number[] = [];
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const n = new THREE.Vector3();
  for (let i = 0; i < pos.count; i += 3) {
    a.fromBufferAttribute(pos, i);
    b.fromBufferAttribute(pos, i + 1);
    c.fromBufferAttribute(pos, i + 2);
    n.subVectors(c, b).cross(a.clone().sub(b)).normalize();
    const target = n.y > 0.8 ? roof : glass;
    target.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  }
  const mk = (arr: number[]) => {
    const gg = new THREE.BufferGeometry();
    gg.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
    gg.computeVertexNormals();
    return gg;
  };
  return { glass: mk(glass), roof: mk(roof) };
}

function buildTemplate(def: CarDef): Template {
  const B: BodyParams = def.body;
  const r = B.wheelRadius;
  const L = B.length;
  const W = B.width;
  const H = B.height;
  const g0 = -r; // ground
  const bottom = g0 + 0.17;
  const beltY = g0 + B.belt * H;
  const roofY = g0 + H;
  const noseY = g0 + B.noseH * H;
  const tailY = g0 + B.tailH * H;
  const zf = L / 2;
  const zr = -L / 2;
  const zcf = zf - B.cabinFront * L;
  const zcr = zf - B.cabinRear * L;
  const style = B.style;

  // Windshield and rear-window rake by style
  const gh = roofY - beltY;
  const wsRake: Record<string, number> = {
    wedge: 1.9, coupe: 1.45, muscle: 1.15, sedan: 1.15, hatch: 1.2, wagon: 1.1, suv: 0.75, truck: 0.55, van: 0.35,
    bus: 0.15, limo: 1.0, convertible: 0.9, threewheeler: 0.9,
  };
  const rwRake: Record<string, number> = {
    wedge: 1.3, coupe: 1.5, muscle: 1.0, sedan: 0.9, hatch: 0.35, wagon: 0.15, suv: 0.2, truck: 0.15, van: 0.05,
    bus: 0.05, limo: 0.8, convertible: 0.5, threewheeler: 0.4,
  };
  const wsLen = Math.min(gh * (wsRake[style] ?? 1), (zcf - zcr) * 0.45);
  const rwLen = Math.min(gh * (rwRake[style] ?? 1), (zcf - zcr) * 0.4);

  // Lower body profile (front -> top -> rear -> bottom). Vans and buses stay slab-sided; everything
  // else gets a rounded nose, a crowned hood and rear deck, and soft corners, sampled from curves.
  const nose = Math.min(0.25, L * 0.06);
  const boxy = style === 'van' || style === 'bus';
  let lower: [number, number][];
  if (boxy) {
    lower = [
      [zf, bottom + 0.12],
      [zf, noseY - 0.05],
      [zf - nose, noseY],
      [zcf, beltY],
      [zcr, beltY],
      [zr + nose * 0.6, tailY],
      [zr, tailY - 0.08],
      [zr, bottom + 0.1],
      [zr + 0.25, bottom],
      [zf - 0.25, bottom],
    ];
  } else {
    const q = (a: [number, number], c: [number, number], b: [number, number], n: number, out: [number, number][], skipFirst = true) => {
      for (let i = skipFirst ? 1 : 0; i <= n; i++) {
        const t = i / n;
        const u = 1 - t;
        out.push([u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]]);
      }
    };
    const rf = Math.min(0.22, (noseY - bottom) * 0.45); // front corner radius
    const rr = Math.min(0.2, (tailY - bottom) * 0.4);
    const hoodStart: [number, number] = [zf - nose, noseY];
    const hoodEnd: [number, number] = [zcf + 0.05, beltY];
    const crown = Math.max(0.03, (beltY - noseY) * 0.3 + 0.03);
    const deckStart: [number, number] = [zcr, beltY];
    const deckEnd: [number, number] = [zr + nose * 0.6, tailY];
    lower = [[zf - 0.06, bottom + 0.04]];
    q([zf - 0.06, bottom + 0.04], [zf, bottom + 0.06], [zf, bottom + 0.16], 2, lower);
    lower.push([zf, noseY - rf]);
    q([zf, noseY - rf], [zf, noseY], hoodStart, 4, lower);
    q(hoodStart, [(hoodStart[0] + hoodEnd[0]) / 2, (hoodStart[1] + hoodEnd[1]) / 2 + crown], hoodEnd, 6, lower);
    lower.push(deckStart);
    q(deckStart, [(deckStart[0] + deckEnd[0]) / 2, (deckStart[1] + deckEnd[1]) / 2 + crown * 0.8], deckEnd, 5, lower);
    q(deckEnd, [zr, tailY], [zr, tailY - rr], 4, lower);
    lower.push([zr, bottom + 0.16]);
    q([zr, bottom + 0.16], [zr, bottom + 0.06], [zr + 0.08, bottom + 0.03], 2, lower);
    lower.push([zr + 0.3, bottom]);
    lower.push([zf - 0.3, bottom]);
  }
  // Cabin (greenhouse) profile
  let cabin: [number, number][] = [
    [zcf, beltY - 0.02],
    [zcf - wsLen, roofY],
    [zcr + rwLen, roofY],
    [zcr, beltY - 0.02],
  ];
  if (style !== 'bus' && style !== 'van' && style !== 'truck') {
    // rounded greenhouse: the windscreen and rear window curve into a slightly arched roof
    const quad = (a: [number, number], c: [number, number], b: [number, number], n: number, out: [number, number][]) => {
      for (let i = 1; i <= n; i++) {
        const t = i / n;
        const u = 1 - t;
        out.push([u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]]);
      }
    };
    const A: [number, number] = [zcf, beltY - 0.02];
    const T1: [number, number] = [zcf - wsLen, roofY];
    const T2: [number, number] = [zcr + rwLen, roofY];
    const Bk: [number, number] = [zcr, beltY - 0.02];
    const roofLen = T1[0] - T2[0];
    const r = Math.max(0.08, Math.min(0.32, roofLen * 0.28));
    const crown = Math.min(0.05, roofLen * 0.03);
    const lerp2 = (p: [number, number], q2: [number, number], t: number): [number, number] => [p[0] + (q2[0] - p[0]) * t, p[1] + (q2[1] - p[1]) * t];
    const pts: [number, number][] = [A];
    const P1 = lerp2(A, T1, 0.8);
    pts.push(P1);
    const R1: [number, number] = [T1[0] - r, roofY + crown * 0.6];
    quad(P1, T1, R1, 4, pts);
    const R2: [number, number] = [T2[0] + r, roofY + crown * 0.6];
    quad(R1, [(R1[0] + R2[0]) / 2, roofY + crown * 1.4], R2, 4, pts);
    const P2 = lerp2(Bk, T2, 0.78);
    quad(R2, T2, P2, 4, pts);
    pts.push(Bk);
    cabin = pts;
  }

  const bevel = style === 'bus' || style === 'van' ? 0.05 : 0.1;
  // the extrusion bevel pushes the nose and tail faces out by bevelSize: lamps and plates sit on that surface
  const FB = bevel * 0.8 + 0.006;
  const bodyParts: THREE.BufferGeometry[] = [extrude(lower, W, bevel)];
  const trim: THREE.BufferGeometry[] = [];
  const chrome: THREE.BufferGeometry[] = [];
  const interior: THREE.BufferGeometry[] = [];
  let glassGeo: THREE.BufferGeometry;

  if (B.roofless) {
    // Convertible: windshield frame + interior tub + seats
    const ws = box(W * 0.86, gh * 0.75, 0.05, 0, beltY + gh * 0.32, zcf - 0.15, -0.45);
    glassGeo = ws;
    interior.push(box(W * 0.8, 0.12, (zcf - zcr) * 0.9, 0, beltY - 0.05, (zcf + zcr) / 2));
    interior.push(box(0.5, 0.55, 0.15, W * 0.22, beltY + 0.15, zcr + 0.4));
    interior.push(box(0.5, 0.55, 0.15, -W * 0.22, beltY + 0.15, zcr + 0.4));
    chrome.push(box(W * 0.88, 0.04, 0.06, 0, beltY + gh * 0.68, zcf - 0.32));
  } else {
    const cab = extrude(cabin, W * 0.94, 0.05);
    const pos = cab.attributes.position!;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const t = Math.min(1, Math.max(0, (y - beltY) / gh));
      pos.setX(i, pos.getX(i) * (1 - B.taper * t));
    }
    const split = splitGreenhouse(cab);
    glassGeo = split.glass;
    bodyParts.push(split.roof);
    // B-pillars (body colored) to break up the glass
    const midZ = (zcf - wsLen * 0.5 + zcr + rwLen * 0.5) / 2;
    if (style !== 'bus') {
      const pw = W * 0.94 * (1 - B.taper * 0.5);
      bodyParts.push(box(pw + 0.02, gh * 0.95, 0.12, 0, beltY + gh * 0.48, style === 'limo' ? zcr + (zcf - zcr) * 0.66 : midZ));
      if (style === 'limo') bodyParts.push(box(pw + 0.02, gh * 0.95, 0.12, 0, beltY + gh * 0.48, zcr + (zcf - zcr) * 0.33));
    } else {
      for (let i = 1; i < 6; i++) {
        bodyParts.push(box(W * 0.95, gh * 0.95, 0.12, 0, beltY + gh * 0.48, zcr + ((zcf - zcr) * i) / 6));
      }
    }
  }

  // Bumpers, grille, side skirts
  trim.push(box(W * 0.98, 0.16, 0.12, 0, bottom + 0.1, zf - 0.02));
  trim.push(box(W * 0.98, 0.16, 0.12, 0, bottom + 0.1, zr + 0.02));
  // Brand face: each maker has its own grille and intakes, so cars read as a family
  const fh = noseY - bottom; // height of the front face
  const fy = bottom + fh * 0.45;
  const fz = zf + FB;
  const brand = def.brand.split(' ')[0]!;
  if (style === 'bus' || style === 'van') {
    trim.push(box(W * 0.5, Math.max(0.08, fh * 0.35), 0.04, 0, fy, fz));
  } else if (brand === 'Bellamy') {
    // tall upright chrome grille with vertical slats
    chrome.push(box(W * 0.3, fh * 0.62, 0.04, 0, fy + fh * 0.06, fz));
    for (let i = -3; i <= 3; i++) trim.push(box(0.025, fh * 0.55, 0.045, (i * W * 0.3) / 8, fy + fh * 0.06, fz + 0.004));
  } else if (brand === 'Ironhide') {
    // full-width grille split in the middle, chrome surround
    for (const sx of [1, -1]) trim.push(box(W * 0.36, fh * 0.32, 0.04, sx * W * 0.2, fy + fh * 0.08, fz));
    chrome.push(box(W * 0.78, 0.03, 0.045, 0, fy + fh * 0.26, fz + 0.002));
    chrome.push(box(0.05, fh * 0.34, 0.045, 0, fy + fh * 0.08, fz + 0.002));
  } else if (brand === 'Kurogane') {
    // thin upper slot and a big lower intake
    trim.push(box(W * 0.42, 0.05, 0.04, 0, fy + fh * 0.22, fz));
    trim.push(box(W * 0.62, fh * 0.3, 0.04, 0, bottom + fh * 0.22, fz));
  } else if (brand === 'Nordvik') {
    // no grille: a light bar across the nose and a small lower vent
    trim.push(box(W * 0.3, 0.05, 0.04, 0, bottom + fh * 0.2, fz));
  } else if (brand === 'Vortex') {
    // low centre intake and two big side intakes
    trim.push(box(W * 0.28, fh * 0.28, 0.04, 0, bottom + fh * 0.25, fz));
    for (const sx of [1, -1]) trim.push(box(W * 0.22, fh * 0.36, 0.04, sx * W * 0.34, bottom + fh * 0.3, fz));
  } else if (brand === 'Zenith') {
    // central splitter intake with a body-coloured blade
    trim.push(box(W * 0.7, fh * 0.34, 0.04, 0, bottom + fh * 0.24, fz));
    bodyParts.push(box(W * 0.06, fh * 0.34, 0.05, 0, bottom + fh * 0.24, fz + 0.004));
  } else if (brand === 'Atlas') {
    // big square grille with horizontal bars
    trim.push(box(W * 0.62, fh * 0.5, 0.04, 0, fy, fz));
    for (let i = 0; i < 4; i++) chrome.push(box(W * 0.6, 0.025, 0.045, 0, fy - fh * 0.18 + i * fh * 0.12, fz + 0.003));
  } else {
    // Rapace, Pipistrelle and others: narrow slot with a chrome badge
    trim.push(box(W * 0.46, Math.max(0.06, fh * 0.22), 0.04, 0, fy, fz));
    chrome.push(box(0.1, 0.06, 0.045, 0, fy + fh * 0.22, fz + 0.002));
  }
  trim.push(box(W * 1.005, 0.08, L * 0.55, 0, bottom + 0.04, 0));

  // Lights
  const head: THREE.BufferGeometry[] = [];
  const brake: THREE.BufferGeometry[] = [];
  const hy = noseY - 0.09;
  const ls = B.lightStyle ?? 'slim';
  if (ls === 'round') {
    for (const sx of [1, -1]) {
      const c = new THREE.CylinderGeometry(0.1, 0.1, 0.05, 12);
      c.rotateX(Math.PI / 2);
      c.translate(sx * W * 0.34, hy, zf + FB);
      head.push(c);
    }
  } else if (ls === 'popup') {
    for (const sx of [1, -1]) head.push(box(0.3, 0.06, 0.04, sx * W * 0.33, hy + 0.02, zf - 0.02));
  } else {
    const hw = ls === 'square' ? 0.28 : 0.38;
    const hh = ls === 'square' ? 0.14 : 0.07;
    for (const sx of [1, -1]) head.push(box(hw, hh, 0.04, sx * (W / 2 - hw / 2 - 0.08), hy, zf + FB));
  }
  if (def.brand.startsWith('Nordvik') && style !== 'bus' && style !== 'van') head.push(box(W * 0.7, 0.025, 0.04, 0, hy + 0.06, zf + 0.004));
  const ty = tailY - 0.12;
  const rz = zr - FB;
  const rb = def.brand.split(' ')[0]!;
  const wrap = (x: number, y: number, h: number) => brake.push(box(0.04, h, 0.2, x, y, zr + 0.1)); // light wrapping round the corner
  if (style === 'van' || style === 'bus' || style === 'suv') {
    for (const sx of [1, -1]) brake.push(box(0.12, 0.4, 0.04, sx * (W / 2 - 0.1), bottom + 0.55, rz));
  } else if (rb === 'Nordvik' || rb === 'Zenith' || (ls === 'slim' && (style === 'wedge' || style === 'coupe' || style === 'sedan'))) {
    // full-width light bar
    brake.push(box(W * 0.9, 0.06, 0.04, 0, ty, rz));
    for (const sx of [1, -1]) wrap(sx * (W / 2 - 0.02), ty, 0.06);
  } else if (rb === 'Kurogane') {
    // twin round lamps each side
    for (const sx of [1, -1])
      for (const k of [0, 1]) {
        const c = new THREE.CylinderGeometry(0.075, 0.075, 0.04, 12);
        c.rotateX(Math.PI / 2);
        c.translate(sx * (W / 2 - 0.16 - k * 0.2), ty, rz);
        brake.push(c);
      }
  } else if (rb === 'Ironhide') {
    // three-segment lamps each side, joined across by a dark panel
    for (const sx of [1, -1]) for (let k = 0; k < 3; k++) brake.push(box(0.13, 0.1, 0.04, sx * (W / 2 - 0.12 - k * 0.15), ty, rz));
    trim.push(box(W * 0.3, 0.12, 0.03, 0, ty, rz + 0.002));
  } else if (rb === 'Bellamy') {
    // tall L-shaped lamps and a chrome strip between them
    for (const sx of [1, -1]) {
      brake.push(box(0.1, 0.26, 0.04, sx * (W / 2 - 0.08), ty - 0.06, rz));
      brake.push(box(0.26, 0.06, 0.04, sx * (W / 2 - 0.2), ty + 0.04, rz));
      wrap(sx * (W / 2 - 0.02), ty - 0.06, 0.22);
    }
    chrome.push(box(W * 0.46, 0.03, 0.03, 0, ty + 0.04, rz - 0.002));
  } else if (rb === 'Vortex') {
    // thin slanted blades
    for (const sx of [1, -1]) {
      const bl = box(0.42, 0.04, 0.04, 0, 0, 0);
      bl.rotateZ(sx * 0.18);
      bl.translate(sx * (W / 2 - 0.26), ty, rz);
      brake.push(bl);
    }
  } else {
    for (const sx of [1, -1]) {
      brake.push(box(0.34, 0.12, 0.04, sx * (W / 2 - 0.22), ty, rz));
      wrap(sx * (W / 2 - 0.02), ty, 0.12);
    }
    trim.push(box(W * 0.36, 0.1, 0.03, 0, ty, rz + 0.002)); // garnish between the lamps
  }
  // rear diffuser / valance in dark plastic
  if (style !== 'bus' && style !== 'van') trim.push(box(W * 0.72, 0.1, 0.06, 0, bottom + 0.06, zr - FB + 0.02));

  // Kit parts

  const sp = B.spoiler ?? 'none';
  if (sp === 'lip') bodyParts.push(box(W * 0.8, 0.05, 0.18, 0, tailY + 0.02, zr + 0.12));
  if (sp === 'ducktail') bodyParts.push(box(W * 0.86, 0.08, 0.25, 0, tailY + 0.03, zr + 0.14, -0.35));
  if (sp === 'wing' || sp === 'gt') {
    const big = sp === 'gt';
    const wy = tailY + (big ? 0.34 : 0.2);
    bodyParts.push(box(W * (big ? 0.95 : 0.85), 0.04, big ? 0.32 : 0.24, 0, wy, zr + 0.25, 0.1));
    for (const sx of [1, -1]) {
      trim.push(box(0.05, wy - tailY, 0.12, sx * W * 0.3, tailY + (wy - tailY) / 2, zr + 0.25));
      if (big) bodyParts.push(box(0.03, 0.18, 0.4, sx * W * 0.475, wy + 0.02, zr + 0.25));
    }
  }
  // Sports kit: a front splitter and side skirts between the wheels
  const sporty = ['hot-hatch', 'sport', 'jdm', 'super', 'hyper', 'muscle', 'tuner', 'drift'].some((tg) => def.tags.includes(tg)) || !!B.flares;
  if (sporty && style !== 'bus' && style !== 'van' && style !== 'truck') {
    trim.push(box(W * 0.92, 0.035, 0.16, 0, bottom + 0.035, zf - FB + 0.06));
    for (const sx of [1, -1]) trim.push(box(0.07, 0.1, (zf - zr) * 0.42, sx * (W / 2 - 0.01), bottom + 0.09, (zf + zr) / 2));
  }
  if (B.scoop) {
    bodyParts.push(box(W * 0.32, 0.1, 0.6, 0, (noseY + beltY) / 2 + 0.04, (zf + zcf) / 2 - 0.05, 0.08));
    trim.push(box(W * 0.26, 0.06, 0.03, 0, (noseY + beltY) / 2 + 0.07, (zf + zcf) / 2 + 0.24));
  }
  if (style === 'truck') {
    trim.push(box(W * 0.84, 0.05, (zcr - zr) * 0.85, 0, tailY - 0.02, (zcr + zr) / 2));
  }
  if (def.tags.includes('taxi')) {
    // sign geometry is added as emissive later via chrome slot replacement (use taxi material on a separate mesh)
  }

  // Wheels
  const wheelbase = L * (style === 'bus' ? 0.62 : style === 'limo' ? 0.68 : 0.6);
  const track = W * 0.86;
  const wheelWidth = Math.min(0.32, 0.16 + r * 0.35) * (style === 'bus' ? 1.2 : 1);
  const travel = def.suspTravel;
  const wheelPos: THREE.Vector3[] =
    style === 'threewheeler'
      ? [
          new THREE.Vector3(0, travel * 0.5, wheelbase / 2),
          new THREE.Vector3(track / 2, travel * 0.5, -wheelbase / 2),
          new THREE.Vector3(-track / 2, travel * 0.5, -wheelbase / 2),
        ]
      : [
          new THREE.Vector3(track / 2, travel * 0.5, wheelbase / 2),
          new THREE.Vector3(-track / 2, travel * 0.5, wheelbase / 2),
          new THREE.Vector3(track / 2, travel * 0.5, -wheelbase / 2),
          new THREE.Vector3(-track / 2, travel * 0.5, -wheelbase / 2),
        ];
  // Wheel arches: dark boxes inset into the body sides behind each wheel
  for (const wp of wheelPos) {
    if (wp.x === 0) continue;
    const sx = Math.sign(wp.x);
    // a round wheel well (dark half-disc down to the sill) with a thin body-coloured lip around it
    const ar = r * 1.18;
    const well = new THREE.CylinderGeometry(ar, ar, 0.06, 12, 1, false, 0, Math.PI);
    well.rotateZ(Math.PI / 2); // axis along x, the half-disc now spans the upper half
    well.translate(sx * (W / 2 - 0.01), 0.0, wp.z);
    trim.push(well);
    const lip = new THREE.TorusGeometry(ar, B.flares ? 0.07 : 0.035, 4, 12, Math.PI);
    lip.rotateY(Math.PI / 2);
    lip.translate(sx * (W / 2 + (B.flares ? 0.04 : 0.015)), 0.0, wp.z);
    bodyParts.push(lip);
  }

  const tire = new THREE.CylinderGeometry(r, r, wheelWidth, 20, 1);
  tire.rotateZ(Math.PI / 2);
  const rimParts: THREE.BufferGeometry[] = [];
  // recessed barrel, five spokes standing proud of it, a polished lip on each face and a hub cap
  // sports cars run bigger rims with a thinner tyre sidewall
  const rk = sporty ? 0.76 : 0.66;
  const disc = new THREE.CylinderGeometry(r * rk, r * rk, wheelWidth * 0.72, 16, 1);
  disc.rotateZ(Math.PI / 2);
  rimParts.push(disc);
  for (let i = 0; i < 5; i++) {
    const s = new THREE.BoxGeometry(wheelWidth * 1.0, r * 0.13, r * rk * 1.85);
    s.rotateX((i / 5) * Math.PI);
    rimParts.push(s);
  }
  for (const sx of [1, -1]) {
    const lip = new THREE.TorusGeometry(r * (rk + 0.005), r * 0.045, 5, 22);
    lip.rotateY(Math.PI / 2);
    lip.translate((sx * wheelWidth) / 2, 0, 0);
    rimParts.push(lip);
  }
  const hub = new THREE.CylinderGeometry(r * 0.17, r * 0.2, wheelWidth * 1.08, 10, 1);
  hub.rotateZ(Math.PI / 2);
  rimParts.push(hub);

  // Cabin seen through the glass: dashboard, steering wheel (left-hand drive), seats
  if (!B.roofless && style !== 'bus') {
    const floorY = bottom + 0.18;
    const seatY = floorY + (beltY - floorY) * 0.35;
    const dashZ = zcf - wsLen * 0.35 - 0.12;
    interior.push(box(W * 0.84, 0.16, 0.34, 0, beltY - 0.04, dashZ));
    const sw = new THREE.TorusGeometry(0.16, 0.025, 5, 14);
    sw.rotateX(-0.35);
    sw.translate(W * 0.22, beltY + 0.06, dashZ - 0.3);
    interior.push(sw);
    // keep the seats inside the glasshouse: low cars get lower seat backs, set further forward
    const seatZ = Math.max(dashZ - 0.75, zcr + rwLen * 0.6 + 0.3);
    const backH = Math.max(0.25, Math.min(0.6, roofY - 0.12 - (seatY + 0.03)));
    for (const sx of [1, -1]) {
      interior.push(box(0.46, 0.12, 0.46, sx * W * 0.22, seatY, seatZ));
      const back = box(0.46, backH, 0.12, 0, 0, 0);
      back.rotateX(-0.2);
      back.translate(sx * W * 0.22, seatY + 0.03 + backH / 2, seatZ - 0.25);
      interior.push(back);
    }
    const rearRoom = seatZ - 0.55 - zcr;
    if (rearRoom > 0.5) {
      interior.push(box(W * 0.74, 0.12, 0.44, 0, seatY, seatZ - 0.9));
      interior.push(box(W * 0.74, 0.5, 0.12, 0, seatY + 0.3, seatZ - 1.15, -0.15));
    }
  }

  // Small details that make a box read as a car: mirrors, door seams and handles, plates, exhausts
  if (style !== 'bus') {
    const doorMid = (zcf + zcr) / 2;
    const fourDoor = style === 'sedan' || style === 'wagon' || style === 'suv' || style === 'limo' || style === 'hatch';
    for (const sx of [1, -1]) {
      const sideX = sx * (W / 2);
      // mirror: housing in body colour on a short dark stalk, just behind the A-pillar base
      {
        bodyParts.push(box(0.09, 0.1, 0.16, sideX + sx * 0.1, beltY + 0.09, zcf - 0.14));
        trim.push(box(0.12, 0.03, 0.05, sideX + sx * 0.04, beltY + 0.06, zcf - 0.14));
      }
      // door seams (thin dark lines) and chrome handles
      const seamH = Math.max(0.2, beltY - bottom - 0.14);
      const seamY = bottom + 0.1 + seamH / 2;
      const seams = fourDoor ? [zcf - 0.03, doorMid, zcr + 0.12] : [zcf - 0.03, doorMid - (zcf - zcr) * 0.18];
      if (style !== 'van') for (const z of seams) trim.push(box(0.012, seamH, 0.014, sideX + sx * 0.003, seamY, z));
      const handles = fourDoor ? [doorMid + 0.12, zcr + 0.24] : [doorMid - (zcf - zcr) * 0.18 + 0.14];
      for (const z of handles) chrome.push(box(0.025, 0.035, 0.17, sideX + sx * 0.006, beltY - 0.1, z));
    }
    // licence plates
    chrome.push(box(0.5, 0.12, 0.02, 0, bottom + 0.22, zf + FB + 0.006));
    chrome.push(box(0.5, 0.12, 0.02, 0, Math.min(tailY - 0.3, bottom + 0.36), zr - FB - 0.006));
    // exhaust tips (none on electric cars)
    if (def.sound !== 'ev') {
      const tips = def.tags.includes('muscle') || def.tags.includes('super') || def.tags.includes('hyper') ? [-0.32, -0.25, 0.25, 0.32] : [-0.3];
      for (const tx of tips) {
        const c = new THREE.CylinderGeometry(0.045, 0.045, 0.14, 8, 1, true);
        c.rotateX(Math.PI / 2);
        c.translate(tx * W, bottom + 0.08, zr - FB - 0.03);
        chrome.push(c);
      }
    }
  }

  // Plan-view shaping: pull the corners of nose and tail in, and round the shoulder line, so the
  // car reads as a car from above and from three-quarter views instead of as a box.
  const round = style !== 'bus' && style !== 'van' && style !== 'truck';
  const shape = (g: THREE.BufferGeometry): THREE.BufferGeometry => {
    if (!round) return g;
    const pos = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const z = pos.getZ(i);
      const y = pos.getY(i);
      const front = smooth01((z - (zf - 0.95)) / 0.95);
      const rear = smooth01(((zr + 0.75) - z) / 0.75);
      const shoulder = smooth01((y - (beltY - 0.26)) / 0.26) * (y < beltY + 0.05 ? 1 : 0);
      // rounded cross-section: the sill tucks in under the doors, so from behind it is not a box
      const sill = smooth01((bottom + 0.28 - y) / 0.28);
      pos.setX(i, pos.getX(i) * (1 - 0.11 * front * front - 0.1 * rear * rear - 0.06 * shoulder - 0.07 * sill));
    }
    return g;
  };

  return {
    body: shape(merge(bodyParts)),
    glass: shape(merge([glassGeo])),
    trim: shape(merge(trim)),
    chrome: chrome.length ? shape(merge(chrome)) : null,
    interior: interior.length ? merge(interior) : null,
    head: shape(merge(head)),
    brake: shape(merge(brake)),
    tire,
    rim: merge(rimParts),
    wheelPos,
    wheelWidth,
    roofY,
  };
}

function getTemplate(def: CarDef): Template {
  let t = templates.get(def.id);
  if (!t) templates.set(def.id, (t = buildTemplate(def)));
  return t;
}

export interface VisualOptions {
  color?: string;
  finish?: PaintFinish;
  rimDark?: boolean;
  shadows?: boolean;
  underglow?: string | null;
  police?: boolean;
}

export function createCarVisual(def: CarDef, opts: VisualOptions = {}): CarVisual {
  const t = getTemplate(def);
  const root = new THREE.Group();
  root.name = 'car:' + def.id;
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);
  const bodyMat = paintMaterial(opts.color ?? def.colors[0]!, opts.finish ?? 'metallic');
  const headMat = new THREE.MeshStandardMaterial({ color: 0xfff6e0, emissive: 0xfff2d0, emissiveIntensity: 0.4 });
  const brakeMat = new THREE.MeshStandardMaterial({ color: 0x5a0000, emissive: 0xff1010, emissiveIntensity: 0.3 });
  const add = (g: THREE.BufferGeometry, m: THREE.Material, cast = true) => {
    const mesh = new THREE.Mesh(g, m);
    mesh.castShadow = cast && opts.shadows !== false;
    mesh.receiveShadow = false;
    bodyGroup.add(mesh);
    return mesh;
  };
  add(t.body, bodyMat);
  add(t.glass, shared.glass);
  add(t.trim, shared.trim, false);
  if (t.chrome) add(t.chrome, shared.chrome, false);
  if (t.interior) add(t.interior, shared.interior, false);
  add(t.head, headMat, false);
  add(t.brake, brakeMat, false);

  let sirenMats: [THREE.MeshStandardMaterial, THREE.MeshStandardMaterial] | undefined;
  if (opts.police || def.tags.includes('police')) {
    const red = new THREE.MeshStandardMaterial({ color: 0x400000, emissive: 0xff0020, emissiveIntensity: 0 });
    const blue = new THREE.MeshStandardMaterial({ color: 0x000040, emissive: 0x2050ff, emissiveIntensity: 0 });
    sirenMats = [red, blue];
    const W = def.body.width;
    const bar1 = new THREE.Mesh(new THREE.BoxGeometry(W * 0.3, 0.1, 0.22), red);
    bar1.position.set(W * 0.17, t.roofY + 0.05, -0.1);
    const bar2 = new THREE.Mesh(new THREE.BoxGeometry(W * 0.3, 0.1, 0.22), blue);
    bar2.position.set(-W * 0.17, t.roofY + 0.05, -0.1);
    bodyGroup.add(bar1, bar2);
    // White doors livery
    const doors = new THREE.Mesh(
      new THREE.BoxGeometry(W * 1.01, def.body.height * 0.22, def.body.length * 0.42),
      paintMaterial('#f2f2f2', 'gloss'),
    );
    doors.position.set(0, -def.body.wheelRadius + def.body.height * 0.42, 0);
    bodyGroup.add(doors);
  }
  if (def.tags.includes('taxi')) {
    const sign = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.14, 0.2), shared.taxiSign);
    sign.position.set(0, t.roofY + 0.07, -0.1);
    bodyGroup.add(sign);
  }

  let underglow: THREE.Mesh | undefined;
  if (opts.underglow) {
    const m = new THREE.MeshBasicMaterial({
      color: opts.underglow,
      transparent: true,
      opacity: 0.55,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    underglow = new THREE.Mesh(new THREE.PlaneGeometry(def.body.width * 1.6, def.body.length * 1.2), m);
    underglow.rotation.x = -Math.PI / 2;
    underglow.position.y = -def.body.wheelRadius + 0.03;
    root.add(underglow);
  }

  const wheels: THREE.Group[] = [];
  for (const wp of t.wheelPos) {
    const pivot = new THREE.Group(); // steering + suspension
    pivot.position.copy(wp);
    const spin = new THREE.Group();
    const tire = new THREE.Mesh(t.tire, shared.tire);
    tire.castShadow = opts.shadows !== false;
    const rim = new THREE.Mesh(t.rim, opts.rimDark ? shared.rimDark : shared.rim);
    spin.add(tire, rim);
    pivot.add(spin);
    root.add(pivot);
    wheels.push(pivot);
  }
  const model = carModel(def.id);
  if (model) {
    // a real model replaces the procedural body; lights and wheels stay procedural
    for (const c of bodyGroup.children) if (c instanceof THREE.Mesh && c.material !== headMat && c.material !== brakeMat) c.visible = false;
    const groundY = Math.min(...t.wheelPos.map((w) => w.y)) - def.body.wheelRadius;
    bodyGroup.add(fitModel(model, def.body.length, groundY, bodyMat));
  }
  return { root, bodyGroup, wheels, bodyMat, brakeMat, headMat, sirenMats, underglow, def };
}

/** Swap the paint on an existing visual. */
export function repaint(v: CarVisual, color: string, finish: PaintFinish): void {
  const m = paintMaterial(color, finish);
  v.bodyGroup.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh && mesh.material === v.bodyMat) mesh.material = m;
  });
  v.bodyMat = m;
}

/** Update wheel transforms from simulation state. */
export function syncWheels(
  v: CarVisual,
  wheels: { steer: number; spin: number; compression: number; contact: boolean }[],
  travel: number,
): void {
  for (let i = 0; i < v.wheels.length && i < wheels.length; i++) {
    const p = v.wheels[i]!;
    const w = wheels[i]!;
    const base = travel * 0.5;
    const drop = w.contact ? travel - w.compression : travel;
    p.position.y = base - drop + travel * 0.5 - travel * 0.5;
    p.position.y = travel * 0.5 - drop;
    p.rotation.y = -w.steer;
    (p.children[0] as THREE.Group).rotation.x = w.spin;
  }
}
