/**
 * The letter grids and the words that light up for a time.
 *
 * A grid row lists its words in capitals and its filler in lower case. Words
 * that can light together never touch, so a lit sentence keeps its spaces.
 * A phrase names words in reading order; the tests light every minute of the
 * day in every grid.
 */
export const LANGUAGES = ["en", "es", "fr"] as const;
export type ClockLanguage = (typeof LANGUAGES)[number];

type Row = readonly string[];

const ROWS: Record<ClockLanguage, readonly Row[]> = {
  en: [
    ["IT", "k", "IS", "m", "TWENTY"],
    ["FIVE", "r", "QUARTER"],
    ["HALF", "dj", "TEN", "elo"],
    ["PAST", "e", "TO", "r", "FOUR"],
    ["THREE", "SEVEN", "ub"],
    ["ONE", "EIGHT", "NINE"],
    ["TWELVE", "TWO", "SIX"],
    ["FIVE", "ELEVEN", "ka"],
    ["TEN", "zw", "OCLOCK", "p"],
  ],
  es: [
    ["ES", "u", "SON", "r", "LAS", "bi"],
    ["UNA", "DOS", "TRES", "gp"],
    ["CUATRO", "CINCO", "n"],
    ["SEIS", "SIETE", "rta"],
    ["OCHO", "NUEVE", "lim"],
    ["DIEZ", "f", "ONCE", "ser"],
    ["DOCE", "h", "Y", "g", "MENOS"],
    ["VEINTICINCO", "d"],
    ["VEINTE", "DIEZ", "ol"],
    ["CUARTO", "CINCO", "a"],
    ["tu", "MEDIA", "lonar"],
  ],
  fr: [
    ["IL", "n", "EST", "o", "DEUX", "r"],
    ["QUATRE", "TROIS", "v"],
    ["NEUF", "UNE", "SEPT", "a"],
    ["HUIT", "SIX", "CINQ", "l"],
    ["DIX", "MIDI", "ONZE", "s"],
    ["MINUIT", "HEURES"],
    ["MOINS", "p", "LE", "v", "ET", "u"],
    ["QUART", "t", "DIX", "eco"],
    ["VINGT", "i", "CINQ", "ma"],
    ["lu", "DEMIE", "nager"],
  ],
};

export interface Grid {
  readonly columns: number;
  /** Upper-case letters, one string for each row. */
  readonly rows: readonly string[];
}

export function grid(language: ClockLanguage): Grid {
  const rows = ROWS[language].map((row) => row.join("").toUpperCase());
  return { columns: rows[0]!.length, rows };
}

const EN_HOURS =
  "TWELVE ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT NINE TEN ELEVEN".split(" ");
const ES_HOURS =
  "DOCE UNA DOS TRES CUATRO CINCO SEIS SIETE OCHO NUEVE DIEZ ONCE".split(" ");
const FR_HOURS =
  "MIDI UNE DEUX TROIS QUATRE CINQ SIX SEPT HUIT NEUF DIX ONZE".split(" ");

const PARTS: Record<ClockLanguage, readonly string[]> = {
  en: ["", "FIVE", "TEN", "QUARTER", "TWENTY", "TWENTY FIVE", "HALF"],
  es: ["", "CINCO", "DIEZ", "CUARTO", "VEINTE", "VEINTICINCO", "MEDIA"],
  fr: ["", "CINQ", "DIX", "ET QUART", "VINGT", "VINGT CINQ", "ET DEMIE"],
};

/** The words for a time, rounded down to five minutes. */
export function phrase(
  language: ClockLanguage,
  hours: number,
  minutes: number,
): string[] {
  const step = Math.floor(minutes / 5);
  const past = step <= 6;
  const hour24 = (hours + (past ? 0 : 1)) % 24;
  const hour = hour24 % 12;
  const part = PARTS[language][past ? step : 12 - step]!;
  let words: string;
  if (language === "en") {
    words = part
      ? `IT IS ${part} ${past ? "PAST" : "TO"} ${EN_HOURS[hour]}`
      : `IT IS ${EN_HOURS[hour]} OCLOCK`;
  } else if (language === "es") {
    const name = `${hour === 1 ? "ES LA" : "SON LAS"} ${ES_HOURS[hour]}`;
    words = part ? `${name} ${past ? "Y" : "MENOS"} ${part}` : name;
  } else {
    const name =
      hour === 0
        ? hour24 === 0
          ? "MINUIT"
          : "MIDI"
        : `${FR_HOURS[hour]} ${hour === 1 ? "HEURE" : "HEURES"}`;
    const half = part === "ET DEMIE" && hour === 0 ? "ET DEMI" : part;
    const before = part === "ET QUART" ? "MOINS LE QUART" : `MOINS ${part}`;
    words = ["IL EST", name, past ? half : before].filter(Boolean).join(" ");
  }
  return words.split(" ");
}

/** The lit letters, as `row * columns + column`, or null if a word is absent. */
export function litLetters(
  language: ClockLanguage,
  words: readonly string[],
): ReadonlySet<number> | null {
  const { columns } = grid(language);
  const slots = ROWS[language].flatMap((row, rowIndex) => {
    let column = 0;
    return row.map((word) => {
      const slot = { word, at: rowIndex * columns + column };
      column += word.length;
      return slot;
    });
  });
  const lit = new Set<number>();
  let from = 0;
  for (const word of words) {
    // HEURE, LA and DEMI are the start of a longer word in the grid.
    let index = slots.findIndex(
      (slot, position) => position >= from && slot.word === word,
    );
    if (index === -1) {
      index = slots.findIndex(
        (slot, position) =>
          position >= from &&
          ["HEURES", "LAS", "DEMIE"].includes(slot.word) &&
          slot.word.startsWith(word),
      );
    }
    if (index === -1) return null;
    for (let letter = 0; letter < word.length; letter++) {
      lit.add(slots[index]!.at + letter);
    }
    from = index + 1;
  }
  return lit;
}

/** The phrase as ordinary text, for a strip and for assistive technology. */
export function sentence(
  language: ClockLanguage,
  words: readonly string[],
): string {
  const text = words
    .join(" ")
    .toLowerCase()
    .replace("oclock", "o’clock")
    .replace("twenty five", "twenty-five")
    .replace("vingt cinq", "vingt-cinq");
  return text.charAt(0).toLocaleUpperCase(language) + text.slice(1);
}
