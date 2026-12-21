import * as THREE from 'three';
import { Rng } from '../core/rng';
import type { DistrictId } from '../data/districts';
import type { Block } from './cityGen';

/**
 * Procedural buildings. Facades come from a 4x4 atlas where each tile is ONE window bay of ONE floor;
 * the shader repeats the tile across the wall (fract on UVs measured in bays/floors). Lit windows at
 * night are chosen per window by a hash, so no emissive texture is needed.
 */
export const TILE = {
  glassBlue: 0,
  glassTeal: 1,
  office: 2,
  brick: 3,
  stucco: 4,
  stuccoPink: 5,
  corrugated: 6,
  industrial: 7,
  hotel: 8,
  shop: 9,
  roof: 10,
  terracotta: 11,
  glassGold: 12,
  apartment: 13,
  darkPanel: 14,
  concrete: 15,
} as const;

export interface BuildingUniforms {
  uNight: { value: number };
  uTime: { value: number };
  uLitScale: { value: number };
}

export interface BuildingBox {
  // footprint corners (x,z) for colliders
  poly: { x: number; z: number }[];
  y0: number;
  y1: number;
}

/** 2x2 box-filtered mip chain (RGBA8), level 0 included. */
function buildMips(data: Uint8Array, size: number): { data: Uint8Array; width: number; height: number }[] {
  const out = [{ data, width: size, height: size }];
  let src = data;
  let n = size;
  while (n > 1) {
    const m = n >> 1;
    const dst = new Uint8Array(m * m * 4);
    for (let y = 0; y < m; y++)
      for (let x = 0; x < m; x++)
        for (let c = 0; c < 4; c++) {
          const i = (2 * y * n + 2 * x) * 4 + c;
          dst[(y * m + x) * 4 + c] = (src[i]! + src[i + 4]! + src[i + n * 4]! + src[i + n * 4 + 4]! + 2) >> 2;
        }
    out.push({ data: dst, width: m, height: m });
    src = dst;
    n = m;
  }
  return out;
}

