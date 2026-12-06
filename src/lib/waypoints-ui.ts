/* lib/waypoints-ui.ts — "נקודת ציון לציפור": a spot where a species is said
 * to be (a tip, a report), not an observation. Added from the map (a long
 * press → "נקודת ציון לציפור") or the Android map widget's "+ מיקום"; shown
 * as a bird with a question mark. A tap shows it, with "תצפית כאן",
 * navigation, editing and deleting. */

import { showModal, toast, confirmDialog, fmtDateTime } from './ui';
import { escapeHtml } from './markdown';
import { icon } from './icons';
import { listSpecies, saveWaypoint, deleteWaypoint } from '../db/repository';
import { refreshWidgets } from './widgets';
import { navigate } from '../main';
import { wireCombo } from './combo';
import type { Waypoint } from '../types';

/** The marker's look (also used for the "?" in the widget legend). */
export function waypointMarkerHtml(): string {
  return `<div class="wp-marker">${icon('bird')}<span class="wp-q">?</span></div>`;
}

/** New (point only) or existing waypoint. */
export async function openWaypointEditor(point: { lat: number; lng: number }, existing?: Waypoint, noteDraft = ''): Promise<void> {
  const species = await listSpecies();
  const box = document.createElement('div');
  box.innerHTML = `
    <h3><span class="wp-title-icon">${waypointMarkerHtml()}</span> ${existing ? 'עריכת נקודת ציון' : 'נקודת ציון לציפור'}</h3>
    <p class="hint" style="margin-top:0">מקום שבו אמור להיות מין מסוים (המלצה, דיווח…). זו לא תצפית, ואפשר להפוך אותה לתצפית כשמגיעים.</p>
    <div class="field">
      <label for="wp-species">מין</label>
      <div class="combo">
        <input type="search" id="wp-species" autocomplete="off" value="${escapeHtml(existing?.species || '')}" placeholder="חיפוש מין — מקלידים חלק מהשם">
        <div class="combo-list" id="wp-species-list" hidden></div>
      </div>
    </div>
    <div class="field">
      <label for="wp-note">הערה</label>
      <textarea id="wp-note" rows="3" placeholder="מי סיפר, מתי, איפה בדיוק…">${escapeHtml(existing?.note || noteDraft)}</textarea>
    </div>
    <p class="hint">${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}</p>
    <div class="modal-actions">
      <button type="button" class="btn btn-primary" id="wp-save">${icon('save')} שמירה</button>
      <button type="button" class="btn" id="wp-cancel">ביטול</button>
    </div>`;
  const close = showModal(box);
  const speciesEl = box.querySelector<HTMLInputElement>('#wp-species')!;
  // a search box: the list shows only what matches what's typed (nothing
  // until typing starts, instead of hundreds of species to scroll through)
  wireCombo(speciesEl, box.querySelector<HTMLElement>('#wp-species-list')!, () => species, { getDefault: () => [] });
  setTimeout(() => speciesEl.focus(), 50);
  box.querySelector('#wp-cancel')!.addEventListener('click', close);
  box.querySelector('#wp-save')!.addEventListener('click', () => {
    const name = speciesEl.value.trim();
    if (!name) { toast('צריך לבחור מין', true); speciesEl.focus(); return; }
    const now = new Date().toISOString();
    const w: Waypoint = existing
      ? { ...existing, species: name, note: box.querySelector<HTMLTextAreaElement>('#wp-note')!.value.trim() }
      : { id: crypto.randomUUID(), species: name, lat: +point.lat.toFixed(6), lng: +point.lng.toFixed(6), note: box.querySelector<HTMLTextAreaElement>('#wp-note')!.value.trim(), createdAt: now, updatedAt: now };
    void saveWaypoint(w).then(() => {
      close();
      refreshWidgets();
      toast(existing ? 'נקודת הציון עודכנה' : `נקודת ציון ל${name} נשמרה`);
    });
  });
}

/** The bottom sheet of a waypoint marker. */
export function openWaypointSheet(w: Waypoint): void {
  const box = document.createElement('div');
  box.innerHTML = `
    <h3><span class="wp-title-icon">${waypointMarkerHtml()}</span> ${escapeHtml(w.species)}</h3>
    <p class="hint" style="margin-top:0">נקודת ציון · נוספה ב-${fmtDateTime(w.createdAt)}</p>
    ${w.note ? `<p class="wp-note">${escapeHtml(w.note)}</p>` : ''}
    <div class="modal-actions" style="flex-wrap:wrap">
      <button type="button" class="btn btn-primary" id="wp-obs">${icon('plus')} תצפית כאן</button>
      <button type="button" class="btn" id="wp-nav">${icon('compass')} ניווט</button>
      <button type="button" class="btn" id="wp-edit">${icon('edit')} עריכה</button>
      <button type="button" class="btn btn-danger" id="wp-del">${icon('trash')} מחיקה</button>
    </div>`;
  const close = showModal(box);
  box.querySelector('#wp-obs')!.addEventListener('click', () => { close(); navigate('form', { lat: w.lat, lng: w.lng, species: w.species }); });
  box.querySelector('#wp-nav')!.addEventListener('click', () => {
    // opens Google Maps (the app on the phone) with directions to the spot
    window.open(`https://www.google.com/maps/dir/?api=1&destination=${w.lat},${w.lng}`, '_blank');
  });
  box.querySelector('#wp-edit')!.addEventListener('click', () => { close(); void openWaypointEditor({ lat: w.lat, lng: w.lng }, w); });
  box.querySelector('#wp-del')!.addEventListener('click', () => {
    void confirmDialog(`למחוק את נקודת הציון של ${w.species}?`, 'מחיקה').then(async (ok) => {
      if (!ok) return;
      await deleteWaypoint(w.id);
      refreshWidgets();
      close();
      toast('נקודת הציון נמחקה');
    });
  });
}
