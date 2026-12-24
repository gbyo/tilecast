/**
 * The letters of the on-screen keyboard. It is for local search, which ignores
 * case, accents and punctuation, so it has no shift and no accent keys.
 */
export interface KeyboardLayout {
  /** Two sets when the language does not use Latin letters. */
  readonly sets: readonly { readonly name: string; readonly rows: string[] }[];
  readonly text: KeyboardText;
}

export interface KeyboardText {
  space: string;
  erase: string;
  clear: string;
  done: string;
}

const DIGITS = "1234567890";
const latin = (...rows: string[]) => ({ name: "ABC", rows: [DIGITS, ...rows] });
const QWERTY = latin("qwertyuiop", "asdfghjkl", "zxcvbnm");
const AZERTY = latin("azertyuiop", "qsdfghjklm", "wxcvbn");
const RUSSIAN = {
  name: "АБВ",
  rows: [DIGITS, "йцукенгшщзхъ", "фывапролджэ", "ячсмитьбю"],
};

const ENGLISH: KeyboardText = {
  space: "Space",
  erase: "Delete",
  clear: "Clear",
  done: "Done",
};
const TEXT: Readonly<Record<string, KeyboardText>> = {
  es: { space: "Espacio", erase: "Borrar", clear: "Vaciar", done: "Listo" },
  fr: { space: "Espace", erase: "Effacer", clear: "Vider", done: "Terminé" },
  pt: { space: "Espaço", erase: "Apagar", clear: "Limpar", done: "Concluir" },
  nl: { space: "Spatie", erase: "Verwijderen", clear: "Wissen", done: "Klaar" },
  ru: {
    space: "Пробел",
    erase: "Удалить",
    clear: "Очистить",
    done: "Готово",
  },
};

/**
 * The keyboard for a language, or null when its letters need an input method
 * or a layout that Tilecast does not have. A Widget then gets no text input.
 */
export function keyboardLayout(locale: string): KeyboardLayout | null {
  let language: string;
  let script: string | undefined;
  try {
    ({ language, script } = new Intl.Locale(locale).maximize());
  } catch {
    return null;
  }
  const text = TEXT[language] ?? ENGLISH;
  if (language === "ru") return { sets: [RUSSIAN, QWERTY], text };
  if (script !== "Latn") return null;
  return { sets: [language === "fr" ? AZERTY : QWERTY], text };
}
