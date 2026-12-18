/* lib/field-guide.ts — "מגדיר": measured traits of Israeli-list species
 * from AVONET (Tobias et al. 2022), turned into Hebrew field-guide facts. */
import { IL_TRAITS, type Traits } from '../data/packs/israel-traits';
import { IL_WIKI } from '../data/packs/israel-wiki';

const HABITAT: Record<string, string> = {
  Forest: 'יער', Woodland: 'חורש ויער פתוח', Shrubland: 'שיחייה', Grassland: 'שטחים פתוחים ועשבוניים',
  Wetland: 'ביצות ומקווי מים', Riverine: 'נחלים ונהרות', Coastal: 'חופים', Marine: 'ים פתוח',
  Desert: 'מדבר', Rock: 'מצוקים וסלעים', 'Human Modified': 'סביבת אדם (יישובים וחקלאות)',
};
const NICHE: Record<string, string> = {
  Invertivore: 'חרקים וחסרי חוליות', Frugivore: 'פירות', Granivore: 'זרעים', Nectarivore: 'צוף',
  'Herbivore aquatic': 'צמחי מים', 'Herbivore terrestrial': 'צמחים', Vertivore: 'טורף בעלי חוליות',
  'Aquatic predator': 'דגים ובעלי חיים במים', Scavenger: 'נבלות', Omnivore: 'אוכל כל',
};
const LIFESTYLE: Record<string, string> = {
  Aerial: 'ניזון בתעופה', Terrestrial: 'בעיקר על הקרקע', Insessorial: 'בעיקר על עצים ושיחים',
  Aquatic: 'בעיקר במים', Generalist: 'בכל הסביבות',
};
const MIGRATION: Record<number, string> = { 1: 'לא נודד', 2: 'נודד חלקית', 3: 'נודד' };

/** Familiar Israeli birds by AVONET mass (g), for "about the size of…". */
const SIZE_REFS: [string, number][] = [
  ['דרור הבית', 26.5], ['בולבול', 37.6], ['צוצלת', 82], ['שחרור', 103], ['יונת סלעים', 354],
  ['עורב אפור', 426], ['עקב חורף', 759], ['ברכייה', 843], ['חסידה לבנה', 3446], ['נשר', 7436],
];

/** Size classes by mass, smallest first (also the "לפי גודל" groups). */
export const SIZE_CLASSES: [string, number][] = [
  ['קטן מאוד (עד 20 ג׳)', 20], ['קטן (20–60 ג׳)', 60], ['בינוני-קטן (60–200 ג׳)', 200],
  ['בינוני (200–700 ג׳)', 700], ['גדול (0.7–2.5 ק״ג)', 2500], ['גדול מאוד (מעל 2.5 ק״ג)', Infinity],
];

export function traitsFor(sci: string | undefined): Traits | null {
  return (sci && IL_TRAITS[sci]) || null;
}

export function sizeClassOf(sci: string | undefined): string | null {
  const m = traitsFor(sci)?.[0];
  if (m == null) return null;
  return SIZE_CLASSES.find(([, max]) => m < max)![0];
}

export function habitatOf(sci: string | undefined): string | null {
  const h = traitsFor(sci)?.[6];
  return h ? HABITAT[h] ?? null : null;
}

const grams = (g: number): string => (g >= 1000 ? `${(g / 1000).toLocaleString('he-IL', { maximumFractionDigits: 1 })} ק״ג` : `${Math.round(g).toLocaleString('he-IL')} ג׳`);
const cm = (mm: number): string => `${(mm / 10).toLocaleString('he-IL', { maximumFractionDigits: 1 })} ס״מ`;