/** Draw the facade atlas into a canvas. Alpha = window mask. */
export function createFacadeAtlas(): THREE.DataTexture {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = c.height = S * 4;
  const g = c.getContext('2d')!;
  const tile = (i: number, draw: (x: number, y: number) => void) => {
    const x = (i % 4) * S;
    const y = Math.floor(i / 4) * S;
    g.save();
    g.beginPath();
    g.rect(x, y, S, S);
    g.clip();
    draw(x, y);
    g.restore();
  };
  // helper: wall + window rect (window drawn with alpha mask later)
  const windows: { i: number; rects: [number, number, number, number][] }[] = [];
  const wall = (x: number, y: number, color: string, noise = 14) => {
    g.fillStyle = color;
    g.fillRect(x, y, S, S);
    const img = g.getImageData(x, y, S, S);
    for (let k = 0; k < img.data.length; k += 4) {
      const n = (Math.random() - 0.5) * noise;
      img.data[k] += n;
      img.data[k + 1] += n;
      img.data[k + 2] += n;
    }
    g.putImageData(img, x, y);
  };
  const glass = (x: number, y: number, w: number, h: number, top: string, bottom: string) => {
    const gr = g.createLinearGradient(x, y, x, y + h);
    gr.addColorStop(0, top);
    gr.addColorStop(1, bottom);
    g.fillStyle = gr;
    g.fillRect(x, y, w, h);
  };
  // 0 glass curtain blue
  tile(0, (x, y) => {
    wall(x, y, '#5a6a78', 6);
    glass(x + 6, y + 10, S - 12, S - 26, '#6d9ac4', '#22405e');
    g.fillStyle = '#8a98a6';
    g.fillRect(x, y + S - 16, S, 16);
    g.fillRect(x + S / 2 - 3, y, 6, S);
    windows.push({ i: 0, rects: [[6, 10, S - 12, S - 26]] });
  });
  // 1 glass teal
  tile(1, (x, y) => {
    wall(x, y, '#3a4a4a', 6);
    glass(x + 4, y + 6, S - 8, S - 20, '#5fb0b0', '#1d3c42');
    g.fillStyle = '#2a3436';
    g.fillRect(x, y + S - 14, S, 14);
    windows.push({ i: 1, rects: [[4, 6, S - 8, S - 20]] });
  });
  // 2 office grid
  tile(2, (x, y) => {
    wall(x, y, '#b9b4aa', 18);
    glass(x + 40, y + 50, S - 80, S - 110, '#7d97ad', '#2c3e50');
    g.fillStyle = 'rgba(0,0,0,0.25)';
    g.fillRect(x + 40, y + S - 60, S - 80, 6);
    windows.push({ i: 2, rects: [[40, 50, S - 80, S - 110]] });
  });
  // 3 brick
  tile(3, (x, y) => {
    wall(x, y, '#8a4a36', 10);
    g.strokeStyle = 'rgba(50,25,18,0.5)';
    g.lineWidth = 2;
    for (let r = 0; r < S; r += 16) {
      g.beginPath();
      g.moveTo(x, y + r);
      g.lineTo(x + S, y + r);
      g.stroke();
      for (let k = (r / 16) % 2 ? 0 : 16; k < S; k += 32) {
        g.beginPath();
        g.moveTo(x + k, y + r);
        g.lineTo(x + k, y + r + 16);
        g.stroke();
      }
    }
    g.fillStyle = '#d8cfc0';
    g.fillRect(x + 70, y + 60, S - 140, S - 100);
    glass(x + 78, y + 68, S - 156, S - 116, '#6a7f90', '#24313c');
    windows.push({ i: 3, rects: [[78, 68, S - 156, S - 116]] });
  });
  // 4 stucco warm with shutters
  const stucco = (i: number, color: string, shutter: string) =>
    tile(i, (x, y) => {
      wall(x, y, color, 16);
      g.fillStyle = shutter;
      g.fillRect(x + 50, y + 60, 34, 140);
      g.fillRect(x + S - 84, y + 60, 34, 140);
      glass(x + 84, y + 60, S - 168, 140, '#5f7486', '#22303c');
      g.fillStyle = 'rgba(255,255,255,0.5)';
      g.fillRect(x + 80, y + 200, S - 160, 8);
      windows.push({ i, rects: [[84, 60, S - 168, 140]] });
    });
  stucco(4, '#d9b98a', '#5a7a52');
  stucco(5, '#e3a6a0', '#3a6a8a');
  // 6 corrugated metal (no windows)
  tile(6, (x, y) => {
    wall(x, y, '#7c8790', 8);
    for (let k = 0; k < S; k += 12) {
      const gr = g.createLinearGradient(x + k, 0, x + k + 12, 0);
      gr.addColorStop(0, 'rgba(255,255,255,0.12)');
      gr.addColorStop(0.5, 'rgba(0,0,0,0.12)');
      gr.addColorStop(1, 'rgba(255,255,255,0.12)');
      g.fillStyle = gr;
      g.fillRect(x + k, y, 12, S);
    }
    g.fillStyle = 'rgba(120,60,30,0.18)';
    g.fillRect(x, y + S - 40, S, 40);
  });
  // 7 industrial concrete with high small window
  tile(7, (x, y) => {
    wall(x, y, '#9a978f', 20);
    glass(x + 60, y + 30, S - 120, 50, '#8aa0b0', '#3a4a58');
    g.fillStyle = 'rgba(0,0,0,0.15)';
    g.fillRect(x, y + S - 4, S, 4);
    windows.push({ i: 7, rects: [[60, 30, S - 120, 50]] });
  });
  // 8 beach hotel with balcony
  tile(8, (x, y) => {
    wall(x, y, '#f2ede2', 10);
    glass(x + 36, y + 40, S - 72, S - 100, '#7fb6d6', '#2a5672');
    g.fillStyle = '#ffffff';
    g.fillRect(x + 20, y + S - 64, S - 40, 14);
    g.fillStyle = 'rgba(200,200,200,0.9)';
    for (let k = 26; k < S - 20; k += 14) g.fillRect(x + k, y + S - 100, 3, 36);
    windows.push({ i: 8, rects: [[36, 40, S - 72, S - 110]] });
  });
  // 9 shopfront
  tile(9, (x, y) => {
    wall(x, y, '#2a2c30', 6);
    glass(x + 14, y + 70, S - 28, S - 84, '#8fb2c8', '#30404c');
    const colors = ['#d8433a', '#2a8ad8', '#e8b02a', '#3ab86a', '#b04bff'];
    g.fillStyle = colors[Math.floor(Math.random() * colors.length)]!;
    g.fillRect(x, y + 20, S, 40);
    windows.push({ i: 9, rects: [[14, 70, S - 28, S - 84]] });
  });
  // 10 roof gravel
  tile(10, (x, y) => wall(x, y, '#5d5b58', 40));
  // 11 terracotta roof tiles
  tile(11, (x, y) => {
    wall(x, y, '#a8502e', 18);
    g.strokeStyle = 'rgba(60,20,10,0.4)';
    g.lineWidth = 3;
    for (let r = 0; r < S; r += 20) {
      g.beginPath();
      g.moveTo(x, y + r);
      g.lineTo(x + S, y + r);
      g.stroke();
    }
  });
  // 12 gold glass
  tile(12, (x, y) => {
    wall(x, y, '#4a4232', 6);
    glass(x + 4, y + 6, S - 8, S - 18, '#d8b878', '#5a4520');
    windows.push({ i: 12, rects: [[4, 6, S - 8, S - 18]] });
  });
  // 13 apartment beige with two windows
  tile(13, (x, y) => {
    wall(x, y, '#cdbfa6', 16);
    glass(x + 30, y + 60, 80, 130, '#6f8496', '#283642');
    glass(x + S - 110, y + 60, 80, 130, '#6f8496', '#283642');
    g.fillStyle = '#e8e0d0';
    g.fillRect(x + 24, y + 190, 92, 8);
    g.fillRect(x + S - 116, y + 190, 92, 8);
    windows.push({ i: 13, rects: [[30, 60, 80, 130], [S - 110, 60, 80, 130]] });
  });
  // 14 dark modern panel
  tile(14, (x, y) => {
    wall(x, y, '#23262b', 8);
    glass(x + 20, y + 20, S - 40, S - 60, '#4a5a6a', '#141c24');
    g.fillStyle = '#3a3e44';
    g.fillRect(x, y + S - 30, S, 30);
    windows.push({ i: 14, rects: [[20, 20, S - 40, S - 60]] });
  });
  // 15 plain concrete
  tile(15, (x, y) => wall(x, y, '#a7a39b', 24));

  // Build an RGBA DataTexture: RGB from the canvas, A = window mask. (Writing alpha into the canvas
  // itself would destroy the colour, because canvases store premultiplied alpha.)
  const W = S * 4;
  const rgb = g.getImageData(0, 0, W, W).data;
  const mask = new Uint8Array(W * W);
  for (const w of windows) {
    const ox = (w.i % 4) * S;
    const oy = Math.floor(w.i / 4) * S;
    for (const [rx, ry, rw, rh] of w.rects) {
      for (let yy = ry; yy < ry + rh; yy++) for (let xx = rx; xx < rx + rw; xx++) mask[(oy + yy) * W + ox + xx] = 255;
    }
  }
  const data = new Uint8Array(W * W * 4);
  for (let y = 0; y < W; y++) {
    const srcRow = W - 1 - y; // flip so canvas top = texture top (v = 1)
    for (let x = 0; x < W; x++) {
      const si = (srcRow * W + x) * 4;
      const di = (y * W + x) * 4;
      data[di] = rgb[si]!;
      data[di + 1] = rgb[si + 1]!;
      data[di + 2] = rgb[si + 2]!;
      data[di + 3] = mask[srcRow * W + x]!;
    }
  }
  const t = new THREE.DataTexture(data, W, W, THREE.RGBAFormat);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  // Mip levels built on the CPU: some GPUs/drivers (and the headless test renderer) skip
  // glGenerateMipmap for sRGB data textures, and then the fine window mask sparkles at a distance.
  t.mipmaps = buildMips(data, W);
  t.generateMipmaps = false;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.needsUpdate = true;
  return t;
}

