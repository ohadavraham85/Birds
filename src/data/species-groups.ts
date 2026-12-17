/* data/species-groups.ts — folds the ~85 bird families into a short list of
 * broad, birder-familiar groups for the species tab's "קיבוץ כללי" mode.
 * Order of GENERAL_GROUPS is roughly taxonomic and is the display order. */

export const NO_GROUP = 'ללא קיבוץ';

export const GENERAL_GROUPS: readonly { name: string; families: readonly string[] }[] = [
  { name: 'ברווזים ואווזים', families: ['ברווזים'] },
  { name: 'עופות קרקע', families: ['פסיוניים', 'חובתיים', 'קטיים'] },
  { name: 'יונים, קוקיות ותוכים', families: ['יוניים', 'קוקייתיים', 'תוכיים', 'דרראים'] },
  { name: 'תחמסים וסיסים', families: ['תחמסיים', 'סיסיים'] },
  { name: 'עופות מים', families: ['רליתיים', 'עגוריים', 'טבלניים', 'צוללניים', 'פלמינגויים'] },
  { name: 'חופמאים', families: ['כרווניים', 'שלצדפיים', 'סייפניים', 'חופמיים', 'מקוריתיים', 'חרטומניים', 'דרומסיים', 'שדמתיים'] },
  { name: 'שחפים ועופות ים', families: ['שחפיים', 'חמסניים', 'פתוניים', 'אלבטרוסיים', 'יסעוריים', 'פרגטיים', 'סולתיים'] },
  { name: 'חסידות, אנפות ושקנאים', families: ['חסידתיים', 'אנפתיים', 'שקנאיים', 'קורמורניים', 'נחשוניים', 'כפניים'] },
  { name: 'דורסי יום', families: ['נציים', 'שלכיים', 'בזיים'] },
  { name: 'ינשופים', families: ['ינשופיים', 'תנשמתיים'] },
  { name: 'שלדגים, שרקרקים ונקרים', families: ['דוכיפתיים', 'כחליים', 'שלדגיים', 'שרקרקיים', 'נקריים'] },
  { name: 'עורבים, חנקנים וזרזירים', families: ['עורביים', 'חנקניים', 'זרזיריים', 'זהבניים', 'דרונגים'] },
  { name: 'עפרונים, נחליאלים וסנוניות', families: ['עפרוניים', 'נחליאליים', 'סנוניתיים'] },
  { name: 'סבכיים ושיריות', families: ['סבכיי עַ לְוָוה', 'סבכיי קנים', 'חרגולניים', 'סיסטיקוליים', 'סבכיים', 'מלכילוניים', 'מדברוניים', 'זנבניים', 'שפמתניים', "צ'טיות"] },
  { name: 'קיכליים וחטפיתיים', families: ['קיכליים', 'חטפיתיים'] },
  { name: 'פרושים, גיבתונים ודרורים', families: ['פרושיים', 'גיבתוניים', 'קלקרידיים', 'דרוריים', 'אורגיים', 'אסטרילדיים'] },
  { name: 'ציפורי שיר נוספות', families: ['ירגזיים', 'רמיזיים', 'גנובתניים', 'בולבוליים', 'ציצניתיים', 'חיוורניתיים', 'סיטיים', 'כותליים', 'טפסיים', 'גדרוניים', 'צופיתיים', 'סתריים'] },
];

/** Families that only the Tanzania species pack has (data/packs/tanzania.ts),
 * titled by their English name — placed in the same broad groups. */
const PACK_FAMILY_GROUPS: Record<string, string> = {
  'Ostriches': 'עופות קרקע', 'Guineafowl': 'עופות קרקע', 'Buttonquails': 'עופות קרקע',
  'Turacos': 'יונים, קוקיות ותוכים',
  'Flufftails': 'עופות מים', 'Finfoots': 'עופות מים',
  'Jacanas': 'חופמאים',
  'Southern storm-petrels': 'שחפים ועופות ים',
  'Shoebill': 'חסידות, אנפות ושקנאים', 'Hamerkop': 'חסידות, אנפות ושקנאים',
  'Secretarybird': 'דורסי יום',
  'Mousebirds': 'שלדגים, שרקרקים ונקרים', 'Trogons': 'שלדגים, שרקרקים ונקרים',
  'Woodhoopoes and scimitarbills': 'שלדגים, שרקרקים ונקרים', 'Ground-hornbills': 'שלדגים, שרקרקים ונקרים',
  'Hornbills': 'שלדגים, שרקרקים ונקרים', 'African barbets': 'שלדגים, שרקרקים ונקרים', 'Honeyguides': 'שלדגים, שרקרקים ונקרים',
  'Cuckooshrikes': 'עורבים, חנקנים וזרזירים', 'Wattle-eyes and batises': 'עורבים, חנקנים וזרזירים',
  'Vangas, helmetshrikes, and allies': 'עורבים, חנקנים וזרזירים', 'Bushshrikes and allies': 'עורבים, חנקנים וזרזירים',
  'Oxpeckers': 'עורבים, חנקנים וזרזירים',
  'Monarch flycatchers': 'קיכליים וחטפיתיים', 'Fairy flycatchers': 'קיכליים וחטפיתיים',
  'Hyliotas': 'סבכיים ושיריות', 'African warblers': 'סבכיים ושיריות', 'Nicators': 'סבכיים ושיריות',
  'Ground babblers and allies': 'סבכיים ושיריות',
  'African broadbills': 'ציפורי שיר נוספות', 'Pittas': 'ציפורי שיר נוספות',
  'White-eyes, yuhinas, and allies': 'ציפורי שיר נוספות', 'Dapple-throat and allies': 'ציפורי שיר נוספות',
  'Indigobirds': 'פרושים, גיבתונים ודרורים',
};

const groupByFamily = new Map<string, string>([
  ...GENERAL_GROUPS.flatMap((g) => g.families.map((f) => [f, g.name] as const)),
  ...Object.entries(PACK_FAMILY_GROUPS),
]);

export function generalGroupOf(family: string): string {
  return groupByFamily.get(family) ?? NO_GROUP;
}

/** Display position of a group (unknown groups last). */
export function generalGroupRank(group: string): number {
  const i = GENERAL_GROUPS.findIndex((g) => g.name === group);
  return i === -1 ? GENERAL_GROUPS.length : i;
}
