import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { Rng } from '../core/rng';
import type { CityData, Poi } from './cityGen';
import { WATER_Z } from './cityGen';

/** Hand-placed landmarks: The Spire, pier + Ferris wheel, APEX CITY sign, stadium, docks, cranes, airstrip. */
export interface Landmarks {
  group: THREE.Group;
  spireLight: THREE.Mesh;
  ferris: THREE.Group;
  signMat: THREE.MeshStandardMaterial;
  neon: THREE.MeshStandardMaterial[];
  stadiumLights: THREE.MeshStandardMaterial;
  update(t: number, night: number): void;
}

function textTexture(text: string, w: number, h: number, font: string, color: string, bg = 'rgba(0,0,0,0)', glow?: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  g.fillStyle = bg;
  g.fillRect(0, 0, w, h);
  g.font = font;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  if (glow) {
    g.shadowColor = glow;
    g.shadowBlur = h * 0.12;
  }
  g.fillStyle = color;
  g.fillText(text, w / 2, h / 2 + h * 0.04);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

const AD_COPY: [string, string, string][] = [
  ['NORDVIK', 'SILENCE IS FAST', '#29f0ff'],
  ['KUROGANE', 'BORN SIDEWAYS', '#ff2b6a'],
  ['ZENITH', 'BEYOND THE APEX', '#ffd000'],
  ['FIZZ RUSH', 'TASTE THE VOLTAGE', '#7dff5a'],
  ['NEON FM 99.1', 'SYNTH ALL NIGHT', '#b04bff'],
  ['IRONHIDE', 'MORE CYLINDERS. MORE PROBLEMS.', '#ff7a1a'],
  ['VORTEX', 'ITALIAN FOR WOW', '#ff3355'],
  ['DEX GARAGE', 'WE FIX WHAT YOU BREAK', '#29f0ff'],
  ['PIXEL NOODLE', 'OPEN 24/7', '#ff5ad8'],
  ['BELLAMY', 'QUIETLY FURIOUS', '#e8d8b0'],
];

export function adTexture(i: number): THREE.CanvasTexture {
  const [brand, line, color] = AD_COPY[i % AD_COPY.length]!;
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const g = c.getContext('2d')!;
  const bg = g.createLinearGradient(0, 0, 512, 256);
  bg.addColorStop(0, '#0b0820');
  bg.addColorStop(1, '#1a0b30');
  g.fillStyle = bg;
  g.fillRect(0, 0, 512, 256);
  g.strokeStyle = color;
  g.lineWidth = 8;
  g.shadowColor = color;
  g.shadowBlur = 20;
  g.strokeRect(12, 12, 488, 232);
  g.fillStyle = color;
  g.font = 'bold 84px sans-serif';
  g.textAlign = 'center';
  g.fillText(brand, 256, 120);
  g.shadowBlur = 8;
  g.fillStyle = '#ffffff';
  g.font = '600 30px sans-serif';
  g.fillText(line, 256, 190);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function buildLandmarks(city: CityData, world: RAPIER.World, heightAt: (x: number, z: number) => number): Landmarks {
  const group = new THREE.Group();
  const rng = new Rng(5150);
  const neon: THREE.MeshStandardMaterial[] = [];
  const poi = (id: string) => city.pois.find((p) => p.id === id) as Poi;
  const addBox = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material, collide = true, yaw = 0) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    mesh.position.set(x, y, z);
    mesh.rotation.y = yaw;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    if (collide) {
      world.createCollider(
        RAPIER.ColliderDesc.cuboid(w / 2, h / 2, d / 2)
          .setTranslation(x, y, z)
          .setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw)),
      );
    }
    return mesh;
  };

  // ---------- The Spire ----------
  const sp = poi('spire');
  const glass = new THREE.MeshStandardMaterial({ color: 0x1c2a3a, metalness: 0.95, roughness: 0.08, envMapIntensity: 1.6 });
  const frame = new THREE.MeshStandardMaterial({ color: 0xbfc6d0, metalness: 0.8, roughness: 0.3 });
  const spireEdge = new THREE.MeshStandardMaterial({ color: 0x0a1020, emissive: 0x29f0ff, emissiveIntensity: 0 });
  neon.push(spireEdge);
  let y = 0;
  const tiers: [number, number][] = [
    [34, 110],
    [28, 90],
    [21, 70],
    [14, 50],
  ];
  for (const [w, h] of tiers) {
    addBox(w, h, w, sp.x, y + h / 2, sp.z, glass);
    addBox(w + 0.6, 1.2, w + 0.6, sp.x, y + h, sp.z, frame, false);
    for (const [sx, sz] of [
      [1, 1],
      [1, -1],
      [-1, 1],
      [-1, -1],
    ]) {
      const strip = new THREE.Mesh(new THREE.BoxGeometry(0.5, h, 0.5), spireEdge);
      strip.position.set(sp.x + (sx * w) / 2, y + h / 2, sp.z + (sz * w) / 2);
      group.add(strip);
    }
    y += h;
  }
  const needle = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 1.2, 55, 8), frame);
  needle.position.set(sp.x, y + 27, sp.z);
  group.add(needle);
  const spireLight = new THREE.Mesh(
    new THREE.SphereGeometry(1.4, 12, 8),
    new THREE.MeshStandardMaterial({ color: 0x330000, emissive: 0xff1010, emissiveIntensity: 6 }),
  );
  spireLight.position.set(sp.x, y + 56, sp.z);
  group.add(spireLight);

  // ---------- Pier + Ferris wheel ----------
  const pierX = 300;
  const pierZ0 = 790;
  const pierZ1 = 1080;
  const wood = new THREE.MeshStandardMaterial({ color: 0x8a6a4a, roughness: 0.85 });
  const deckY = 1.2;
  // Ramp from the boulevard onto the deck
  const rampLen = 14;
  const ramp = new THREE.Mesh(new THREE.BoxGeometry(12, 0.4, rampLen), wood);
  const rampAngle = Math.atan2(deckY, rampLen);
  ramp.rotation.x = -rampAngle;
  ramp.position.set(pierX, deckY / 2 - 0.1, pierZ0 + rampLen / 2);
  group.add(ramp);
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(6, 0.2, rampLen / 2 + 0.3)
      .setTranslation(ramp.position.x, ramp.position.y, ramp.position.z)
      .setRotation(new THREE.Quaternion().setFromEuler(ramp.rotation)),
  );
  addBox(12, 0.4, pierZ1 - pierZ0 - rampLen, pierX, deckY - 0.2, (pierZ0 + rampLen + pierZ1) / 2, wood);
  addBox(40, 0.4, 50, pierX, deckY - 0.2, pierZ1 + 20, wood);
  // piles
  const pileGeo = new THREE.CylinderGeometry(0.3, 0.3, 8, 6);
  for (let z = pierZ0 + 20; z < pierZ1 + 45; z += 12) {
    for (const sx of [-5, 5]) {
      const p = new THREE.Mesh(pileGeo, wood);
      p.position.set(pierX + sx, -3, z);
      group.add(p);
    }
  }
  // railings (visual + low colliders)
  for (const sx of [-6, 6]) addBox(0.2, 1.0, pierZ1 - pierZ0 - rampLen, pierX + sx, deckY + 0.5, (pierZ0 + rampLen + pierZ1) / 2, wood, true);
  const ferris = new THREE.Group();
  const R = 32;
  const steel = new THREE.MeshStandardMaterial({ color: 0xe8e8f0, metalness: 0.6, roughness: 0.35 });
  const rimNeon = new THREE.MeshStandardMaterial({ color: 0x220011, emissive: 0xff2b6a, emissiveIntensity: 0 });
  neon.push(rimNeon);
  const rim = new THREE.Mesh(new THREE.TorusGeometry(R, 0.5, 6, 48), rimNeon);
  const rim2 = rim.clone();
  rim.position.z = 1.5;
  rim2.position.z = -1.5;
  ferris.add(rim, rim2);
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.3, R * 2, 0.3), steel);
    spoke.rotation.z = a;
    ferris.add(spoke);
    const cab = new THREE.Mesh(new THREE.BoxGeometry(2.4, 2.4, 2.4), new THREE.MeshStandardMaterial({ color: new THREE.Color().setHSL(i / 16, 0.7, 0.55), roughness: 0.5 }));
    cab.position.set(Math.cos(a) * R, Math.sin(a) * R - 2, 0);
    cab.userData.cab = true;
    ferris.add(cab);
  }
  ferris.position.set(pierX, deckY + R + 4, pierZ1 + 25);
  ferris.rotation.y = Math.PI / 2;
  group.add(ferris);
  for (const sz of [-3, 3]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.8, R + 6, 8), steel);
    leg.position.set(pierX, deckY + (R + 6) / 2, pierZ1 + 25 + sz);
    group.add(leg);
  }

  // ---------- APEX CITY sign on the hillside ----------
  const signTex = textTexture('APEX CITY', 2048, 300, 'bold 260px sans-serif', '#ffffff', 'rgba(0,0,0,0)', '#29f0ff');
  const signMat = new THREE.MeshStandardMaterial({ map: signTex, transparent: true, emissive: 0xffffff, emissiveMap: signTex, emissiveIntensity: 0.15, side: THREE.DoubleSide, depthWrite: false });
  const sx = -480;
  const sz = -1010;
  const sy = heightAt(sx, sz);
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(140, 20.5), signMat);
  sign.position.set(sx, sy + 14, sz);
  sign.rotation.y = 0.25;
  group.add(sign);
  for (let i = 0; i < 9; i++) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.6, 14, 0.6), steel);
    const px = sx - 60 + i * 15;
    post.position.set(px, heightAt(px, sz) + 5, sz - 1 - (px - sx) * 0.25);
    group.add(post);
  }

  // ---------- Stadium ----------
  const st = poi('stadium');
  const concrete = new THREE.MeshStandardMaterial({ color: 0xc8c4bc, roughness: 0.8 });
  const stands = new THREE.Mesh(new THREE.CylinderGeometry(55, 62, 22, 40, 1, true), concrete);
  stands.position.set(st.x, 11, st.z);
  stands.material.side = THREE.DoubleSide;
  group.add(stands);
  const field = new THREE.Mesh(new THREE.CircleGeometry(54, 40), new THREE.MeshStandardMaterial({ color: 0x3a8a3a, roughness: 0.9 }));
  field.rotation.x = -Math.PI / 2;
  field.position.set(st.x, 0.2, st.z);
  group.add(field);
  world.createCollider(RAPIER.ColliderDesc.cylinder(11, 60).setTranslation(st.x, 11, st.z));
  const stadiumLights = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0 });
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const mx = st.x + Math.cos(a) * 64;
    const mz = st.z + Math.sin(a) * 64;
    addBox(1.2, 40, 1.2, mx, 20, mz, steel, true);
    const panel = new THREE.Mesh(new THREE.BoxGeometry(6, 3, 0.5), stadiumLights);
    panel.position.set(mx, 41, mz);
    panel.lookAt(st.x, 0, st.z);
    group.add(panel);
  }

  // ---------- Docks + cranes ----------
  const dockMat = new THREE.MeshStandardMaterial({ color: 0x8a8880, roughness: 0.9 });
  const dock = new THREE.Mesh(new THREE.BoxGeometry(820, 2, 120), dockMat);
  dock.position.set(-840, -0.88, 800);
  dock.receiveShadow = true;
  group.add(dock);
  world.createCollider(RAPIER.ColliderDesc.cuboid(410, 1, 60).setTranslation(-840, -0.88, 800));
  const craneMat = new THREE.MeshStandardMaterial({ color: 0xd8701a, roughness: 0.6, metalness: 0.3 });
  for (let i = 0; i < 5; i++) {
    const cx = -1150 + i * 150;
    const cz = 845;
    for (const lx of [-6, 6]) for (const lz of [-5, 5]) addBox(1.2, 38, 1.2, cx + lx, 19, cz + lz, craneMat, true);
    addBox(14, 2.5, 12, cx, 38, cz, craneMat, false);
    addBox(3, 2.5, 70, cx, 45, cz + 10, craneMat, false);
    addBox(4, 5, 5, cx, 49, cz - 8, craneMat, false);
  }
  // Container stacks on the docks (visual + collision as big boxes)
  const contColors = [0xc0392b, 0x2e86c1, 0x27ae60, 0xd68910, 0x7d3c98, 0x839192];
  const contGeo = new THREE.BoxGeometry(12.2, 2.59, 2.44);
  const contMats = contColors.map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.6, metalness: 0.3 }));
  const instPer = contColors.map(() => [] as THREE.Matrix4[]);
  for (let row = 0; row < 6; row++) {
    for (let col = 0; col < 18; col++) {
      if (rng.chance(0.3)) continue;
      const x = -1180 + col * 16 + (row % 2) * 4;
      const z = 770 + row * 9;
      const h = rng.int(1, 4);
      for (let k = 0; k < h; k++) {
        const ci = rng.int(0, contColors.length - 1);
        instPer[ci]!.push(new THREE.Matrix4().makeTranslation(x, 0.12 + k * 2.6 + 1.3, z));
      }
      world.createCollider(RAPIER.ColliderDesc.cuboid(6.1, (h * 2.6) / 2, 1.3).setTranslation(x, 0.12 + (h * 2.6) / 2, z));
    }
  }
  instPer.forEach((list, i) => {
    if (!list.length) return;
    const im = new THREE.InstancedMesh(contGeo, contMats[i]!, list.length);
    list.forEach((m, k) => im.setMatrixAt(k, m));
    im.castShadow = true;
    group.add(im);
  });

  // ---------- Airstrip ----------
  const a = city.airstrip;
  const runway = new THREE.Mesh(new THREE.PlaneGeometry(a.x1 - a.x0, a.z1 - a.z0), new THREE.MeshStandardMaterial({ map: runwayTexture(a.z1 - a.z0), roughness: 0.85 }));
  runway.rotation.x = -Math.PI / 2;
  runway.position.set((a.x0 + a.x1) / 2, 0.04, (a.z0 + a.z1) / 2);
  runway.receiveShadow = true;
  group.add(runway);
  const hangarMat = new THREE.MeshStandardMaterial({ color: 0x9aa2a8, roughness: 0.6, metalness: 0.4 });
  for (let i = 0; i < 3; i++) {
    const hx = a.x1 + 70;
    const hz = a.z0 + 120 + i * 120;
    const hangar = new THREE.Mesh(new THREE.CylinderGeometry(22, 22, 50, 20, 1, false, 0, Math.PI), hangarMat);
    hangar.rotation.z = Math.PI / 2;
    hangar.rotation.y = Math.PI / 2;
    hangar.position.set(hx, 0, hz);
    group.add(hangar);
    world.createCollider(RAPIER.ColliderDesc.cuboid(22, 11, 25).setTranslation(hx, 11, hz));
  }
  // control tower
  addBox(8, 30, 8, a.x0 - 50, 15, a.z0 + 60, concrete);
  addBox(12, 5, 12, a.x0 - 50, 32, a.z0 + 60, glass, false);

  // ---------- Neon billboards on downtown rooftops / avenues ----------
  let adIdx = 0;
  for (const b of city.blocks) {
    if (b.district !== 'downtown' || b.kind !== 'buildings' || !rng.chance(0.35)) continue;
    const tex = adTexture(adIdx++);
    const m = new THREE.MeshStandardMaterial({ map: tex, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.25, roughness: 0.4 });
    neon.push(m);
    const p0 = b.poly[0]!;
    const p1 = b.poly[1]!;
    const yaw = Math.atan2(p1.z - p0.z, -(p1.x - p0.x));
    const bx = (p0.x + p1.x) / 2;
    const bz = (p0.z + p1.z) / 2;
    const board = new THREE.Mesh(new THREE.PlaneGeometry(16, 8), m);
    board.position.set(bx, 10 + rng.range(0, 6), bz);
    board.rotation.y = yaw + Math.PI;
    group.add(board);
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.5, board.position.y, 0.5), frame);
    post.position.set(bx, board.position.y / 2, bz);
    group.add(post);
  }

  // ---------- Shop buildings with neon signs on the POI lots ----------
  const shopSigns: Record<string, [string, string]> = {
    dealer: ['APEX MOTORS', '#29f0ff'],
    tuning: ["DEX'S GARAGE", '#ffd000'],
    spray: ['SPRAY-N-GO', '#ff7a1a'],
    chop: ['CHOP SHOP', '#ff3355'],
    safehouse_oldtown: ['SAFEHOUSE', '#7dffa5'],
    safehouse_beach: ['SAFEHOUSE', '#7dffa5'],
  };
  const shopWall = new THREE.MeshStandardMaterial({ color: 0x3a3d44, roughness: 0.7, metalness: 0.2 });
  const shopGlass = new THREE.MeshStandardMaterial({ color: 0x223040, roughness: 0.05, metalness: 0.9 });
  for (const b of city.blocks) {
    if (b.kind !== 'poi' || !b.poi) continue;
    const key = b.poi === 'dealer' || b.poi === 'tuning' || b.poi === 'spray' || b.poi === 'chop' ? b.poi : b.poi.startsWith('safehouse') ? b.poi : null;
    if (!key) continue;
    const poiData = city.pois.find((pp) => pp.id === b.poi)!;
    const [label, color] = shopSigns[key]!;
    // building at the back of the lot, facing the road (poi.yaw points to the road)
    const fx = Math.sin(poiData.yaw);
    const fz = Math.cos(poiData.yaw);
    const depth = 14;
    const width = 26;
    const bx = b.cx - fx * 14;
    const bz = b.cz - fz * 14;
    const hgt = key === 'dealer' ? 10 : 7;
    addBox(width, hgt, depth, bx, 0.15 + hgt / 2, bz, key === 'dealer' ? shopGlass : shopWall, true, poiData.yaw);
    // roll-up door / glass front
    const door = new THREE.Mesh(new THREE.PlaneGeometry(10, 4.5), new THREE.MeshStandardMaterial({ color: key === 'dealer' ? 0x99ccee : 0x8a8f96, roughness: 0.4, metalness: 0.6, emissive: key === 'dealer' ? 0x335566 : 0x000000 }));
    door.position.set(bx + fx * (depth / 2 + 0.05), 2.4, bz + fz * (depth / 2 + 0.05));
    door.rotation.y = poiData.yaw;
    group.add(door);
    const tex = textTexture(label, 1024, 160, 'bold 120px sans-serif', color, 'rgba(0,0,0,0)', color);
    const m = new THREE.MeshStandardMaterial({ map: tex, transparent: true, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.4, depthWrite: false });
    neon.push(m);
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(18, 2.8), m);
    sign.position.set(bx + fx * (depth / 2 + 0.1), hgt + 0.15 - 1.8, bz + fz * (depth / 2 + 0.1));
    sign.rotation.y = poiData.yaw;
    group.add(sign);
  }

  // Ocean-side lighthouse on the far east pier for orientation
  addBox(6, 30, 6, 1180, 15, WATER_Z - 20, new THREE.MeshStandardMaterial({ color: 0xf2f2f2 }));

  const update = (t: number, night: number) => {
    (spireLight.material as THREE.MeshStandardMaterial).emissiveIntensity = Math.sin(t * 3) > 0.2 ? 8 : 0.3;
    ferris.rotation.z = t * 0.05;
    for (const c of ferris.children) if (c.userData.cab) c.rotation.z = -t * 0.05;
    for (const m of neon) m.emissiveIntensity = 0.25 + night * 2.2;
    rimNeon.emissiveIntensity = 0.2 + night * 3.5;
    spireEdge.emissiveIntensity = night * 3;
    signMat.emissiveIntensity = 0.1 + night * 1.6;
    stadiumLights.emissiveIntensity = night * 5;
  };
  return { group, spireLight, ferris, signMat, neon, stadiumLights, update };
}

function runwayTexture(len: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 2048;
  const g = c.getContext('2d')!;
  g.fillStyle = '#34363a';
  g.fillRect(0, 0, 256, 2048);
  g.fillStyle = 'rgba(255,255,255,0.85)';
  for (let y = 60; y < 2048 - 60; y += 60) g.fillRect(124, y, 8, 30);
  g.fillRect(16, 0, 6, 2048);
  g.fillRect(234, 0, 6, 2048);
  for (let k = 0; k < 8; k++) {
    g.fillRect(40 + k * 22, 20, 12, 70);
    g.fillRect(40 + k * 22, 2048 - 90, 12, 70);
  }
  g.font = 'bold 60px sans-serif';
  g.textAlign = 'center';
  g.fillText('09', 128, 180);
  g.save();
  g.translate(128, 1868);
  g.rotate(Math.PI);
  g.fillText('27', 0, 0);
  g.restore();
  void len;
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
