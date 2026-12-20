import { DISTRICTS, districtAt } from '../data/districts';
import type { CityData, P3 } from '../world/cityGen';

/**
 * Rotating minimap + full-screen map. The road network is rendered once into an offscreen canvas;
 * each frame we draw a rotated window of it plus dynamic blips (player, route, races, police, POIs).
 */
export const MAP_SIZE = 3200; // metres covered by the base canvas
const RES = 2048;
const S = RES / MAP_SIZE; // px per metre

export interface Blip {
  x: number;
  z: number;
  color: string;
  shape: 'dot' | 'square' | 'tri' | 'star' | 'flag' | 'ring';
  size?: number;
  label?: string;
  flash?: boolean;
  /** for rings: radius in world metres */
  worldRadius?: number;
}

export class MapRenderer {
  base: HTMLCanvasElement;
  constructor(public city: CityData) {
    this.base = document.createElement('canvas');
    this.base.width = this.base.height = RES;
    const g = this.base.getContext('2d')!;
    const tx = (x: number) => (x + MAP_SIZE / 2) * S;
    const tz = (z: number) => (z + MAP_SIZE / 2) * S;
    // land + water
    g.fillStyle = '#0d1424';
    g.fillRect(0, 0, RES, RES);
    g.fillStyle = '#0a2a44';
    g.fillRect(0, tz(870), RES, RES);
    g.fillRect(0, tz(830), tx(-420), RES);
    // district tints on blocks
    for (const b of city.blocks) {
      const d = DISTRICTS[b.district];
      g.fillStyle = b.kind === 'park' ? '#1e3a24' : hexA(d.color, 0.2);
      g.beginPath();
      b.poly.forEach((p, i) => (i ? g.lineTo(tx(p.x), tz(p.z)) : g.moveTo(tx(p.x), tz(p.z))));
      g.closePath();
      g.fill();
    }
    // hills shading
    g.fillStyle = 'rgba(40,80,50,0.35)';
    g.fillRect(0, 0, RES, tz(-790));
    // roads
    g.lineCap = 'round';
    g.lineJoin = 'round';
    for (const pass of [0, 1]) {
      for (const e of city.edges) {
        if (e.removed) continue;
        const w = Math.max(3, e.width * S * (pass === 0 ? 1.6 : 1.0));
        g.strokeStyle = pass === 0 ? '#05070d' : e.kind === 'highway' ? '#c08aff' : e.kind === 'canyon' ? '#e0c070' : e.kind === 'avenue' || e.kind === 'boulevard' ? '#d8dce8' : '#8a92a8';
        g.lineWidth = w;
        g.beginPath();
        e.points.forEach((p, i) => (i ? g.lineTo(tx(p.x), tz(p.z)) : g.moveTo(tx(p.x), tz(p.z))));
        g.stroke();
      }
    }
    // airstrip
    const a = city.airstrip;
    g.fillStyle = '#6a6e78';
    g.fillRect(tx(a.x0), tz(a.z0), (a.x1 - a.x0) * S, (a.z1 - a.z0) * S);
    // pier
    g.fillStyle = '#a08060';
    g.fillRect(tx(294), tz(790), 12 * S, 300 * S);
  }

