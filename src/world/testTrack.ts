import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';

/** Small test map (M1): asphalt pad, ramps, a slalom and a banked loop. Reachable via ?map=test. */
export function buildTestTrack(scene: THREE.Scene, world: RAPIER.World): { pos: THREE.Vector3; yaw: number } {
  const size = 900;
  const tex = gridTexture();
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(size / 20, size / 20);
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(size, size),
    new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85, metalness: 0 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);
  world.createCollider(RAPIER.ColliderDesc.cuboid(size / 2, 1, size / 2).setTranslation(0, -1, 0).setFriction(1));

  const rampMat = new THREE.MeshStandardMaterial({ color: 0xd8b04a, roughness: 0.7 });
  const addRamp = (x: number, z: number, yaw: number, len: number, height: number, width = 8) => {
    const angle = Math.atan2(height, len);
    const L = Math.hypot(len, height);
    const g = new THREE.BoxGeometry(width, 0.4, L);
    const m = new THREE.Mesh(g, rampMat);
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-angle, yaw, 0, 'YXZ'));
    m.quaternion.copy(q);
    m.position.set(x, height / 2 - 0.15, z);
    m.castShadow = true;
    m.receiveShadow = true;
    scene.add(m);
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(width / 2, 0.2, L / 2).setTranslation(m.position.x, m.position.y, m.position.z).setRotation(q),
    );
  };
  addRamp(0, 120, 0, 16, 3.2);
  addRamp(40, 200, 0, 22, 5.5, 10);
  addRamp(-60, 80, Math.PI / 4, 12, 2);
  addRamp(120, -40, Math.PI / 2, 18, 4);
  addRamp(-120, -120, -Math.PI / 3, 26, 7, 12);

  // Slalom cones (dynamic)
  const coneGeo = new THREE.ConeGeometry(0.3, 0.8, 10);
  const coneMat = new THREE.MeshStandardMaterial({ color: 0xff6a10, roughness: 0.6 });
  for (let i = 0; i < 14; i++) {
    const m = new THREE.Mesh(coneGeo, coneMat);
    m.castShadow = true;
    const x = -40 + (i % 2) * 6 - 3;
    const z = -30 - i * 14;
    m.position.set(x, 0.4, z);
    scene.add(m);
    const b = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, 0.4, z));
    world.createCollider(RAPIER.ColliderDesc.cone(0.4, 0.3).setDensity(30), b);
    (m as any).userData.body = b;
    dynamicProps.push({ mesh: m, body: b });
  }
  // Walls
  const wallMat = new THREE.MeshStandardMaterial({ color: 0x9aa4b0, roughness: 0.8 });
  const walls: [number, number, number, number][] = [
    [0, size / 2, size, 2],
    [0, -size / 2, size, 2],
    [size / 2, 0, 2, size],
    [-size / 2, 0, 2, size],
  ];
  for (const [x, z, w, d] of walls) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, 3, d), wallMat);
    m.position.set(x, 1.5, z);
    scene.add(m);
    world.createCollider(RAPIER.ColliderDesc.cuboid(w / 2, 1.5, d / 2).setTranslation(x, 1.5, z));
  }
  return { pos: new THREE.Vector3(0, 1.2, 0), yaw: 0 };
}

export const dynamicProps: { mesh: THREE.Object3D; body: RAPIER.RigidBody }[] = [];

function gridTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = '#3a3d42';
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 3000; i++) {
    const v = 50 + Math.random() * 20;
    g.fillStyle = `rgb(${v},${v},${v + 3})`;
    g.fillRect(Math.random() * 256, Math.random() * 256, 2, 2);
  }
  g.strokeStyle = 'rgba(255,255,255,0.25)';
  g.lineWidth = 2;
  g.strokeRect(0, 0, 256, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
