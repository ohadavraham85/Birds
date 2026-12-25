/* lib/draft-banners.ts — observations started in the form and not saved yet,
 * shown as banners at the top of the home screen and of the journal, so an
 * open one is never out of sight. "המשך" goes back to it, "מחק" drops it. */

import { listDrafts, clearDraft } from './draft';
import { escapeHtml } from './markdown';
import { icon } from './icons';
import { navigate } from '../main';

export function draftBannersHtml(): string {
  const drafts = listDrafts();
  if (!drafts.length) return '';
  return drafts.map((draft) => {
    const time = new Date(draft.savedAt).toLocaleString('he-IL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const species = draft.fields.entries.filter((e) => e.species);
    const names = species.slice(0, 4).map((e) => (e.quantity > 1 ? `${e.species} ×${e.quantity}` : e.species)).join(', ');
    const trackNote = draft.track && draft.track.points.length >= 2 ? ` · מסלול GPS (${draft.track.points.length} נקודות)` : '';
    const title = draft.editId ? 'עריכת תצפית פתוחה שלא נשמרה' : 'תצפית פתוחה שלא נשמרה';
    return `
      <div class="draft-banner">
        <div class="draft-banner-text">
          <b>${icon('alert')} ${title}${draft.fields.location ? ` · ${escapeHtml(draft.fields.location)}` : ''}</b>
          <span>מ-${escapeHtml(time)}${species.length ? ` · ${species.length} מינים: ${escapeHtml(names)}${species.length > 4 ? '…' : ''}` : ''}${trackNote}</span>
        </div>
        <div class="draft-banner-actions">
          <button type="button" class="btn btn-sm btn-primary" data-draft-action="resume" data-draft-id="${escapeHtml(draft.id)}" data-draft-edit-id="${draft.editId ? escapeHtml(draft.editId) : ''}">המשך</button>
          <button type="button" class="btn btn-sm" data-draft-action="discard" data-draft-id="${escapeHtml(draft.id)}">מחק</button>
        </div>
      </div>`;
  }).join('');
}

/** Handles a click on a banner's button; true when it was one. */
export function handleDraftBannerClick(target: HTMLElement, rerender: () => void): boolean {
  const btn = target.closest<HTMLElement>('[data-draft-action]');
  if (!btn) return false;
  const draftId = btn.dataset.draftId!;
  if (btn.dataset.draftAction === 'resume') {
    const editId = btn.dataset.draftEditId;
    navigate('form', editId ? { editId, resumeDraft: true, resumeDraftId: draftId } : { resumeDraft: true, resumeDraftId: draftId });
  } else {
    clearDraft(draftId);
    window.dispatchEvent(new Event('birds:drafts-changed'));
    rerender();
  }
  return true;
}
