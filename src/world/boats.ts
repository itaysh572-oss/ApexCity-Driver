import * as THREE from 'three';

/**
 * Harbor life: a container ship moored under the cranes and a few small boats cruising loops
 * offshore, bobbing on the swell (the same three waves as the ocean shader, approximately).
 * Purely visual: no colliders, they stay in deep water.
 */
interface Boat {
  mesh: THREE.Group;
  wake: THREE.Mesh;
  cx: number;
  cz: number;
  rx: number;
  rz: number;
  speed: number; // radians per second along the loop
  phase: number;
  dir: number;
}

const WATER_Y = -0.55;

/** Rough swell height at (x, z), matching the ocean shader's waves well enough for bobbing. */
export function swellAt(x: number, z: number, t: number): number {
  const d1x = -0.33, d1z = -0.94, d2x = 0.148, d2z = -0.989, d3x = 0.514, d3z = -0.857;
  return 0.22 * Math.sin((d1x * x + d1z * z) * 0.075 + t * 0.9) + 0.12 * Math.sin((d2x * x + d2z * z) * 0.12 + t * 1.3) + 0.05 * Math.sin((d3x * x + d3z * z) * 0.2 + t * 1.9);
}

function smallBoat(hullColor: number, rng: () => number): THREE.Group {
  const g = new THREE.Group();
  const hullMat = new THREE.MeshStandardMaterial({ color: hullColor, roughness: 0.5, metalness: 0.1 });
  const deckMat = new THREE.MeshStandardMaterial({ color: 0xe8e2d4, roughness: 0.7 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x223344, roughness: 0.1, metalness: 0.6 });
  const L = 9 + rng() * 6;
  const W = L * 0.32;
  // hull: a box with a pointed bow
  const shape = new THREE.Shape();
  shape.moveTo(-W / 2, -L / 2);
  shape.lineTo(W / 2, -L / 2);
  shape.lineTo(W / 2, L * 0.2);
  shape.quadraticCurveTo(W / 2, L * 0.42, 0, L / 2);
  shape.quadraticCurveTo(-W / 2, L * 0.42, -W / 2, L * 0.2);
  shape.lineTo(-W / 2, -L / 2);
  const hullGeo = new THREE.ExtrudeGeometry(shape, { depth: 1.6, bevelEnabled: false });
  hullGeo.rotateX(-Math.PI / 2);
  hullGeo.translate(0, -0.6, 0);
  const hull = new THREE.Mesh(hullGeo, hullMat);
  g.add(hull);
  const deck = new THREE.Mesh(new THREE.BoxGeometry(W * 0.92, 0.1, L * 0.7), deckMat);
  deck.position.set(0, 1.0, -L * 0.1);
  g.add(deck);
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(W * 0.7, 1.4, L * 0.28), deckMat);
  cabin.position.set(0, 1.75, -L * 0.05);
  g.add(cabin);
  const glass = new THREE.Mesh(new THREE.BoxGeometry(W * 0.72, 0.6, L * 0.05), glassMat);
  glass.position.set(0, 2.0, L * 0.09);
  g.add(glass);
  for (const m of g.children) m.castShadow = true;
  return g;
}