  /** Draw a heading-up minimap centred on (x, z). */
  drawMini(ctx: CanvasRenderingContext2D, x: number, z: number, heading: number, zoom: number, blips: Blip[], route: P3[] | null): void {
    const W = ctx.canvas.width;
    const H = ctx.canvas.height;
    ctx.save();
    ctx.fillStyle = '#0b1020';
    ctx.fillRect(0, 0, W, H);
    ctx.translate(W / 2, H / 2);
    ctx.rotate(heading + Math.PI);
    const scale = zoom; // canvas px per base px
    ctx.scale(scale, scale);
    ctx.translate(-(x + MAP_SIZE / 2) * S, -(z + MAP_SIZE / 2) * S);
    ctx.drawImage(this.base, 0, 0);
    if (route && route.length > 1) {
      ctx.strokeStyle = '#ff2bd6';
      ctx.lineWidth = 6 / scale;
      ctx.lineCap = 'round';
      ctx.beginPath();
      route.forEach((p, i) => (i ? ctx.lineTo((p.x + MAP_SIZE / 2) * S, (p.z + MAP_SIZE / 2) * S) : ctx.moveTo((p.x + MAP_SIZE / 2) * S, (p.z + MAP_SIZE / 2) * S)));
      ctx.stroke();
    }
    for (const b of blips) this.drawBlip(ctx, b, 1 / scale, heading + Math.PI);
    ctx.restore();
    // player arrow (always centre, pointing up)
    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.fillStyle = '#ffffff';
    ctx.shadowColor = '#29f0ff';
    ctx.shadowBlur = 8;
    ctx.beginPath();
    ctx.moveTo(0, -11);
    ctx.lineTo(8, 9);
    ctx.lineTo(0, 4);
    ctx.lineTo(-8, 9);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  private drawBlip(ctx: CanvasRenderingContext2D, b: Blip, k: number, rot: number): void {
    const px = (b.x + MAP_SIZE / 2) * S;
    const pz = (b.z + MAP_SIZE / 2) * S;
    const s = b.worldRadius ? b.worldRadius * S : (b.size ?? 7) * k;
    if (b.flash && Math.floor(performance.now() / 250) % 2) return;
    ctx.save();
    ctx.translate(px, pz);
    ctx.rotate(-rot);
    ctx.fillStyle = b.color;
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 2 * k;
    ctx.beginPath();
    if (b.shape === 'square') ctx.rect(-s, -s, s * 2, s * 2);
    else if (b.shape === 'tri') {
      ctx.moveTo(0, -s * 1.2);
      ctx.lineTo(s, s);
      ctx.lineTo(-s, s);
      ctx.closePath();
    } else if (b.shape === 'ring') {
      ctx.arc(0, 0, s, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0,0,0,0)';
      ctx.strokeStyle = b.color;
      ctx.lineWidth = 3 * k;
    } else if (b.shape === 'star') {
      for (let i = 0; i < 10; i++) {
        const r = i % 2 ? s * 0.5 : s * 1.2;
        const a = (i / 10) * Math.PI * 2 - Math.PI / 2;
        if (i) ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
        else ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      ctx.closePath();
    } else if (b.shape === 'flag') {
      ctx.rect(-s, -s, s * 2, s * 1.4);
    } else ctx.arc(0, 0, s, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    if (b.label) {
      ctx.fillStyle = '#fff';
      ctx.font = `${14 * k}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(b.label, 0, -s - 4 * k);
    }
    ctx.restore();
  }

  /** North-up full map with pan/zoom. */
  drawFull(ctx: CanvasRenderingContext2D, cx: number, cz: number, zoom: number, blips: Blip[], route: P3[] | null, player: { x: number; z: number; heading: number }): void {
    const W = ctx.canvas.width;
    const H = ctx.canvas.height;
    ctx.save();
    ctx.fillStyle = '#0a1426';
    ctx.fillRect(0, 0, W, H);
    ctx.translate(W / 2, H / 2);
    ctx.scale(zoom, zoom);
    ctx.translate(-(cx + MAP_SIZE / 2) * S, -(cz + MAP_SIZE / 2) * S);
    ctx.drawImage(this.base, 0, 0);
    if (route && route.length > 1) {
      ctx.strokeStyle = '#ff2bd6';
      ctx.lineWidth = 5 / zoom;
      ctx.beginPath();
      route.forEach((p, i) => (i ? ctx.lineTo((p.x + MAP_SIZE / 2) * S, (p.z + MAP_SIZE / 2) * S) : ctx.moveTo((p.x + MAP_SIZE / 2) * S, (p.z + MAP_SIZE / 2) * S)));
      ctx.stroke();
    }
    // district labels
    ctx.font = `bold ${22 / zoom}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    const labels: [string, number, number][] = [
      ['THE SPIRE', 0, -120],
      ['OLD TOWN', -820, -300],
      ['HARBOR', -820, 520],
      ['SUNSET BEACH', 600, 680],
      ['OLD AIRPORT', 900, -720],
      ['THE HILLS', 0, -1050],
    ];
    for (const [t, x, z] of labels) ctx.fillText(t, (x + MAP_SIZE / 2) * S, (z + MAP_SIZE / 2) * S);
    for (const b of blips) this.drawBlip(ctx, { ...b, size: (b.size ?? 7) * 1.4 }, 1 / zoom, 0);
    // player
    ctx.translate((player.x + MAP_SIZE / 2) * S, (player.z + MAP_SIZE / 2) * S);
    ctx.rotate(-player.heading + Math.PI);
    ctx.fillStyle = '#fff';
    const k = 1 / zoom;
    ctx.beginPath();
    ctx.moveTo(0, -14 * k);
    ctx.lineTo(10 * k, 11 * k);
    ctx.lineTo(0, 5 * k);
    ctx.lineTo(-10 * k, 11 * k);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  metresPerPixel(zoom: number): number {
    return 1 / (zoom * S);
  }

  /** Convert full-map canvas pixel to world coordinates. */
  screenToWorld(px: number, py: number, W: number, H: number, cx: number, cz: number, zoom: number): { x: number; z: number } {
    const bx = (px - W / 2) / zoom + (cx + MAP_SIZE / 2) * S;
    const bz = (py - H / 2) / zoom + (cz + MAP_SIZE / 2) * S;
    return { x: bx / S - MAP_SIZE / 2, z: bz / S - MAP_SIZE / 2 };
  }
}

export function districtName(x: number, z: number): string {
  return DISTRICTS[districtAt(x, z)].name;
}

function hexA(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
