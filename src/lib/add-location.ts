/* lib/add-location.ts — "+ מיקום" from the Android map widget: finds where
 * you are now, then saves it as a named place (Settings ← ניהול רשימות ←
 * מיקומים), opens a new observation right there, or adds a "נקודת ציון
 * לציפור" (lib/waypoints-ui.ts) at it. */

import { showModal, toast, confirmDialog } from './ui';
import { escapeHtml } from './markdown';
import { icon } from './icons';
import { addLocation, listLocationRows } from '../db/repository';
import { haversineMeters } from './gps-track';
import { refreshWidgets } from './widgets';
import { navigate } from '../main';
import { openWaypointEditor } from './waypoints-ui';

function here(timeoutMs = 20000): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) { reject(new Error('אין GPS במכשיר')); return; }
    navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 15000 });
  });
}

export function openAddLocation(): void {
  const box = document.createElement('div');
  box.innerHTML = `
    <h3>${icon('pin')} הוספת מיקום</h3>
    <p class="hint" id="al-status">מאתר את המיקום שלך...</p>
    <div class="field">
      <label for="al-name">שם המקום</label>
      <input type="text" id="al-name" placeholder="למשל: בריכות כפר רופין">
    </div>
    <div class="modal-actions">
      <button type="button" class="btn btn-primary" id="al-save" disabled>${icon('save')} שמירת המקום</button>
      <button type="button" class="btn" id="al-obs" disabled>${icon('plus')} תצפית חדשה כאן</button>
      <button type="button" class="btn" id="al-wp" disabled>${icon('bird')}? נקודת ציון לציפור</button>
      <button type="button" class="btn" id="al-cancel">ביטול</button>
    </div>`;
  const close = showModal(box);
  const status = box.querySelector<HTMLElement>('#al-status')!;
  const nameEl = box.querySelector<HTMLInputElement>('#al-name')!;
  const saveBtn = box.querySelector<HTMLButtonElement>('#al-save')!;
  const obsBtn = box.querySelector<HTMLButtonElement>('#al-obs')!;
  const wpBtn = box.querySelector<HTMLButtonElement>('#al-wp')!;
  let point: { lat: number; lng: number } | null = null;

  box.querySelector('#al-cancel')!.addEventListener('click', close);

  void here().then(async (pos) => {
    point = { lat: +pos.coords.latitude.toFixed(6), lng: +pos.coords.longitude.toFixed(6) };
    const acc = Math.round(pos.coords.accuracy);
    // a saved place within 150 m — probably the same spot
    const near = (await listLocationRows())
      .filter((l) => l.lat != null && l.lng != null)
      .map((l) => ({ l, d: haversineMeters({ ...point!, t: 0 }, { lat: l.lat!, lng: l.lng!, t: 0 }) }))
      .filter((x) => x.d <= 150)
      .sort((a, b) => a.d - b.d)[0];
    status.innerHTML = `${point.lat}, ${point.lng} · דיוק ${acc} מ'${near ? `<br>קרוב למקום שמור: <strong>${escapeHtml(near.l.name)}</strong> (${Math.round(near.d)} מ')` : ''}`;
    saveBtn.disabled = false;
    obsBtn.disabled = false;
    wpBtn.disabled = false;
    if (near && !nameEl.value) nameEl.placeholder = near.l.name;
    nameEl.focus();
  }).catch((err: GeolocationPositionError | Error) => {
    status.textContent = 'code' in err && err.code === 1
      ? 'אין הרשאת מיקום — אפשר לאשר אותה בהגדרות הטלפון.'
      : 'לא הצלחתי לאתר את המיקום. כדאי לנסות שוב בשטח פתוח.';
  });

  saveBtn.addEventListener('click', () => {
    const name = nameEl.value.trim();
    if (!point) return;
    if (!name) { toast('צריך לתת שם למקום', true); nameEl.focus(); return; }
    void listLocationRows().then(async (rows) => {
      if (rows.some((r) => r.name === name) && !(await confirmDialog(`כבר יש מקום בשם "${name}". לעדכן את הנקודה שלו למיקום הנוכחי?`, 'עדכון'))) return;
      await addLocation(name, point!.lat, point!.lng);
      refreshWidgets();
      toast(`המקום "${name}" נשמר`);
      close();
    });
  });

  wpBtn.addEventListener('click', () => {
    if (!point) return;
    close();
    void openWaypointEditor(point);
  });

  obsBtn.addEventListener('click', () => {
    if (!point) return;
    close();
    navigate('form', { lat: point.lat, lng: point.lng, ...(nameEl.value.trim() ? { locationName: nameEl.value.trim() } : {}) });
  });
}