function containerShip(): THREE.Group {
  const g = new THREE.Group();
  const L = 170;
  const W = 26;
  const hull = new THREE.Mesh(new THREE.BoxGeometry(W, 10, L), new THREE.MeshStandardMaterial({ color: 0x1d2b3a, roughness: 0.7 }));
  hull.position.y = 1.5;
  g.add(hull);
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(W + 0.1, 2, L + 0.1), new THREE.MeshStandardMaterial({ color: 0x8a1e1e, roughness: 0.7 }));
  stripe.position.y = -2.6;
  g.add(stripe);
  const bridge = new THREE.Mesh(new THREE.BoxGeometry(W * 0.8, 14, 12), new THREE.MeshStandardMaterial({ color: 0xe6e6e0, roughness: 0.6 }));
  bridge.position.set(0, 13.5, -L / 2 + 10);
  g.add(bridge);
  const colors = [0xc0392b, 0x2e86c1, 0x27ae60, 0xd68910, 0x7d3c98, 0x839192];
  const mats = colors.map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.6, metalness: 0.3 }));
  const geo = new THREE.BoxGeometry(2.44, 2.59, 12.2);
  // one instanced mesh per colour keeps the deck load to a handful of draw calls
  const slots: THREE.Vector3[][] = colors.map(() => []);
  let k = 0;
  for (let row = 0; row < 10; row++) {
    for (let col = 0; col < 8; col++) {
      const h = 1 + ((row * 7 + col * 3) % 4);
      for (let lvl = 0; lvl < h; lvl++) slots[k++ % colors.length]!.push(new THREE.Vector3(-W / 2 + 2.2 + col * 3, 6.5 + 1.3 + lvl * 2.6, -L / 2 + 26 + row * 13.2));
    }
  }
  const m4 = new THREE.Matrix4();
  slots.forEach((list, i) => {
    const im = new THREE.InstancedMesh(geo, mats[i]!, list.length);
    list.forEach((p, j) => im.setMatrixAt(j, m4.makeTranslation(p.x, p.y, p.z)));
    im.instanceMatrix.needsUpdate = true;
    g.add(im);
  });
  for (const m of g.children) {
    m.castShadow = true;
    m.receiveShadow = true;
  }
  return g;
}

export class Boats {
  group = new THREE.Group();
  private boats: Boat[] = [];
  private ship: THREE.Group;

  constructor() {
    let seed = 7;
    const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    this.ship = containerShip();
    this.ship.position.set(-900, WATER_Y, 905);
    this.ship.rotation.y = Math.PI / 2; // moored along the quay
    this.group.add(this.ship);
    const wakeMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, depthWrite: false });
    const loops: [number, number, number, number, number][] = [
      // cx, cz, rx, rz, speed
      [-760, 1080, 300, 110, 0.028],
      [-620, 1180, 240, 80, -0.034],
      [250, 1120, 420, 140, 0.022],
      [700, 1050, 260, 90, -0.03],
      [-150, 1300, 500, 120, 0.018],
    ];
    const hulls = [0xf4f4f0, 0x1f5f8b, 0xb03a2e, 0xf4f4f0, 0x2e4053];
    loops.forEach(([cx, cz, rx, rz, speed], i) => {
      const mesh = smallBoat(hulls[i]!, rng);
      const wakeGeo = new THREE.PlaneGeometry(3.5, 26);
      wakeGeo.rotateX(-Math.PI / 2); // flat, length along +Z
      const wake = new THREE.Mesh(wakeGeo, wakeMat);
      this.group.add(mesh, wake);
      this.boats.push({ mesh, wake, cx, cz, rx, rz, speed: Math.abs(speed), phase: rng() * Math.PI * 2, dir: Math.sign(speed) });
    });
  }

  update(t: number): void {
    // the ship rides the swell very slightly
    this.ship.position.y = WATER_Y + swellAt(-900, 905, t) * 0.15;
    for (const b of this.boats) {
      const a = b.phase + t * b.speed * b.dir;
      const x = b.cx + Math.cos(a) * b.rx;
      const z = b.cz + Math.sin(a) * b.rz;
      // heading along the loop's tangent
      const tx = -Math.sin(a) * b.rx * b.dir;
      const tz = Math.cos(a) * b.rz * b.dir;
      const yaw = Math.atan2(tx, tz);
      const y = WATER_Y + swellAt(x, z, t);
      b.mesh.position.set(x, y, z);
      b.mesh.rotation.set(Math.sin(t * 1.3 + b.phase) * 0.04, yaw, Math.sin(t * 0.9 + b.phase) * 0.05, 'YXZ');
      const fx = Math.sin(yaw);
      const fz = Math.cos(yaw);
      b.wake.position.set(x - fx * 18, WATER_Y + 0.35, z - fz * 18);
      b.wake.rotation.y = yaw;
    }
  }
}
