/* lib/invoice-import.ts — "הוספה מחשבונית" in Settings ← ציוד: a purchase
 * invoice (PDF or photo) is kept as a file of the household (synced like any
 * other, Settings ← קבצים), Gemini reads the items off it, and after a look
 * they're added to the equipment list with the invoice attached. An item's
 * invoiceLink "file:<id>" points at that stored file. */

import { saveFile, getFile } from '../db/repository';
import { geminiJsonFromFile, hasGeminiKey, syncGeminiKey } from './gemini';
import { shareOrDownload, isNativeApp } from './native';
import { EQUIPMENT_CATEGORIES, type EquipmentCategory } from '../types';

export const FILE_LINK = 'file:';

export interface InvoiceItem {
  name: string;
  category: EquipmentCategory;
  manufacturer: string;
  model: string;
  serial: string;
  price: number | null;
  quantity: number;
  purchaseDate: string;
  purchasePlace: string;
  warrantyMonths: number | null;
}

/** Keeps the invoice as a household file; returns its link for invoiceLink. */
export async function storeInvoice(file: File): Promise<string> {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await saveFile({ id, name: file.name || 'חשבונית', kind: 'external', mime: file.type || 'application/pdf', blob: file, createdAt: now, updatedAt: now });
  return FILE_LINK + id;
}

/** Opens an attached invoice (a stored file) — the phone's viewer, or a new tab. */
export async function openStoredInvoice(link: string): Promise<boolean> {
  const f = await getFile(link.slice(FILE_LINK.length));
  if (!f?.blob) return false;
  if (isNativeApp()) { await shareOrDownload(f.blob, f.name); return true; }
  window.open(URL.createObjectURL(f.blob), '_blank', 'noopener');
  return true;
}

function base64Of(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

const SYSTEM = `אתה קורא חשבוניות רכישה של ציוד צילום ותצפית בטבע (מצלמות, עדשות, משקפות, חצובות, אביזרים).
החזר את הפריטים שנרכשו, אחד לכל שורת מוצר. אל תכלול דמי משלוח, שירות או הנחה כללית כשורה.
- name: שם כללי קצר בעברית לפי סוג הפריט, למשל "מצלמת מירורלס", "עדשה", "משקפת", "חצובה", "כרטיס זיכרון".
- category: אחת מהקטגוריות שברשימה בלבד.
- manufacturer: שם היצרן באנגלית כפי שמקובל (Nikon, Canon, Sony, Zeiss...).
- model: הדגם בלבד, בלי שם היצרן ובלי מילים כמו BODY (למשל "Z50 II", "Z 16-50").
- serial: המספר הסידורי של אותו פריט, אם מופיע בחשבונית (גם בטבלת המספרים הסידוריים בתחתית). אחרת ריק.
- price: המחיר ששולם ליחידה אחרי הנחה, כולל מע"מ, בשקלים. פריט שניתן חינם: 0.
- quantity: הכמות.
- purchaseDate: תאריך החשבונית בפורמט YYYY-MM-DD.
- purchasePlace: שם החנות והסניף בעברית, קצר, למשל "קאמרה אילת".
- warrantyMonths: חודשי האחריות לפריט אם מופיעים, אחרת null.`;

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          name: { type: 'STRING' },
          category: { type: 'STRING', enum: [...EQUIPMENT_CATEGORIES] },
          manufacturer: { type: 'STRING' },
          model: { type: 'STRING' },
          serial: { type: 'STRING' },
          price: { type: 'NUMBER', nullable: true },
          quantity: { type: 'NUMBER' },
          purchaseDate: { type: 'STRING' },
          purchasePlace: { type: 'STRING' },
          warrantyMonths: { type: 'NUMBER', nullable: true },
        },
        required: ['name', 'category', 'manufacturer', 'model', 'serial', 'price', 'quantity', 'purchaseDate', 'purchasePlace'],
      },
    },
  },
  required: ['items'],
};

/** The items on an invoice, as Gemini reads them. Throws when there's no key or it fails. */
export async function readInvoice(file: File): Promise<InvoiceItem[]> {
  await syncGeminiKey().catch(() => undefined);
  if (!hasGeminiKey()) throw new Error('כדי לקרוא את החשבונית צריך מפתח Gemini (הגדרות ← עוזר קולי).');
  const data = await base64Of(file);
  const mime = file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg');
  const r = await geminiJsonFromFile<{ items: InvoiceItem[] }>(SYSTEM, 'אלה הפריטים בחשבונית המצורפת. החזר אותם.', SCHEMA, { mime, data });
  return (r.items ?? []).map((i) => ({
    ...i,
    category: (EQUIPMENT_CATEGORIES as readonly string[]).includes(i.category) ? i.category : 'אחר',
    quantity: Math.max(1, Math.round(i.quantity || 1)),
    purchaseDate: /^\d{4}-\d{2}-\d{2}$/.test(i.purchaseDate) ? i.purchaseDate : '',
  }));
}

/** "אחריות 24 חודשים (עד 24.12.2028)". */
export function warrantyNote(months: number | null, purchaseDate: string): string {
  if (!months) return '';
  if (!purchaseDate) return `אחריות ${months} חודשים`;
  const d = new Date(`${purchaseDate}T12:00:00`);
  d.setMonth(d.getMonth() + months);
  return `אחריות ${months} חודשים (עד ${d.toLocaleDateString('he-IL')})`;
}