/** "בערך בגודל בולבול" / "בין בולבול לצוצלת" / "קטן מדרור הבית" / "גדול מנשר". */
export function sizeCompare(mass: number, selfName?: string): string {
  const refs = SIZE_REFS.filter(([n]) => n !== selfName);
  let best = refs[0];
  for (const r of refs) if (Math.abs(Math.log(mass / r[1])) < Math.abs(Math.log(mass / best[1]))) best = r;
  const ratio = mass / best[1];
  if (ratio >= 0.8 && ratio <= 1.25) return `בערך בגודל ${best[0]}`;
  const lower = [...refs].reverse().find(([, m]) => m < mass);
  const upper = refs.find(([, m]) => m > mass);
  if (!lower) return `קטן מ${upper![0]}`;
  if (!upper) return `גדול מ${lower[0]}`;
  return `בין ${lower[0]} ל${upper[0]}`;
}

/** One short line for a list card: size comparison, mass, wing. */
export function guideLine(sci: string | undefined, selfName?: string): string {
  const t = traitsFor(sci);
  if (!t || t[0] == null) return '';
  return [sizeCompare(t[0], selfName), grams(t[0]), t[1] != null ? `כנף ${cm(t[1])}` : ''].filter(Boolean).join(' · ');
}

/** The field-guide facts of an open card, as [label, value] rows. */
export function guideFacts(sci: string | undefined, selfName?: string): [string, string][] {
  const t = traitsFor(sci);
  if (!t) return [];
  const [mass, wing, tail, beak, tarsus, hwi, habitat, migration, niche, lifestyle, dimorph] = t;
  const rows: [string, string][] = [];
  if (mass != null) rows.push(['גודל', `${sizeCompare(mass, selfName)} · ${sizeClassOf(sci)}`], ['משקל', grams(mass)]);
  if (wing != null) {
    const shape = hwi == null ? '' : hwi >= 45 ? ' · כנף ארוכה ומחודדת' : hwi < 20 ? ' · כנף קצרה ומעוגלת' : '';
    rows.push(['אורך כנף', cm(wing) + shape]);
  }
  if (tail != null) {
    const rel = wing ? (tail >= wing * 0.9 ? ' · זנב ארוך' : tail <= wing * 0.4 ? ' · זנב קצר' : '') : '';
    rows.push(['אורך זנב', cm(tail) + rel]);
  }
  if (beak != null) {
    const rel = wing ? (beak >= wing * 0.25 ? ' · מקור ארוך במיוחד' : beak <= wing * 0.07 ? ' · מקור קצר' : '') : '';
    rows.push(['אורך מקור', cm(beak) + rel]);
  }
  if (tarsus != null) rows.push(['אורך רגל (שוק)', cm(tarsus)]);
  if (dimorph != null) {
    rows.push(['זכר ונקבה', Math.abs(dimorph) < 4 ? 'בגודל דומה'
      : dimorph > 0 ? `הזכר גדול מהנקבה (כנף ארוכה ב-${dimorph}%)` : `הנקבה גדולה מהזכר (כנף ארוכה ב-${-dimorph}%)`]);
  }
  if (HABITAT[habitat]) rows.push(['בית גידול עיקרי', HABITAT[habitat]]);
  if (NICHE[niche]) rows.push(['מזון', NICHE[niche]]);
  if (LIFESTYLE[lifestyle]) rows.push(['אורח חיים', LIFESTYLE[lifestyle]]);
  if (MIGRATION[migration]) rows.push(['נדידה (בכל תחום התפוצה)', MIGRATION[migration]]);
  return rows;
}

/** Wingspan, length and plumage marks from the species' English Wikipedia article. */
export function wikiFacts(sci: string | undefined): { title: string; url: string; span: string; length: string; marks: { sex: string; part: string; color: string }[] } | null {
  const w = sci ? IL_WIKI[sci] : undefined;
  if (!w) return null;
  const [title, span, length, marks] = w;
  return {
    title, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`,
    span: span ? `${span} ס״מ` : '', length: length ? `${length} ס״מ` : '',
    marks: marks ? marks.split(';').map((m) => { const [sex, rest] = m.split(':'); const [part, color] = rest.split('='); return { sex, part, color }; }) : [],
  };
}

export function guideInferred(sci: string | undefined): boolean {
  return traitsFor(sci)?.[11] === 1;
}
