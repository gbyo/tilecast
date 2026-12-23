/**
 * The words that the Runtime draws for a visitor. They follow the language of
 * the organization's region, because visitors read them and not an operator.
 * The languages are the ones that Studio supports.
 */
export interface InteractionText {
  /** The accessible name of the area that opens the start page. */
  start: string;
  back: string;
  home: string;
  problem: string;
  warning: string;
  /** `{seconds}` is the time that is left. */
  countdown: string;
  stay: string;
}

const ENGLISH: InteractionText = {
  start: "Start",
  back: "Back",
  home: "Home",
  problem: "This page can’t be shown right now",
  warning: "Are you still there?",
  countdown: "This screen starts over in {seconds} s",
  stay: "Continue",
};

const TEXT: Readonly<Record<string, InteractionText>> = {
  en: ENGLISH,
  es: {
    start: "Empezar",
    back: "Atrás",
    home: "Inicio",
    problem: "Esta página no se puede mostrar en este momento",
    warning: "¿Sigue ahí?",
    countdown: "La pantalla volverá al inicio en {seconds} s",
    stay: "Continuar",
  },
  fr: {
    start: "Commencer",
    back: "Retour",
    home: "Accueil",
    problem: "Cette page ne peut pas être affichée pour le moment",
    warning: "Êtes-vous toujours là ?",
    countdown: "Retour à l’accueil dans {seconds} s",
    stay: "Continuer",
  },
  pt: {
    start: "Começar",
    back: "Voltar",
    home: "Início",
    problem: "Não é possível mostrar esta página agora",
    warning: "Ainda está aí?",
    countdown: "A tela voltará ao início em {seconds} s",
    stay: "Continuar",
  },
  nl: {
    start: "Beginnen",
    back: "Terug",
    home: "Start",
    problem: "Deze pagina kan nu niet worden weergegeven",
    warning: "Bent u er nog?",
    countdown: "Terug naar het begin over {seconds} s",
    stay: "Doorgaan",
  },
  ru: {
    start: "Начать",
    back: "Назад",
    home: "На главную",
    problem: "Сейчас эту страницу нельзя показать",
    warning: "Вы ещё здесь?",
    countdown: "Возврат на главную через {seconds} с",
    stay: "Продолжить",
  },
  hi: {
    start: "शुरू करें",
    back: "वापस",
    home: "होम",
    problem: "यह पेज अभी नहीं दिखाया जा सकता",
    warning: "क्या आप अभी भी यहाँ हैं?",
    countdown: "{seconds} सेकंड में स्क्रीन फिर से शुरू होगी",
    stay: "जारी रखें",
  },
  bn: {
    start: "শুরু করুন",
    back: "পিছনে",
    home: "হোম",
    problem: "এই পৃষ্ঠাটি এখন দেখানো যাচ্ছে না",
    warning: "আপনি কি এখনও আছেন?",
    countdown: "{seconds} সেকেন্ডে স্ক্রিন আবার শুরু হবে",
    stay: "চালিয়ে যান",
  },
  zh: {
    start: "开始",
    back: "返回",
    home: "首页",
    problem: "目前无法显示此页面",
    warning: "您还在吗？",
    countdown: "屏幕将在 {seconds} 秒后返回首页",
    stay: "继续",
  },
};

export function interactionText(locale: string): InteractionText {
  return TEXT[locale.toLowerCase().split("-")[0]!] ?? ENGLISH;
}
