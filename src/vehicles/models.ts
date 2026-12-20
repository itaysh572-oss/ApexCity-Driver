import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

/**
 * Optional real 3D models. public/assets/manifest.json lists the files that exist:
 *   { "cars": { "rapace-moineau": "cars/rapace-moineau.glb" }, "props": {} }
 * A listed car replaces the procedural body (the procedural wheels stay, because physics drives them).
 * Model rules: glTF 2.0 binary (.glb), +Z forward, Y up, metres, no wheels in the mesh.
 * Materials whose name contains "paint" take the player's chosen colour.
 */
const cars = new Map<string, THREE.Object3D>();

export async function loadModelManifest(base = 'assets/'): Promise<number> {
  let manifest: { cars?: Record<string, string> } = {};
  try {
    const r = await fetch(base + 'manifest.json');
    if (r.ok) manifest = await r.json();
  } catch {
    return 0;
  }
  const loader = new GLTFLoader();
  const jobs = Object.entries(manifest.cars ?? {}).map(async ([id, path]) => {
    try {
      const g = await loader.loadAsync(base + path);
      cars.set(id, g.scene);
    } catch (e) {
      console.warn(`Model for ${id} could not be loaded, using the procedural car`, e);
    }
  });
  await Promise.all(jobs);
  return cars.size;
}

export function carModel(id: string): THREE.Object3D | null {
  return cars.get(id) ?? null;
}

/** Fit a model clone to the car's length and put its lowest point at `groundY`. */
export function fitModel(src: THREE.Object3D, length: number, groundY: number, paint: THREE.Material): THREE.Object3D {
  const m = src.clone(true);
  const box = new THREE.Box3().setFromObject(m);
  const size = box.getSize(new THREE.Vector3());
  const k = length / Math.max(0.01, size.z);
  m.scale.multiplyScalar(k);
  const b2 = new THREE.Box3().setFromObject(m);
  const c = b2.getCenter(new THREE.Vector3());
  m.position.set(-c.x, groundY - b2.min.y, -c.z);
  m.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = true;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    if (mats.some((x) => x.name.toLowerCase().includes('paint'))) mesh.material = paint;
  });
  return m;
}

/** Register a model from code (tests, mods). */
export function registerCarModel(id: string, obj: THREE.Object3D): void {
  cars.set(id, obj);
}
