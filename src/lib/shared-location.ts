/* lib/shared-location.ts — a location shared to the Android app from
 * another app (WhatsApp, Google Maps, Waze, a message with coordinates…):
 * finds the coordinates (and a place name, when there is one) in the shared
 * text and asks what to add there — an observation, a "נקודת ציון לציפור" or a
 * saved place. Arrives as birds://shared?text=… (MainActivity.fromShare) or a
 * geo: link. */

import { showModal, toast } from './ui';
import { escapeHtml } from './markdown';
import { icon } from './icons';
import { addLocation } from '../db/repository';
import { AppUpdate } from './native';
import { openWaypointEditor, waypointMarkerHtml } from './waypoints-ui';
import { refreshWidgets } from './widgets';
import { navigate } from '../main';
import type { WaypointSource } from '../types';

export interface SharedPoint { lat: number; lng: number; name: string }

const valid = (lat: number, lng: number): boolean =>
  Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);

const PAIR = /(-?\d{1,3}\.\d+)\s*[,\s]\s*(-?\d{1,3}\.\d+)/;

function pair(s: string | null | undefined): { lat: number; lng: number } | null {
  const m = (s || '').match(PAIR);
  if (!m) return null;
  const lat = Number(m[1]); const lng = Number(m[2]);
  return valid(lat, lng) ? { lat, lng } : null;
}

/** Coordinates and name from a map link, a geo: address or plain text. */
export function parseSharedLocation(text: string): SharedPoint | null {
  const decoded = (() => { try { return decodeURIComponent(text.replace(/\+/g, ' ')); } catch { return text; } })();
  let point: { lat: number; lng: number } | null = null;
  let name = '';

  // geo:32.1,35.2  /  geo:0,0?q=32.1,35.2(שם)
  const geo = decoded.match(/geo:(-?[\d.]+),(-?[\d.]+)(?:[^\s?]*\?(?:[^\n]*?&)?q=([^&\n]+))?/i);
  if (geo) {
    point = pair(geo[3]) ?? (valid(+geo[1]!, +geo[2]!) ? { lat: +geo[1]!, lng: +geo[2]! } : null);
    const label = (geo[3] || '').match(/\(([^)]+)\)/);
    if (label) name = label[1]!.trim();
  }

  // the place itself in a Google Maps link: …!3d32.1!4d35.2…
  if (!point) {
    const d = decoded.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/);
    if (d && valid(+d[1]!, +d[2]!)) point = { lat: +d[1]!, lng: +d[2]! };
  }
  // ?q= / query= / ll= / destination= / daddr= / center=
  if (!point) {
    for (const key of ['q', 'query', 'll', 'destination', 'daddr', 'center', 'sll']) {
      const m = decoded.match(new RegExp(`[?&]${key}=([^&\\s]+)`));
      const p = m && pair(m[1]);
      if (p) { point = p; break; }
    }
  }
  // …/@32.1,35.2,17z (the map's center — close to the place)
  if (!point) {
    const at = decoded.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
    if (at && valid(+at[1]!, +at[2]!)) point = { lat: +at[1]!, lng: +at[2]! };
  }
  // plain "32.0853, 34.7818" anywhere in the text
  if (!point) point = pair(decoded);
  if (!point) return null;

  if (!name) {
    const place = decoded.match(/\/maps\/place\/([^/@?]+)/);
    if (place) name = place[1]!.replace(/\+/g, ' ').trim();
  }
  if (!name) {
    // WhatsApp and others put the place's name on its own line next to the link
    const line = text.split('\n').map((l) => l.replace(/[📍🗺️]/gu, '').trim())
      .find((l) => l && !/https?:\/\//.test(l) && !PAIR.test(l) && l.length <= 60);
    if (line) name = line.replace(/^(מיקום|מקום|location|place)\s*[:：-]\s*/i, '').trim();
  }
  return { lat: +point.lat.toFixed(6), lng: +point.lng.toFixed(6), name };
}

