/* lib/combo.ts — generic autocomplete combobox, shared by the observation
 * form and any other view that needs a text input with filterable
 * suggestions (e.g. the table view's bulk-edit modal). */

import { escapeHtml } from './markdown';

export interface ComboOptions {
  /** 'prefix' matches only names starting with the typed text; default is substring-anywhere. */
  matchMode?: 'contains' | 'prefix';
  /** Suggestions shown when the field is empty (e.g. previously-seen species), if different from the full list. */
  getDefault?: () => string[];
  /** Fired when a suggestion is picked (click or Enter) — not on free typing. */
  onSelect?: (value: string) => void;
  /** Replaces the ▾ button's inline open/close with a custom picker. */
  onToggle?: () => void;
  /** Text a suggestion is matched against (case-insensitive) — e.g. a species' every name. Default: the suggestion itself. */
  searchText?: (s: string) => string;
  /** How a suggestion is shown in the list (picking it still puts the suggestion itself in the field). */
  label?: (s: string) => string;
  /** Extra HTML after a suggestion's name (e.g. a species' rarity tag). */
  badge?: (s: string) => string;
}

export function wireCombo(inp: HTMLInputElement, list: HTMLElement, getSuggestions: () => string[], opts: ComboOptions = {}): void {
  const toggle = inp.closest('.combo')?.querySelector<HTMLButtonElement>('.combo-toggle');
  const matchMode = opts.matchMode ?? 'contains';
  let hlIndex = -1;
  let openedAt = 0;
  let blurTimer: ReturnType<typeof setTimeout> | null = null;
  const cancelBlurClose = (): void => { if (blurTimer) { clearTimeout(blurTimer); blurTimer = null; } };
  const highlight = (s: string, q: string): string => {
    const esc = escapeHtml(s);
    return q ? esc.replaceAll(escapeHtml(q), `<mark>${escapeHtml(q)}</mark>`) : esc;
  };
  const render = (showAll = false, fromFocus = false): void => {
    const q = inp.value.trim();
    let matches: string[];
    if (showAll) matches = getSuggestions();
    else if (!q) matches = opts.getDefault ? opts.getDefault() : getSuggestions();
    else {
      const ql = q.toLowerCase();
      matches = opts.searchText
        ? getSuggestions().filter((s) => opts.searchText!(s).toLowerCase().includes(ql))
        : getSuggestions().filter((s) => (matchMode === 'prefix' ? String(s).startsWith(q) : String(s).includes(q)));
      // Tapping a field that already holds a value (e.g. a restored draft's
      // "מורדות נחל יששכר") would otherwise filter down to nothing, or just
      // that same value, and the list would never open — show everything.
      if (fromFocus && (!matches.length || (matches.length === 1 && matches[0] === q))) matches = getSuggestions();
    }
    matches = matches.slice(0, 60);
    hlIndex = -1;
    if (!matches.length) { list.hidden = true; return; }
    list.innerHTML = matches
      .map((s) => `<button type="button" data-name="${escapeHtml(s)}"${opts.label ? ' dir="auto"' : ''}><span class="combo-name">${highlight(opts.label ? opts.label(s) : s, showAll ? '' : q)}</span>${opts.badge ? opts.badge(s) : ''}</button>`)
      .join('');
    cancelBlurClose();
    if (list.hidden) openedAt = Date.now();
    list.hidden = false;
  };
  inp.addEventListener('focus', () => render(false, true));
  inp.addEventListener('click', () => { if (list.hidden) render(false, true); });
  inp.addEventListener('input', () => render());
  inp.addEventListener('keydown', (e) => {
    const items = Array.from(list.querySelectorAll<HTMLButtonElement>('button'));
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      if (list.hidden || !items.length) { render(); if (list.hidden) return; }
      e.preventDefault();
      hlIndex = e.key === 'ArrowDown' ? Math.min(hlIndex + 1, items.length - 1) : Math.max(hlIndex - 1, 0);
      items.forEach((btn, i) => btn.classList.toggle('hl', i === hlIndex));
      items[hlIndex]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && !list.hidden && hlIndex >= 0) {
      e.preventDefault();
      inp.value = items[hlIndex]!.dataset.name!;
      list.hidden = true;
      opts.onSelect?.(inp.value);
    } else if (e.key === 'Escape') { list.hidden = true; }
  });
  list.addEventListener('mousedown', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-name]');
    if (btn) {
      e.preventDefault();
      inp.value = btn.dataset.name!;
      list.hidden = true;
      opts.onSelect?.(inp.value);
    }
  });
  toggle?.addEventListener('mousedown', (e) => {
    e.preventDefault();
    if (opts.onToggle) { list.hidden = true; opts.onToggle(); return; }
    // On a phone the same tap can focus the field (which opens the list)
    // just before this handler runs — don't immediately close it again.
    if (list.hidden || Date.now() - openedAt < 500) { inp.focus(); render(true); } else { list.hidden = true; }
  });
  // A blur that's followed by a quick re-focus (common on phones as the
  // keyboard opens) must not close the list the re-focus just opened.
  inp.addEventListener('blur', () => {
    cancelBlurClose();
    blurTimer = setTimeout(() => { blurTimer = null; list.hidden = true; }, 150);
  });
}
