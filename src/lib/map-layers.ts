/* lib/map-layers.ts — base/overlay tile layer definitions shared by the full
 * map view and the location-picker modal, so both render identical
 * satellite/roads/labels layers from one persisted, device-local preference
 * (like the color theme). */

import L from './leaflet-setup';
import { getSetting, setSetting } from '../db/repository';

/** The base map: 'hebrew' — OpenStreetMap, whose names in Israel are in
 * Hebrew, with reserves, ponds, springs and other landmarks (the default);
 * 'hiking' — Israel Hiking Map, in Hebrew, with trails, springs and
 * viewpoints; 'satellite' — Esri imagery (its optional labels are English). */
export type MapBase = 'hebrew' | 'hiking' | 'satellite';

export interface MapLayerState { base: MapBase; satellite: boolean; roads: boolean; labels: boolean }

export interface MapLayers { street: L.TileLayer; hiking: L.TileLayer; satellite: L.TileLayer; roads: L.TileLayer; labels: L.TileLayer }

export const MAP_BASE_LABELS: Record<MapBase, string> = {
  hebrew: 'מפה בעברית',
  hiking: 'מפת טיולים (שבילים, מעיינות, שמורות)',
  satellite: 'לוויין',
};

export function createMapLayers(): MapLayers {
  const street = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap',
  });
  const hiking = L.tileLayer('https://israelhiking.osm.org.il/Hebrew/Tiles/{z}/{x}/{y}.png', {
    maxNativeZoom: 16,
    maxZoom: 19,
    attribution: '&copy; Israel Hiking Map, OpenStreetMap',
  });
  const satellite = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 19,
    zIndex: 1,
    attribution: 'Tiles &copy; Esri',
  });
  const roads = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 19,
    zIndex: 2,
  });
  const labels = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 19,
    zIndex: 3,
  });
  return { street, hiking, satellite, roads, labels };
}

export async function loadMapLayerState(): Promise<MapLayerState> {
  const base = await getSetting<MapBase>('mapBase', 'hebrew');
  return {
    base,
    satellite: base === 'satellite',
    roads: await getSetting('mapLayerRoads', false),
    // the labels overlay is English and only for satellite
    labels: await getSetting('mapLayerLabels', true),
  };
}

export async function setMapBase(base: MapBase): Promise<void> {
  await setSetting('mapBase', base);
}

export async function setMapLayerPref(key: keyof MapLayerState, value: boolean): Promise<void> {
  const settingKey = key === 'satellite' ? 'mapLayerSatellite' : key === 'roads' ? 'mapLayerRoads' : 'mapLayerLabels';
  await setSetting(settingKey, value);
}

/** Base (satellite/street, mutually exclusive) + overlay (roads, labels) layers
 * applied to a live map per the given state. */
export function applyMapLayerState(map: L.Map, layers: MapLayers, state: MapLayerState): void {
  const base = { hebrew: layers.street, hiking: layers.hiking, satellite: layers.satellite }[state.base];
  for (const l of [layers.street, layers.hiking, layers.satellite]) if (l !== base) map.removeLayer(l);
  base.addTo(map);
  if (state.roads) layers.roads.addTo(map); else map.removeLayer(layers.roads);
  if (state.labels && state.base === 'satellite') layers.labels.addTo(map); else map.removeLayer(layers.labels);
}

/** The hiking map's server may be down: after a run of failed tiles with
 * none loaded, fall back to the Hebrew map (once per map). */
export function watchHikingFallback(layers: MapLayers, onFail: () => void): void {
  let failed = 0;
  let loaded = 0;
  let done = false;
  layers.hiking.on('tileload', () => { loaded++; });
  layers.hiking.on('tileerror', () => {
    if (done || loaded) return;
    if (++failed >= 4) { done = true; onFail(); }
  });
}

/** The radio buttons for the base map in a layers menu. */
export function mapBaseRadiosHtml(name: string): string {
  return `<div class="ml-title">רקע המפה</div>${(Object.keys(MAP_BASE_LABELS) as MapBase[])
    .map((b) => `<label><input type="radio" name="${name}" value="${b}"> ${MAP_BASE_LABELS[b]}</label>`).join('')}<div class="ml-title">שכבות</div>`;
}
