/* lib/widget-map.ts — the picture in the Android "מפה" widget. A widget can't
 * hold a live map, so the app draws one: map tiles (satellite or street, as
 * chosen on the map tab) around the open observation — or the latest one —
 * with a pin for every place seen nearby and every saved place. */

import { getSetting } from '../db/repository';
import { TILE_SIZE, mercatorWorldPx } from './track-preview';

export interface WidgetMapPin { lat: number; lng: number; kind: 'focus' | 'obs' | 'place' }

const WIDTH = 640;
const HEIGHT = 320;
/** Pins further than this from the focus are left out (another region). */
const NEAR_KM = 15;
/** Never zoom in closer than this — a lone pin still shows its surroundings. */
const MAX_ZOOM = 14;
const TILE_TIMEOUT_MS = 6000;
const SATELLITE = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const STREET = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

function km(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const toRad = (d: number): number => (d * Math.PI) / 180;
  const h = Math.sin(toRad(b.lat - a.lat) / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(toRad(b.lng - a.lng) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

function tile(url: string, z: number, x: number, y: number): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timer = setTimeout(() => resolve(null), TILE_TIMEOUT_MS);
    img.onload = (): void => { clearTimeout(timer); resolve(img); };
    img.onerror = (): void => { clearTimeout(timer); resolve(null); };
    const n = 2 ** z;
    img.src = url.replace('{z}', String(z)).replace('{y}', String(y)).replace('{x}', String(((x % n) + n) % n));
  });
}

/** The pins worth drawing: those near the focus. */
export function nearbyPins(pins: WidgetMapPin[]): WidgetMapPin[] {
  const focus = pins.find((p) => p.kind === 'focus');
  if (!focus) return [];
  return pins.filter((p) => p === focus || km(focus, p) <= NEAR_KM);
}

/** A JPEG (base64, no prefix), or null with nothing to show / no tiles. */
export async function renderWidgetMap(allPins: WidgetMapPin[], accent: string): Promise<string | null> {
  const pins = nearbyPins(allPins);
  if (!pins.length) return null;
  const satellite = await getSetting<boolean>('mapLayerSatellite', true);
  const url = satellite ? SATELLITE : STREET;

  const lats = pins.map((p) => p.lat);
  const lngs = pins.map((p) => p.lng);
  const [minLat, maxLat, minLng, maxLng] = [Math.min(...lats), Math.max(...lats), Math.min(...lngs), Math.max(...lngs)];
  let zoom = MAX_ZOOM;
  for (; zoom > 3; zoom--) {
    const [x1, y1] = mercatorWorldPx(maxLat, minLng, zoom);
    const [x2, y2] = mercatorWorldPx(minLat, maxLng, zoom);
    if (Math.abs(x2 - x1) <= WIDTH - 80 && Math.abs(y2 - y1) <= HEIGHT - 70) break;
  }
  const [cx, cy] = mercatorWorldPx((minLat + maxLat) / 2, (minLng + maxLng) / 2, zoom);
  const ox = cx - WIDTH / 2;
  const oy = cy - HEIGHT / 2;

  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = satellite ? '#3d4a3f' : '#e8e4da';
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  const jobs: Promise<void>[] = [];
  let loaded = 0;
  for (let ty = Math.floor(oy / TILE_SIZE); ty <= Math.floor((oy + HEIGHT - 1) / TILE_SIZE); ty++) {
    for (let tx = Math.floor(ox / TILE_SIZE); tx <= Math.floor((ox + WIDTH - 1) / TILE_SIZE); tx++) {
      jobs.push(tile(url, zoom, tx, ty).then((img) => {
        if (!img) return;
        loaded++;
        ctx.drawImage(img, tx * TILE_SIZE - ox, ty * TILE_SIZE - oy, TILE_SIZE, TILE_SIZE);
      }));
    }
  }
  await Promise.allSettled(jobs);
  if (!loaded) return null; // offline — keep the previous picture

  const xy = (p: WidgetMapPin): [number, number] => { const [x, y] = mercatorWorldPx(p.lat, p.lng, zoom); return [x - ox, y - oy]; };
  const dot = (p: WidgetMapPin, r: number, fill: string, ring: string, ringW: number): void => {
    const [x, y] = xy(p);
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = fill; ctx.fill();
    ctx.lineWidth = ringW; ctx.strokeStyle = ring; ctx.stroke();
  };
  for (const p of pins.filter((q) => q.kind === 'place')) dot(p, 6, '#ffffff', '#37474f', 2.5);
  for (const p of pins.filter((q) => q.kind === 'obs')) dot(p, 8, accent, '#ffffff', 2.5);
  const focus = pins.find((p) => p.kind === 'focus')!;
  const [fx, fy] = xy(focus);
  ctx.beginPath(); ctx.arc(fx, fy, 17, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(229,57,53,.25)'; ctx.fill();
  dot(focus, 10, '#e53935', '#ffffff', 3);
  try {
    return canvas.toDataURL('image/jpeg', 0.8).replace(/^data:[^,]*,/, '');
  } catch {
    return null; // a tile without CORS headers tainted the canvas
  }
}