/** Short links (maps.app.goo.gl/…, goo.gl/maps/…) hide the coordinates —
 * follow them to the full address first (in the Android app). */
async function expandShortLinks(text: string): Promise<string> {
  const short = text.match(/https?:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/kgs)\/[^\s]+/);
  if (!short) return text;
  const r = await AppUpdate.resolveUrl({ url: short[0] }).catch(() => ({ url: short[0] }));
  return `${text}\n${r.url}`;
}

/** The shared text: find the place, then ask what to add there. */
/** The app it was shared from (Android's referrer) → the tip's source. */
function sourceFromApp(pkg: string): WaypointSource | undefined {
  if (/whatsapp/i.test(pkg)) return 'whatsapp';
  if (/telegram/i.test(pkg)) return 'telegram';
  if (/facebook|messenger|\.orca/i.test(pkg)) return 'facebook';
  return undefined;
}

export async function handleSharedLocation(text: string, fromApp = ''): Promise<void> {
  const point = parseSharedLocation(await expandShortLinks(text));
  if (!point) {
    toast('לא מצאתי מיקום במה ששותף. אפשר לשתף קישור של Google Maps, Waze, מיקום מוואטסאפ או קואורדינטות.', true, 7000);
    return;
  }
  openSharedLocationDialog(point, text, sourceFromApp(fromApp));
}

function openSharedLocationDialog(p: SharedPoint, sourceText: string, source?: WaypointSource): void {
  const box = document.createElement('div');
  box.innerHTML = `
    <h3>${icon('pin')} מיקום ששותף</h3>
    <p style="margin-top:0">${p.name ? `<strong>${escapeHtml(p.name)}</strong><br>` : ''}<span class="hint">${p.lat}, ${p.lng}</span></p>
    <p class="hint">מה להוסיף במיקום הזה?</p>
    <div class="shared-loc-actions">
      <button type="button" class="btn btn-primary btn-block" id="sl-obs">${icon('plus')} תצפית חדשה כאן</button>
      <button type="button" class="btn btn-block" id="sl-wp"><span class="wp-btn-icon">${waypointMarkerHtml()}</span> נקודת ציון לציפור</button>
      <div class="field" style="margin:8px 0 0">
        <label for="sl-name">שמירה כמקום</label>
        <div style="display:flex;gap:6px">
          <input type="text" id="sl-name" value="${escapeHtml(p.name)}" placeholder="שם המקום" style="flex:1">
          <button type="button" class="btn" id="sl-place">${icon('save')} שמירה</button>
        </div>
      </div>
      <button type="button" class="btn btn-block" id="sl-map" style="margin-top:8px">${icon('map')} הצגה במפה</button>
      <button type="button" class="btn btn-block" id="sl-cancel">ביטול</button>
    </div>`;
  const close = showModal(box);
  box.querySelector('#sl-cancel')!.addEventListener('click', close);
  box.querySelector('#sl-obs')!.addEventListener('click', () => {
    close();
    navigate('form', { lat: p.lat, lng: p.lng, ...(p.name ? { locationName: p.name } : {}) });
  });
  box.querySelector('#sl-wp')!.addEventListener('click', () => {
    close();
    // what was shared (who sent it, the link…) goes into the note
    void openWaypointEditor({ lat: p.lat, lng: p.lng }, undefined, { note: sourceText.trim().slice(0, 500), source });
  });
  box.querySelector('#sl-map')!.addEventListener('click', () => { close(); navigate('map', { lat: p.lat, lng: p.lng, mapZoom: 15 }); });
  box.querySelector('#sl-place')!.addEventListener('click', () => {
    const name = box.querySelector<HTMLInputElement>('#sl-name')!.value.trim();
    if (!name) { toast('צריך לתת שם למקום', true); return; }
    void addLocation(name, p.lat, p.lng).then(() => {
      refreshWidgets();
      toast(`המקום "${name}" נשמר`);
      close();
    });
  });
}
