/* lib/view-mode.ts — shared "how to browse this list" control, reused by the
 * journal, species and table tabs: one slider, from a plain list through
 * rectangular tiles to small, medium and large square tiles (the journal
 * also starts at a spreadsheet table). The square sizes only change the
 * tiles' width (--tile-min on the view), not the mode. */

import { icon } from './icons';
import { qs } from './dom';

export type ViewDisplayMode = 'list' | 'square' | 'rect' | 'table';

interface Step { mode: ViewDisplayMode; label: string; tile?: number }
const STEPS: Step[] = [
  { mode: 'table', label: 'טבלה' },
  { mode: 'list', label: 'רשימה' },
  { mode: 'rect', label: 'אריחים מלבניים' },
  { mode: 'square', label: 'אריחים קטנים', tile: 92 },
  { mode: 'square', label: 'אריחים בינוניים', tile: 128 },
  { mode: 'square', label: 'אריחים גדולים', tile: 190 },
];

function stepsFor(slider: HTMLInputElement): Step[] {
  return slider.dataset.table === '1' ? STEPS : STEPS.slice(1);
}

const sizeKey = (id: string): string => `birds-tile-size-${id}`;

/** `includeTable` adds the spreadsheet position at the start (the journal only). */
export function viewModeToggleHtml(id: string, opts: { includeTable?: boolean } = {}): string {
  const steps = opts.includeTable ? STEPS : STEPS.slice(1);
  return `
    <div class="view-mode-slider" id="${id}">
      <span class="vms-ico" aria-hidden="true">${icon('list')}</span>
      <input type="range" min="0" max="${steps.length - 1}" step="1" value="${steps.findIndex((s) => s.mode === 'list')}"
        data-table="${opts.includeTable ? '1' : '0'}" aria-label="סוג התצוגה">
      <span class="vms-ico" aria-hidden="true">${icon('grid')}</span>
      <span class="vms-label">רשימה</span>
    </div>`;
}

function applyStep(container: HTMLElement, id: string, slider: HTMLInputElement): Step {
  const step = stepsFor(slider)[Number(slider.value)] ?? STEPS[1]!;
  const label = qs(container, `#${id}`).querySelector('.vms-label');
  if (label) label.textContent = step.label;
  if (step.tile) {
    container.style.setProperty('--tile-min', `${step.tile}px`);
    try { localStorage.setItem(sizeKey(id), String(step.tile)); } catch { /* storage blocked */ }
  }
  return step;
}

export function wireViewModeToggle(container: HTMLElement, id: string, onChange: (mode: ViewDisplayMode) => void): void {
  const slider = qs(container, `#${id}`).querySelector<HTMLInputElement>('input[type="range"]')!;
  // the last square size chosen here
  try { const t = localStorage.getItem(sizeKey(id)); if (t) container.style.setProperty('--tile-min', `${t}px`); } catch { /* storage blocked */ }
  let last: ViewDisplayMode | null = null;
  slider.addEventListener('input', () => {
    const step = applyStep(container, id, slider);
    // a new square size alone needs no redraw — the grid follows --tile-min
    if (step.mode !== last) { last = step.mode; onChange(step.mode); }
  });
}

export function syncViewModeToggle(container: HTMLElement, id: string, mode: ViewDisplayMode): void {
  const slider = qs(container, `#${id}`).querySelector<HTMLInputElement>('input[type="range"]');
  if (!slider) return;
  const steps = stepsFor(slider);
  const current = steps[Number(slider.value)];
  if (current?.mode !== mode) {
    let i = steps.findIndex((s) => s.mode === mode);
    if (mode === 'square') {
      let saved = 128;
      try { saved = Number(localStorage.getItem(sizeKey(id))) || 128; } catch { /* storage blocked */ }
      const j = steps.findIndex((s) => s.mode === 'square' && s.tile === saved);
      if (j >= 0) i = j;
    }
    if (i >= 0) slider.value = String(i);
  }
  applyStep(container, id, slider);
}
