/**
 * Local search in prepared records. The on-screen keyboard has no accent keys
 * and no shift, so a comparison ignores case, accents and punctuation.
 */

/** Letters that Unicode does not split into a base letter and an accent. */
const PLAIN: Readonly<Record<string, string>> = {
  ß: "ss",
  æ: "ae",
  œ: "oe",
  ø: "o",
  ł: "l",
  đ: "d",
  ð: "d",
  þ: "th",
  ı: "i",
};

/** Text as search compares it. */
export function foldText(text: string): string {
  return (
    text
      .normalize("NFD")
      // Latin, Greek and Cyrillic accents. Signs of other scripts carry
      // meaning, so they stay.
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[ßæœøłđðþı]/g, (letter) => PLAIN[letter]!)
      // "O'Brien" is one word, and "Smith-Jones" is two.
      .replace(/['’ʼ`.]/g, "")
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
      .trim()
  );
}

/**
 * A test for records. Each word of the query has to start a word of the
 * record, in any order. An empty query matches everything.
 */
export function searchFilter(
  query: string,
): (texts: readonly (string | null | undefined)[]) => boolean {
  const words = foldText(query).split(" ").filter(Boolean);
  if (words.length === 0) return () => true;
  return (texts) => {
    const known = ` ${foldText(texts.filter(Boolean).join(" "))}`;
    return words.every((word) => known.includes(` ${word}`));
  };
}

/** The words around a search field, in the language of the screen. */
export interface SearchText {
  readonly search: string;
  readonly clear: string;
  /** The filter that shows every group. */
  readonly all: string;
  readonly none: string;
}

const ENGLISH: SearchText = {
  search: "Search",
  clear: "Clear search",
  all: "All",
  none: "No matches",
};

/** The languages that Studio supports. */
const TEXT: Readonly<Record<string, SearchText>> = {
  es: {
    search: "Buscar",
    clear: "Borrar búsqueda",
    all: "Todo",
    none: "Sin resultados",
  },
  fr: {
    search: "Rechercher",
    clear: "Effacer la recherche",
    all: "Tout",
    none: "Aucun résultat",
  },
  pt: {
    search: "Pesquisar",
    clear: "Limpar pesquisa",
    all: "Tudo",
    none: "Nenhum resultado",
  },
  nl: {
    search: "Zoeken",
    clear: "Zoekopdracht wissen",
    all: "Alles",
    none: "Geen resultaten",
  },
  ru: {
    search: "Поиск",
    clear: "Очистить поиск",
    all: "Все",
    none: "Ничего не найдено",
  },
  zh: { search: "搜索", clear: "清除搜索", all: "全部", none: "没有结果" },
  hi: {
    search: "खोजें",
    clear: "खोज साफ़ करें",
    all: "सभी",
    none: "कोई परिणाम नहीं",
  },
  bn: {
    search: "খুঁজুন",
    clear: "অনুসন্ধান মুছুন",
    all: "সব",
    none: "কোনো ফলাফল নেই",
  },
};

export const searchText = (locale: string): SearchText =>
  TEXT[locale.split("-")[0]!.toLowerCase()] ?? ENGLISH;
