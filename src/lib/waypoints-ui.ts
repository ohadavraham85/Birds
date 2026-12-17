/* lib/waypoints-ui.ts — "נקודת ציון לציפור": a spot where a species is said
 * to be (a tip, a report), not an observation. Added from the map (a long
 * press → "נקודת ציון לציפור") or the Android map widget's "+ מיקום"; shown
 * as a bird with a question mark. A tap shows it, with "תצפית כאן",
 * navigation, editing and deleting. */

import { showModal, toast, confirmDialog, fmtDateTime } from './ui';
import { escapeHtml } from './markdown';
import { icon } from './icons';
import { listRegionSpecies, speciesComboOptions } from './regions';
import { saveWaypoint, deleteWaypoint, listWaypoints } from '../db/repository';
import { refreshWidgets } from './widgets';
import { navigate } from '../main';
import { wireCombo } from './combo';
import { WAYPOINT_SOURCES, WAYPOINT_SOURCE_LABELS, type Waypoint, type WaypointSource } from '../types';

/** The marker's look (also used for the "?" in the widget legend). */
export function waypointMarkerHtml(): string {
  return `<div class="wp-marker">${icon('bird')}<span class="wp-q">?</span></div>`;
}

const todayIso = (): string => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** "וואטסאפ · דני כהן" */
export function waypointSourceLine(w: Waypoint): string {
  const src = w.source ? (w.source === 'other' && w.sourceOther ? w.sourceOther : WAYPOINT_SOURCE_LABELS[w.source]) : '';
  return [src, w.reporter].filter(Boolean).join(' · ');
}

/** New (point only) or existing waypoint. `draft` pre-fills a new one (a
 * shared location: the shared text as the note, the app it came from). */
export async function openWaypointEditor(point: { lat: number; lng: number }, existing?: Waypoint, draft: { note?: string; source?: WaypointSource } = {}): Promise<void> {
  const species = await listRegionSpecies();
  const reporters = [...new Set((await listWaypoints()).map((w) => w.reporter || '').filter(Boolean))].sort((a, b) => a.localeCompare(b, 'he'));
  const source = existing?.source ?? draft.source ?? '';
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
      <label for="wp-date">תאריך הדיווח</label>
      <input type="date" id="wp-date" value="${escapeHtml(existing?.reportedOn || todayIso())}" max="${todayIso()}">
    </div>
    <div class="field">
      <label>מקור הדיווח</label>
      <div class="wp-sources" id="wp-sources">
        ${WAYPOINT_SOURCES.map((s) => `<button type="button" class="chip-btn${s === source ? ' on' : ''}" data-source="${s}">${WAYPOINT_SOURCE_LABELS[s]}</button>`).join('')}
      </div>
      <input type="text" id="wp-source-other" placeholder="איזה מקור? (למשל: קבוצת צפרות, eBird)" value="${escapeHtml(existing?.sourceOther || '')}" ${source === 'other' ? '' : 'hidden'} style="margin-top:6px">
    </div>
    <div class="field">
      <label for="wp-reporter">שם המדווח</label>
      <div class="combo">
        <input type="text" id="wp-reporter" autocomplete="off" value="${escapeHtml(existing?.reporter || '')}" placeholder="מי דיווח">
        <div class="combo-list" id="wp-reporter-list" hidden></div>
      </div>
    </div>
    <div class="field">
      <label for="wp-note">הערה</label>
      <textarea id="wp-note" rows="3" placeholder="איפה בדיוק, מתי ראו, כמה…">${escapeHtml(existing?.note || draft.note || '')}</textarea>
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
  wireCombo(speciesEl, box.querySelector<HTMLElement>('#wp-species-list')!, () => species, { ...speciesComboOptions(), getDefault: () => [] });
  wireCombo(box.querySelector<HTMLInputElement>('#wp-reporter')!, box.querySelector<HTMLElement>('#wp-reporter-list')!, () => reporters);
  let chosenSource = source as WaypointSource | '';
  const otherEl = box.querySelector<HTMLInputElement>('#wp-source-other')!;
  box.querySelector('#wp-sources')!.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-source]');
    if (!btn) return;
    const s = btn.dataset.source as WaypointSource;
    chosenSource = chosenSource === s ? '' : s; // a second tap clears it
    box.querySelectorAll('[data-source]').forEach((b) => b.classList.toggle('on', (b as HTMLElement).dataset.source === chosenSource));
    otherEl.hidden = chosenSource !== 'other';
    if (chosenSource === 'other') otherEl.focus();
  });
  setTimeout(() => speciesEl.focus(), 50);
  box.querySelector('#wp-cancel')!.addEventListener('click', close);
  box.querySelector('#wp-save')!.addEventListener('click', () => {
    const name = speciesEl.value.trim();
    if (!name) { toast('צריך לבחור מין', true); speciesEl.focus(); return; }
    const now = new Date().toISOString();
    const details = {
      species: name,
      note: box.querySelector<HTMLTextAreaElement>('#wp-note')!.value.trim(),
      reportedOn: box.querySelector<HTMLInputElement>('#wp-date')!.value || todayIso(),
      source: chosenSource || undefined,
      sourceOther: chosenSource === 'other' ? otherEl.value.trim() || undefined : undefined,
      reporter: box.querySelector<HTMLInputElement>('#wp-reporter')!.value.trim() || undefined,
    };
    const w: Waypoint = existing
      ? { ...existing, ...details }
      : { id: crypto.randomUUID(), lat: +point.lat.toFixed(6), lng: +point.lng.toFixed(6), createdAt: now, updatedAt: now, ...details };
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
    <p class="hint" style="margin-top:0">נקודת ציון · דווחה ב-${w.reportedOn ? new Date(`${w.reportedOn}T12:00:00`).toLocaleDateString('he-IL') : fmtDateTime(w.createdAt)}</p>
    ${waypointSourceLine(w) ? `<p class="wp-source-line">${icon('users')} ${escapeHtml(waypointSourceLine(w))}</p>` : ''}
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