export function createBuildingMaterial(atlas: THREE.Texture, u: BuildingUniforms): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ map: atlas, roughness: 0.82, metalness: 0.05, transparent: false });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = u.uNight;
    shader.uniforms.uTime = u.uTime;
    shader.uniforms.uLitScale = u.uLitScale;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
         attribute vec4 aTile; // tileIndex, seed, litFraction, tint
         varying vec4 vTile;
         varying vec2 vBUv;`,
      )
      .replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
         vTile = aTile; vBUv = uv;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
         uniform float uNight; uniform float uTime; uniform float uLitScale;
         varying vec4 vTile; varying vec2 vBUv;
         float gWin = 0.0; float gLit = 0.0; vec3 gLitCol = vec3(1.0);
         float bHash(vec2 p){ p = mod(p, 4096.0); vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
         vec2 gCell = vec2(0.0); float gShade = 1.0;`,
      )
      .replace(
        '#include <map_fragment>',
        `float ti = floor(vTile.x + 0.5);
         vec2 tileOrigin = vec2(mod(ti, 4.0), 3.0 - floor(ti / 4.0)) * 0.25;
         vec2 cell = fract(vBUv);
         vec2 auv = tileOrigin + (cell * 0.96 + 0.02) * 0.25;
         vec4 tex = textureGrad(map, auv, dFdx(vBUv) * 0.24, dFdy(vBUv) * 0.24);
         vec3 c = tex.rgb;
         // per-building tint
         float tint = vTile.w;
         c *= mix(vec3(1.0), vec3(1.0 + 0.25 * sin(tint * 6.28), 1.0 + 0.2 * sin(tint * 9.1 + 1.0), 1.0 + 0.2 * sin(tint * 4.3 + 2.0)), 0.35);
         // far away / grazing angles: a pixel covers several windows, so use the average instead of
         // sampling the mask (which sparkles)
         float fp = max(length(dFdx(vBUv)), length(dFdy(vBUv)));
         float far = smoothstep(0.15, 0.5, fp);
         gWin = mix(tex.a, 0.42, far);
         // varyings that are constant per building still wobble slightly when interpolated: snap them
         float sd = floor(vTile.y * 997.0 + 0.5);
         vec2 winId = floor(vBUv + 0.001) + vec2(sd * 13.0, sd * 7.0);
         gCell = cell;
         float h = bHash(winId);
         gLit = step(1.0 - vTile.z * uLitScale * 0.75, h);
         float hc = bHash(winId + 3.7);
         gLitCol = hc < 0.62 ? vec3(1.0, 0.74, 0.42) : (hc < 0.9 ? vec3(0.72, 0.85, 1.0) : vec3(1.0, 0.6, 0.75));
         // interior: brighter ceiling, a curtain on some windows, dimmer far rooms
         float curtain = bHash(winId + 9.1) < 0.35 ? 0.45 : 1.0;
         gShade = (0.45 + 0.55 * smoothstep(0.1, 0.9, cell.y)) * curtain * mix(0.55, 1.0, bHash(winId + 5.3));
         gLit = mix(gLit, vTile.z * uLitScale * 0.75, far);
         gShade = mix(gShade, 0.6, far);
         gLitCol = mix(gLitCol, vec3(0.95, 0.8, 0.6), far);
         // ground darkening (fake AO) on lowest floor
         c *= 0.78 + 0.22 * smoothstep(0.0, 1.2, vBUv.y);
         // night: unlit windows look dark, lit ones get a little interior variation
         c = mix(c, c * mix(0.35, 1.0, 1.0 - gWin), uNight * 0.8);
         c *= mix(1.0, 0.5, uNight);
         diffuseColor.rgb *= c;`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
         roughnessFactor = mix(roughnessFactor, 0.06, gWin * (1.0 - uNight * 0.4));`,
      )
      .replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>
         metalnessFactor = mix(metalnessFactor, 0.85, gWin * (1.0 - uNight * 0.5));`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
         float flicker = 0.92 + 0.08 * sin(uTime * 3.0 + vTile.y * 50.0);
         totalEmissiveRadiance += gWin * gLit * uNight * gLitCol * 0.8 * gShade * flicker;`,
      );
  };
  return mat;
}

/** Accumulates building geometry (one buffer per chunk). */
export class BuildingBuilder {
  pos: number[] = [];
  nrm: number[] = [];
  uv: number[] = [];
  tile: number[] = [];
  idx: number[] = [];
  boxes: BuildingBox[] = [];

  private quad(
    a: number[],
    b: number[],
    c: number[],
    d: number[],
    uvs: number[],
    n: number[],
    tileAttr: number[],
  ): void {
    const base = this.pos.length / 3;
    this.pos.push(...a, ...b, ...c, ...d);
    for (let i = 0; i < 4; i++) {
      this.nrm.push(...n);
      this.tile.push(...tileAttr);
    }
    this.uv.push(...uvs);
    this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  /**
   * Extruded quad prism. poly: 4 corners (any orientation). bay = window bay width (m), floorH = m per floor.
   */
  prism(
    poly: { x: number; z: number }[],
    y0: number,
    y1: number,
    wallTile: number,
    roofTile: number,
    seed: number,
    lit: number,
    bay = 3.2,
    floorH = 3.4,
    collide = true,
    vOffset = 0,
  ): void {
    // ensure CCW (outward normals) — signed area in x/z
    let area = 0;
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i]!;
      const q = poly[(i + 1) % poly.length]!;
      area += p.x * q.z - q.x * p.z;
    }
    const P = area > 0 ? [...poly].reverse() : poly;
    const tint = ((seed % 1000) / 1000) * 0.999;
    const sd = (seed % 997) / 997;
    for (let i = 0; i < P.length; i++) {
      const p = P[i]!;
      const q = P[(i + 1) % P.length]!;
      const L = Math.hypot(q.x - p.x, q.z - p.z);
      const nx = (q.z - p.z) / L;
      const nz = -(q.x - p.x) / L;
      const bays = Math.max(1, Math.round(L / bay));
      const floors = (y1 - y0) / floorH;
      this.quad(
        [p.x, y0, p.z],
        [q.x, y0, q.z],
        [q.x, y1, q.z],
        [p.x, y1, p.z],
        [0, vOffset, bays, vOffset, bays, vOffset + floors, 0, vOffset + floors],
        [-nx, 0, -nz],
        [wallTile, sd, lit, tint],
      );
    }
    // roof
    const r = P;
    this.quad(
      [r[0]!.x, y1, r[0]!.z],
      [r[1]!.x, y1, r[1]!.z],
      [r[2]!.x, y1, r[2]!.z],
      [r[3]!.x, y1, r[3]!.z],
      [0, 0, 3, 0, 3, 3, 0, 3],
      [0, 1, 0],
      [roofTile, sd, 0, tint],
    );
    if (collide) this.boxes.push({ poly: P.map((p) => ({ x: p.x, z: p.z })), y0, y1 });
  }

  /** A plain band (cornice, ledge, parapet) around a footprint, pushed out by `out` metres. No collider. */
  ledge(poly: { x: number; z: number }[], y: number, h: number, out: number, seed: number, tile: number = TILE.concrete): void {
    this.prism(grow(poly, out), y, y + h, tile, TILE.roof, seed, 0, 50, 50, false);
  }

  /** Four-sided pyramid roof (tower crowns, pavilions). */
  pyramid(poly: { x: number; z: number }[], y: number, h: number, seed: number, tile: number = TILE.darkPanel): void {
    const cx = poly.reduce((a, p) => a + p.x, 0) / poly.length;
    const cz = poly.reduce((a, p) => a + p.z, 0) / poly.length;
    const t = [tile, (seed % 997) / 997, 0.15, 0.5];
    const apex = [cx, y + h, cz];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      for (const [p, q] of [
        [a, b],
        [b, a],
      ] as const) {
        const P = [p.x, y, p.z];
        const Q = [q.x, y, q.z];
        const v1 = new THREE.Vector3(Q[0]! - P[0]!, Q[1]! - P[1]!, Q[2]! - P[2]!);
        const v2 = new THREE.Vector3(apex[0]! - P[0]!, apex[1]! - P[1]!, apex[2]! - P[2]!);
        const n = v1.cross(v2).normalize();
        const base = this.pos.length / 3;
        this.pos.push(...P, ...Q, ...apex);
        for (let k = 0; k < 3; k++) {
          this.nrm.push(n.x, n.y, n.z);
          this.tile.push(...t);
        }
        this.uv.push(0, 0, 3, 0, 1.5, h / 3.4);
        this.idx.push(base, base + 1, base + 2);
      }
    }
  }

  /** Gable roof on top of a quad footprint at height y. */
  gable(poly: { x: number; z: number }[], y: number, h: number, seed: number, tile: number = TILE.terracotta): void {
    const P = poly;
    // ridge along the longer pair of edges
    const l01 = Math.hypot(P[1]!.x - P[0]!.x, P[1]!.z - P[0]!.z);
    const l12 = Math.hypot(P[2]!.x - P[1]!.x, P[2]!.z - P[1]!.z);
    const [a, b, c, d] = l01 >= l12 ? [P[0]!, P[1]!, P[2]!, P[3]!] : [P[1]!, P[2]!, P[3]!, P[0]!];
    const m1 = { x: (a.x + d.x) / 2, z: (a.z + d.z) / 2 };
    const m2 = { x: (b.x + c.x) / 2, z: (b.z + c.z) / 2 };
    const t = [tile, (seed % 997) / 997, 0, 0.5];
    const tri = (p: number[], q: number[], r: number[]) => {
      const base = this.pos.length / 3;
      const v1 = new THREE.Vector3(q[0]! - p[0]!, q[1]! - p[1]!, q[2]! - p[2]!);
      const v2 = new THREE.Vector3(r[0]! - p[0]!, r[1]! - p[1]!, r[2]! - p[2]!);
      const n = v1.cross(v2).normalize();
      this.pos.push(...p, ...q, ...r);
      for (let i = 0; i < 3; i++) {
        this.nrm.push(n.x, n.y, n.z);
        this.tile.push(...t);
      }
      this.uv.push(0, 0, 2, 0, 1, 1);
      this.idx.push(base, base + 1, base + 2);
    };
    const A = [a.x, y, a.z];
    const B = [b.x, y, b.z];
    const C = [c.x, y, c.z];
    const D = [d.x, y, d.z];
    const M1 = [m1.x, y + h, m1.z];
    const M2 = [m2.x, y + h, m2.z];
    // two slopes + two gable ends (both windings to be safe with orientation)
    for (const [p, q, r] of [
      [A, B, M2],
      [A, M2, M1],
      [C, D, M1],
      [C, M1, M2],
      [D, A, M1],
      [B, C, M2],
    ] as number[][][]) {
      tri(p!, q!, r!);
      tri(p!, r!, q!);
    }
  }

  build(): THREE.BufferGeometry | null {
    if (!this.pos.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('aTile', new THREE.Float32BufferAttribute(this.tile, 4));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

const lerp2 = (a: { x: number; z: number }, b: { x: number; z: number }, t: number) => ({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
/** Bilinear point inside quad q (u along edge 0-1, v along edge 0-3). */
export function quadPoint(q: { x: number; z: number }[], u: number, v: number) {
  const a = lerp2(q[0]!, q[1]!, u);
  const b = lerp2(q[3]!, q[2]!, u);
  return lerp2(a, b, v);
}
export function subQuad(q: { x: number; z: number }[], u0: number, u1: number, v0: number, v1: number) {
  return [quadPoint(q, u0, v0), quadPoint(q, u1, v0), quadPoint(q, u1, v1), quadPoint(q, u0, v1)];
}
function grow(q: { x: number; z: number }[], m: number) {
  return shrink(q, -m);
}
/** The edge of a footprint that faces away from a point (the street side of a lot), with its outward normal. */
function streetEdge(fp: { x: number; z: number }[], cx: number, cz: number) {
  let best = 0;
  let bd = -Infinity;
  for (let i = 0; i < fp.length; i++) {
    const a = fp[i]!;
    const b = fp[(i + 1) % fp.length]!;
    const d = Math.hypot((a.x + b.x) / 2 - cx, (a.z + b.z) / 2 - cz);
    if (d > bd) {
      bd = d;
      best = i;
    }
  }
  const a = fp[best]!;
  const b = fp[(best + 1) % fp.length]!;
  const L = Math.hypot(b.x - a.x, b.z - a.z) || 1;
  const mx = (a.x + b.x) / 2;
  const mz = (a.z + b.z) / 2;
  // outward normal: away from the footprint centre
  const fcx = fp.reduce((s, p) => s + p.x, 0) / fp.length;
  const fcz = fp.reduce((s, p) => s + p.z, 0) / fp.length;
  let nx = -(b.z - a.z) / L;
  let nz = (b.x - a.x) / L;
  if (nx * (mx - fcx) + nz * (mz - fcz) < 0) {
    nx = -nx;
    nz = -nz;
  }
  return { a, b, L, mx, mz, nx, nz, yaw: Math.atan2(nx, nz) };
}
function shrink(q: { x: number; z: number }[], m: number) {
  const cx = q.reduce((s, p) => s + p.x, 0) / q.length;
  const cz = q.reduce((s, p) => s + p.z, 0) / q.length;
  return q.map((p) => {
    const dx = cx - p.x;
    const dz = cz - p.z;
    const L = Math.hypot(dx, dz) || 1;
    return { x: p.x + (dx / L) * m, z: p.z + (dz / L) * m };
  });
}

/** Cut the corners of a quad: an octagon with corner cuts of k metres (towers with chamfered corners). */
function chamfer(q: { x: number; z: number }[], k: number) {
  const out: { x: number; z: number }[] = [];
  for (let i = 0; i < q.length; i++) {
    const p = q[i]!;
    const prev = q[(i + q.length - 1) % q.length]!;
    const next = q[(i + 1) % q.length]!;
    const lp = Math.hypot(prev.x - p.x, prev.z - p.z) || 1;
    const ln = Math.hypot(next.x - p.x, next.z - p.z) || 1;
    out.push({ x: p.x + ((prev.x - p.x) / lp) * k, z: p.z + ((prev.z - p.z) / lp) * k });
    out.push({ x: p.x + ((next.x - p.x) / ln) * k, z: p.z + ((next.z - p.z) / ln) * k });
  }
  return out;
}

const AWNING_COLORS = [0xb5342c, 0x2f6b4f, 0x24527a, 0xd9a527, 0x7a3b6e, 0xe8e0d0, 0x3a3a3a];

export interface ExtraProp {
  kind: 'container' | 'tank' | 'chimney' | 'antenna' | 'ac' | 'tree' | 'palm' | 'crane' | 'helipad' | 'bench' | 'fountain' | 'awning' | 'watertower' | 'fence' | 'mailbox' | 'planter' | 'bin' | 'rollerdoor' | 'roofchimney' | 'busstop';
  /** awning / fence: width along the wall (m) */
  w?: number;
  x: number;
  z: number;
  y: number;
  yaw: number;
  s: number;
  color?: number;
}

/** Fill one city block with buildings according to its district style. */
export function fillBlock(b: Block, bb: BuildingBuilder, extras: ExtraProp[]): void {
  const rng = new Rng(b.seed);
  // Building blocks keep a strip of pavement free inside the slab edge: pedestrians walk
  // their loop about 1.6 m from the kerb, and shop awnings and balconies hang over it.
  const q = b.kind === 'buildings' ? shrink(b.poly, 3.6) : b.poly;
  const SLAB = 0.15;
  const d: DistrictId = b.district;
  const lotsAlong = (n: number, m: number, fn: (lot: { x: number; z: number }[], i: number, j: number) => void) => {
    for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) fn(subQuad(q, i / n, (i + 1) / n, j / m, (j + 1) / m), i, j);
  };
  /** A small brick chimney poking out of a pitched roof just off the ridge. */
  const roofChimney = (fp: { x: number; z: number }[], top: number, gh: number) => {
    const l01 = Math.hypot(fp[1]!.x - fp[0]!.x, fp[1]!.z - fp[0]!.z);
    const l12 = Math.hypot(fp[2]!.x - fp[1]!.x, fp[2]!.z - fp[1]!.z);
    const along = rng.range(0.2, 0.8);
    const off = rng.pick([0.36, 0.64]);
    const p = l01 >= l12 ? quadPoint(fp, along, off) : quadPoint(fp, off, along);
    // roof height at 36% / 64% across is 72% of the gable height
    extras.push({ kind: 'roofchimney', x: p.x, z: p.z, y: top + gh * 0.72 - 0.5, yaw: Math.atan2(fp[1]!.x - fp[0]!.x, fp[1]!.z - fp[0]!.z), s: rng.range(0.85, 1.2) });
  };
  const w = Math.hypot(q[1]!.x - q[0]!.x, q[1]!.z - q[0]!.z);
  const h = Math.hypot(q[3]!.x - q[0]!.x, q[3]!.z - q[0]!.z);

  if (b.kind === 'park' || b.kind === 'plaza') {
    const n = b.kind === 'park' ? 10 : 4;
    for (let i = 0; i < n; i++) {
      const p = quadPoint(q, rng.range(0.1, 0.9), rng.range(0.1, 0.9));
      extras.push({ kind: d === 'beach' ? 'palm' : 'tree', x: p.x, z: p.z, y: SLAB, yaw: rng.range(0, 6.28), s: rng.range(0.8, 1.3) });
    }
    if (b.kind === 'plaza') {
      const c = quadPoint(q, 0.5, 0.5);
      extras.push({ kind: 'fountain', x: c.x, z: c.z, y: SLAB, yaw: 0, s: 1 });
    }
    for (let i = 0; i < 4; i++) {
      const p = quadPoint(q, rng.range(0.15, 0.85), rng.range(0.15, 0.85));
      extras.push({ kind: 'bench', x: p.x, z: p.z, y: SLAB, yaw: rng.pick([0, Math.PI / 2, Math.PI, -Math.PI / 2]), s: 1 });
    }
    return;
  }
  if (b.kind === 'lot') {
    // container yard
    lotsAlong(Math.max(2, Math.floor(w / 18)), Math.max(2, Math.floor(h / 8)), (lot, i, j) => {
      if (rng.chance(0.25)) return;
      const c = quadPoint(lot, 0.5, 0.5);
      const stack = rng.int(1, 4);
      const colors = [0xc0392b, 0x2e86c1, 0x27ae60, 0xd68910, 0x7d3c98, 0x839192, 0x1f618d];
      const yaw = Math.atan2(q[1]!.x - q[0]!.x, q[1]!.z - q[0]!.z) + Math.PI / 2;
      for (let k = 0; k < stack; k++) extras.push({ kind: 'container', x: c.x, z: c.z, y: SLAB + k * 2.6, yaw, s: 1, color: rng.pick(colors) });
      void i;
      void j;
    });
    return;
  }

  const shopTile = TILE.shop;
  if (b.kind === 'buildings' && (d === 'oldtown' || d === 'beach')) {
    // street trees in the pavement, close to the kerb, every 16 m or so
    const kerb = b.poly;
    const bc = quadPoint(kerb, 0.5, 0.5);
    for (let i = 0; i < 4; i++) {
      const a = kerb[i]!;
      const c2 = kerb[(i + 1) % 4]!;
      const L = Math.hypot(c2.x - a.x, c2.z - a.z);
      const ux = (c2.x - a.x) / L;
      const uz = (c2.z - a.z) / L;
      let nx = -uz;
      let nz = ux;
      if (nx * (bc.x - a.x) + nz * (bc.z - a.z) < 0) {
        nx = -nx;
        nz = -nz;
      }
      for (let t = 10 + rng.range(0, 4); t < L - 10; t += rng.range(14, 19)) {
        extras.push({ kind: d === 'beach' && b.cz > 600 ? 'palm' : 'tree', x: a.x + ux * t + nx * 0.75, z: a.z + uz * t + nz * 0.75, y: SLAB, yaw: rng.range(0, 6.28), s: rng.range(0.7, 0.95) });
      }
    }
  }
  if (d === 'downtown') {
    // street furniture along the kerb: planters with shrubs and litter bins
    const kerb = b.poly;
    for (let i = 0; i < 4; i++) {
      const a = kerb[i]!;
      const c2 = kerb[(i + 1) % 4]!;
      const L = Math.hypot(c2.x - a.x, c2.z - a.z);
      const ux = (c2.x - a.x) / L;
      const uz = (c2.z - a.z) / L;
      const bc = quadPoint(kerb, 0.5, 0.5);
      let nx = -uz;
      let nz = ux;
      if (nx * (bc.x - a.x) + nz * (bc.z - a.z) < 0) {
        nx = -nx;
        nz = -nz;
      }
      // a bus shelter facing the road on one side of most blocks, halfway along
      const stopAt = i === b.seed % 4 && L > 50 ? L / 2 : -100;
      if (stopAt > 0) extras.push({ kind: 'busstop', x: a.x + ux * stopAt + nx * 1.3, z: a.z + uz * stopAt + nz * 1.3, y: SLAB, yaw: Math.atan2(-nx, -nz), s: 1 });
      for (let t = 9; t < L - 9; t += 13) {
        if (Math.abs(t - stopAt) < 5) continue;
        const kind = (Math.round(t / 13) + i) % 3 === 2 ? 'bin' : 'planter';
        extras.push({ kind, x: a.x + ux * t + nx * 0.8, z: a.z + uz * t + nz * 0.8, y: SLAB, yaw: Math.atan2(ux, uz), s: 1 });
      }
    }
    const tower = rng.chance(0.3);
    const n = tower ? 1 : rng.int(1, 2);
    const m = tower ? 1 : 2;
    lotsAlong(n, m, (lot) => {
      const fp = shrink(lot, rng.range(1.5, 4));
      const floors = rng.int(8, 46) + (Math.hypot(b.cx, b.cz + 60) < 220 ? rng.int(5, 25) : 0);
      const fh = 3.6;
      const tile = rng.pick([TILE.glassBlue, TILE.glassTeal, TILE.office, TILE.glassGold, TILE.darkPanel, TILE.office]);
      const seed = rng.int(0, 1e6);
      const lit = rng.range(0.25, 0.6);
      bb.prism(fp, SLAB, SLAB + fh, shopTile, TILE.roof, seed, 0.85, 4.0, fh);
      bb.ledge(fp, SLAB + fh, 0.35, 0.9, seed); // street-level canopy over the shops
      let y = SLAB + fh;
      // setback tiers, each capped by a cornice
      const tiers = floors > 25 ? rng.int(2, 3) : floors > 14 && rng.chance(0.5) ? 2 : 1;
      let cur4 = fp;
      // some towers have their corners cut (an octagonal plan) above the podium
      const sideMin = Math.min(Math.hypot(fp[1]!.x - fp[0]!.x, fp[1]!.z - fp[0]!.z), Math.hypot(fp[2]!.x - fp[1]!.x, fp[2]!.z - fp[1]!.z));
      const cut = floors > 18 && rng.chance(0.3) ? sideMin * rng.range(0.14, 0.24) : 0;
      let cur = cut ? chamfer(fp, cut) : fp;
      for (let t = 0; t < tiers; t++) {
        const tFloors = Math.round(floors / tiers);
        const yTop = y + tFloors * fh;
        bb.prism(cur, y, yTop, tile, TILE.roof, seed, lit, 3.2, fh, true, (y - SLAB) / fh);
        bb.ledge(cur, yTop - 0.2, 0.7, 0.3, seed);
        y = yTop;
        const inset = rng.range(2, 5);
        cur = shrink(cur, inset);
        cur4 = shrink(cur4, inset);
      }
      let top = y;
      const c = quadPoint(fp, 0.5, 0.5);
      const crowned = floors > 22 && rng.chance(0.35);
      if (crowned) {
        // a crown: pyramid roof with a spire
        const ch = rng.range(6, 16);
        bb.pyramid(cur, top + 0.5, ch, seed, rng.pick([TILE.darkPanel, TILE.glassGold, TILE.glassTeal]));
        top += ch;
        extras.push({ kind: 'antenna', x: c.x, z: c.z, y: top - 1, yaw: 0, s: rng.range(0.4, 0.9) });
      } else {
        const roll = rng.next();
        if (roll < 0.4) extras.push({ kind: 'antenna', x: c.x, z: c.z, y: top, yaw: 0, s: rng.range(0.6, 1.6) });
        else if (roll < 0.58) extras.push({ kind: 'helipad', x: c.x, z: c.z, y: top, yaw: 0, s: 1 });
        else if (roll < 0.75) extras.push({ kind: 'watertower', x: c.x, z: c.z, y: top, yaw: rng.range(0, 3), s: 1.3 });
      }
      for (let k = 0, nAc = crowned ? 0 : rng.int(1, 4); k < nAc; k++) {
        const p = quadPoint(cur4, rng.range(0.25, 0.75), rng.range(0.25, 0.75));
        extras.push({ kind: 'ac', x: p.x, z: p.z, y: y, yaw: 0, s: 1 });
      }
    });
    return;
  }
  if ((d === 'beach' && b.cz < 650 && rng.chance(0.5)) || (d === 'oldtown' && rng.chance(0.15))) {
    // suburb: detached houses with pitched roofs, front yards, fences and a tree each
    const nu = Math.max(1, Math.min(5, Math.round(w / 19)));
    const nv = Math.max(1, Math.min(3, Math.round(h / 19)));
    lotsAlong(nu, nv, (lot) => {
      const fp = shrink(lot, rng.range(5.5, 8.5));
      const floors = rng.int(1, 2);
      const fh = 3.1;
      const sd = rng.int(0, 1e6);
      const tile = rng.pick([TILE.stucco, TILE.stuccoPink, TILE.brick, TILE.hotel, TILE.apartment]);
      const top = SLAB + floors * fh;
      bb.prism(fp, SLAB, top, tile, TILE.roof, sd, rng.range(0.3, 0.6), 3.0, fh);
      bb.ledge(fp, top - 0.1, 0.2, 0.25, sd);
      const gh = rng.range(2.2, 3.4);
      bb.gable(fp, top, gh, sd);
      if (rng.chance(0.65)) roofChimney(fp, top, gh);
      // fence round the lot, a tree and a mailbox at the front
      const edgeLot = shrink(lot, 0.6);
      for (let k = 0; k < 4; k++) {
        const a = edgeLot[k]!;
        const bq = edgeLot[(k + 1) % 4]!;
        extras.push({ kind: 'fence', x: (a.x + bq.x) / 2, z: (a.z + bq.z) / 2, y: SLAB, yaw: Math.atan2(bq.x - a.x, bq.z - a.z), s: 1, w: Math.hypot(bq.x - a.x, bq.z - a.z) });
      }
      const t = quadPoint(lot, rng.pick([0.15, 0.85]), rng.pick([0.15, 0.85]));
      extras.push({ kind: 'tree', x: t.x, z: t.z, y: SLAB, yaw: rng.range(0, 6.28), s: rng.range(0.8, 1.2) });
      const st = streetEdge(lot, b.cx, b.cz);
      extras.push({ kind: 'mailbox', x: st.mx - st.nx * 1.2, z: st.mz - st.nz * 1.2, y: SLAB, yaw: st.yaw, s: 1 });
    });
    return;
  }
  if (d === 'oldtown' || (d === 'beach' && b.cz < 650)) {
    // Perimeter row houses with an inner courtyard
    const nU = Math.max(2, Math.round(w / 11));
    const nV = Math.max(2, Math.round(h / 11));
    const depth = Math.min(0.35, 10 / Math.min(w, h));
    for (let i = 0; i < nU; i++) {
      for (let j = 0; j < nV; j++) {
        const edgeU = i === 0 || i === nU - 1;
        const edgeV = j === 0 || j === nV - 1;
        if (!edgeU && !edgeV) continue;
        const u0 = i / nU;
        const u1 = (i + 1) / nU;
        const v0 = j / nV;
        const v1 = (j + 1) / nV;
        const lot = subQuad(q, edgeU ? (i === 0 ? 0 : 1 - depth) : u0, edgeU ? (i === 0 ? depth : 1) : u1, edgeV ? (j === 0 ? 0 : 1 - depth) : v0, edgeV ? (j === 0 ? depth : 1) : v1);
        if (rng.chance(0.08)) continue;
        const fp = shrink(lot, 0.3);
        const floors = d === 'beach' ? rng.int(1, 3) : rng.int(2, 5);
        const fh = 3.2;
        const tile = d === 'beach' ? rng.pick([TILE.hotel, TILE.stuccoPink, TILE.apartment]) : rng.pick([TILE.stucco, TILE.stuccoPink, TILE.brick, TILE.apartment, TILE.stucco]);
        const seed = rng.int(0, 1e6);
        const top = SLAB + floors * fh;
        const shop = rng.chance(0.6);
        bb.prism(fp, SLAB, SLAB + fh, shop ? shopTile : tile, TILE.roof, seed, 0.6, 3.4, fh);
        bb.prism(fp, SLAB + fh, top, tile, TILE.roof, seed, rng.range(0.2, 0.55), 3.0, fh, true, 1);
        bb.ledge(fp, SLAB + fh - 0.1, 0.22, 0.14, seed); // string course over the ground floor
        bb.ledge(fp, top - 0.3, 0.4, 0.28, seed); // cornice
        const st = streetEdge(fp, b.cx, b.cz);
        if (shop && st.L > 3) {
          extras.push({ kind: 'awning', x: st.mx + st.nx * 0.05, z: st.mz + st.nz * 0.05, y: SLAB + fh - 0.45, yaw: st.yaw, s: 1, w: Math.min(st.L * 0.8, 7), color: rng.pick(AWNING_COLORS) });
        }
        if (floors >= 2 && st.L > 4 && rng.chance(0.55)) {
          // balconies on the street side, one per upper floor
          const bw = Math.min(st.L * 0.5, 4.2);
          const ex = st.b.x - st.a.x;
          const ez = st.b.z - st.a.z;
          const ux = ex / st.L;
          const uz = ez / st.L;
          for (let k = 1; k < floors; k++) {
            const by = SLAB + k * fh + 0.05;
            const c0 = { x: st.mx - ux * bw / 2, z: st.mz - uz * bw / 2 };
            const c1 = { x: st.mx + ux * bw / 2, z: st.mz + uz * bw / 2 };
            const out = 1.1;
            const slab = [c0, c1, { x: c1.x + st.nx * out, z: c1.z + st.nz * out }, { x: c0.x + st.nx * out, z: c0.z + st.nz * out }];
            bb.prism(slab, by, by + 0.16, TILE.concrete, TILE.concrete, seed, 0, 50, 50, false);
            const rail = [
              { x: c0.x + st.nx * (out - 0.06), z: c0.z + st.nz * (out - 0.06) },
              { x: c1.x + st.nx * (out - 0.06), z: c1.z + st.nz * (out - 0.06) },
              { x: c1.x + st.nx * out, z: c1.z + st.nz * out },
              { x: c0.x + st.nx * out, z: c0.z + st.nz * out },
            ];
            bb.prism(rail, by + 0.16, by + 1.0, TILE.concrete, TILE.concrete, seed + 7, 0, 50, 50, false);
          }
        }
        if (d === 'oldtown' && rng.chance(0.7)) {
          const gh = rng.range(1.8, 3);
          bb.gable(fp, top, gh, seed);
          if (rng.chance(0.55)) roofChimney(fp, top, gh);
        }
        else if (rng.chance(d === 'oldtown' ? 0.15 : 0.08)) {
          const p = quadPoint(fp, rng.range(0.3, 0.7), rng.range(0.3, 0.7));
          extras.push({ kind: 'watertower', x: p.x, z: p.z, y: top, yaw: rng.range(0, 3), s: 0.8 });
        }
      }
    }
    // courtyard tree
    const c = quadPoint(q, 0.5, 0.5);
    extras.push({ kind: d === 'beach' ? 'palm' : 'tree', x: c.x, z: c.z, y: SLAB, yaw: 0, s: 1.2 });
    return;
  }
  if (d === 'beach') {
    // Hotels near the boulevard
    lotsAlong(Math.max(1, Math.round(w / 45)), 1, (lot) => {
      const fp = shrink(lot, rng.range(3, 7));
      const floors = rng.int(5, 16);
      const fh = 3.3;
      const seed = rng.int(0, 1e6);
      bb.prism(fp, SLAB, SLAB + fh, shopTile, TILE.roof, seed, 0.8, 4, fh);
      const top = SLAB + (floors + 1) * fh;
      bb.prism(fp, SLAB + fh, top, rng.pick([TILE.hotel, TILE.hotel, TILE.stuccoPink, TILE.glassTeal]), TILE.roof, seed, rng.range(0.3, 0.6), 3.2, fh, true, 1);
      bb.ledge(fp, SLAB + fh - 0.1, 0.3, 1.6, seed); // entrance canopy all round
      if (rng.chance(0.65)) {
        // wrap-around balconies on every floor: a slab and a solid parapet
        for (let k = 2; k <= floors; k++) {
          const y = SLAB + k * fh;
          bb.ledge(fp, y - 0.05, 0.16, 1.3, seed);
          bb.ledge(fp, y + 0.11, 0.85, 1.3, seed + 3, TILE.concrete);
        }
      }
      // a smaller penthouse floor set back on the roof, with a cornice
      const ph = shrink(fp, rng.range(4, 7));
      bb.prism(ph, top, top + fh, TILE.glassTeal, TILE.roof, seed + 9, 0.5, 3.2, fh, true, 1);
      bb.ledge(fp, top - 0.25, 0.45, 0.35, seed);
      const p = quadPoint(ph, 0.5, 0.5);
      extras.push({ kind: 'ac', x: p.x, z: p.z, y: top + fh, yaw: 0, s: 1 });
    });
    for (let k = 0; k < 4; k++) {
      const p = quadPoint(q, rng.pick([0.04, 0.96]), rng.range(0.1, 0.9));
      extras.push({ kind: 'palm', x: p.x, z: p.z, y: SLAB, yaw: 0, s: rng.range(0.9, 1.2) });
    }
    return;
  }
  if (d === 'harbor') {
    lotsAlong(rng.int(1, 2), 1, (lot) => {
      const fp = shrink(lot, rng.range(4, 8));
      const hgt = rng.range(9, 16);
      const sd = rng.int(0, 1e6);
      bb.prism(fp, SLAB, SLAB + hgt, TILE.corrugated, TILE.roof, sd, 0.1, 6, hgt / 2);
      if (rng.chance(0.6)) bb.gable(fp, SLAB + hgt, rng.range(2.5, 4.5), sd, rng.chance(0.7) ? TILE.corrugated : TILE.terracotta);
      else bb.ledge(fp, SLAB + hgt, 0.9, 0.1, sd);
      const st = streetEdge(fp, b.cx, b.cz);
      const ux = (st.b.x - st.a.x) / st.L;
      const uz = (st.b.z - st.a.z) / st.L;
      const doors = Math.max(1, Math.min(3, Math.floor(st.L / 14)));
      for (let k = 0; k < doors; k++) {
        const t = ((k + 0.5) / doors - 0.5) * st.L * 0.75;
        extras.push({ kind: 'rollerdoor', x: st.mx + ux * t + st.nx * 0.03, z: st.mz + uz * t + st.nz * 0.03, y: SLAB, yaw: st.yaw, s: 1 });
      }
    });
    // a stack of containers in the yard, two or three high
    const yaw = Math.atan2(q[1]!.x - q[0]!.x, q[1]!.z - q[0]!.z);
    const cols = [0xc0392b, 0x2e6da4, 0x2f8f5b, 0xd98e1f, 0x6c3483, 0x7f8c8d, 0xb7950b];
    const base = quadPoint(q, rng.range(0.12, 0.2), rng.range(0.2, 0.5));
    const sx = Math.cos(yaw);
    const sz = -Math.sin(yaw);
    const rows = rng.int(1, 3);
    for (let r = 0; r < rows; r++) {
      const levels = rng.int(1, 3);
      for (let l = 0; l < levels; l++) {
        extras.push({ kind: 'container', x: base.x + sx * r * 2.6, z: base.z + sz * r * 2.6, y: SLAB + l * 2.6, yaw, s: 1, color: rng.pick(cols) });
      }
    }
    return;
  }
  if (d === 'industrial' || d === 'ring') {
    lotsAlong(rng.int(1, 2), rng.int(1, 2), (lot) => {
      const fp = shrink(lot, rng.range(4, 9));
      const hgt = rng.range(8, 22);
      const sd = rng.int(0, 1e6);
      // a band of windows at the bottom, plain cladding above, a parapet on top
      bb.prism(fp, SLAB, SLAB + 4.5, TILE.industrial, TILE.roof, sd, 0.2, 5, 4.5);
      bb.prism(fp, SLAB + 4.5, SLAB + hgt, rng.pick([TILE.corrugated, TILE.concrete, TILE.industrial]), TILE.roof, sd + 1, 0.15, 5, 4.5, true, 1);
      bb.ledge(fp, SLAB + 4.4, 0.25, 0.2, sd);
      const roof = rng.next();
      if (roof < 0.4 && hgt < 16) {
        // sawtooth: a row of pitched roofs across the long side
        const l01 = Math.hypot(fp[1]!.x - fp[0]!.x, fp[1]!.z - fp[0]!.z);
        const l12 = Math.hypot(fp[2]!.x - fp[1]!.x, fp[2]!.z - fp[1]!.z);
        const long = Math.max(l01, l12);
        const n = Math.max(2, Math.min(6, Math.round(long / 9)));
        for (let k = 0; k < n; k++) {
          const strip = l01 >= l12 ? subQuad(fp, k / n, (k + 1) / n, 0, 1) : subQuad(fp, 0, 1, k / n, (k + 1) / n);
          bb.gable(strip, SLAB + hgt, rng.range(1.8, 2.6), sd + k, TILE.corrugated);
        }
      } else {
        bb.ledge(fp, SLAB + hgt, 0.8, 0.05, sd);
        for (let k = 0; k < rng.int(2, 5); k++) {
          const p = quadPoint(fp, rng.range(0.15, 0.85), rng.range(0.15, 0.85));
          extras.push({ kind: 'ac', x: p.x, z: p.z, y: SLAB + hgt, yaw: 0, s: 1 });
        }
      }
      // roller doors with yellow bumpers on the street side
      const st = streetEdge(fp, b.cx, b.cz);
      const doors = Math.max(1, Math.min(4, Math.floor(st.L / 12)));
      const ux = (st.b.x - st.a.x) / st.L;
      const uz = (st.b.z - st.a.z) / st.L;
      for (let k = 0; k < doors; k++) {
        const t = ((k + 0.5) / doors - 0.5) * st.L * 0.8;
        extras.push({ kind: 'rollerdoor', x: st.mx + ux * t + st.nx * 0.03, z: st.mz + uz * t + st.nz * 0.03, y: SLAB, yaw: st.yaw, s: 1 });
      }
      if (rng.chance(0.5)) {
        // a small two-storey office annex at one end
        const annex = subQuad(fp, 0, 0.25, 0, 0.35);
        bb.prism(grow(annex, 0.6), SLAB, SLAB + 7, TILE.office, TILE.roof, sd + 5, 0.4, 3.2, 3.5);
        bb.ledge(grow(annex, 0.6), SLAB + 7, 0.4, 0.15, sd);
      }
      const c = quadPoint(fp, 0.8, 0.8);
      if (rng.chance(0.35)) extras.push({ kind: 'chimney', x: c.x, z: c.z, y: SLAB + hgt, yaw: 0, s: rng.range(0.8, 1.6) });
      if (rng.chance(0.3)) {
        const t = quadPoint(lot, 0.1, 0.1);
        extras.push({ kind: 'tank', x: t.x, z: t.z, y: SLAB, yaw: 0, s: rng.range(0.8, 1.4) });
      }
    });
    return;
  }
  // hills fallback: a villa
  const fp = shrink(subQuad(q, 0.3, 0.7, 0.3, 0.7), 1);
  bb.prism(fp, SLAB, SLAB + 7, TILE.hotel, TILE.roof, rng.int(0, 1e6), 0.5, 4, 3.5);
}
