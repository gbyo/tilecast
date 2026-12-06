// @ts-check
import {
  normalizeServerUrl,
  setupFragment,
  studioSetupUrl,
} from "./address.js";
import { normalizeSetupCode, setupCode, validSetupBundle } from "./code.js";

const STORAGE_KEY = "tilecast.setup.server";

/** @type {Record<string, Record<string, string>>} */
const STRINGS = {
  en: {
    lead: "Enter the web address you use to sign in to Tilecast Studio. You will confirm it and approve the screen in Studio.",
    hint: "Enter the domain or HTTPS address, without a page path.",
    label: "Tilecast Studio address",
    submit: "Continue in Studio",
    privacy:
      "This page opens your Studio directly. The setup relay does not receive the address.",
    empty: "Enter your Tilecast Studio address.",
    invalid: "That is not a valid address.",
    scheme: "The address must start with https:// or http://.",
    credentials: "Remove the user name and password from the address.",
    path: "Enter only the address, without a path such as /screens.",
    httpsRequired:
      "Remote setup requires HTTPS. Enter a local HTTP address on the screen instead.",
    insecure:
      "A public address must use https://. Plain http:// works only on a local network.",
  },
  es: {
    lead: "Escribe la dirección web que usas para iniciar sesión en Tilecast Studio. Confirmarás la dirección y aprobarás la pantalla en Studio.",
    hint: "Introduce el dominio o la dirección HTTPS, sin la ruta de una página.",
    label: "Dirección de Tilecast Studio",
    submit: "Continuar en Studio",
    privacy:
      "Esta página abre Studio directamente. El servicio de conexión no recibe la dirección.",
    empty: "Escribe la dirección de Tilecast Studio.",
    invalid: "La dirección no es válida.",
    scheme: "La dirección debe empezar por https:// o http://.",
    credentials: "Quita el usuario y la contraseña de la dirección.",
    path: "Escribe solo la dirección, sin una ruta como /screens.",
    httpsRequired:
      "La configuración con el teléfono requiere HTTPS. Introduce una dirección HTTP local en la pantalla.",
    insecure:
      "Una dirección pública debe usar https://. http:// solo funciona en una red local.",
  },
  ru: {
    lead: "Введите веб-адрес, по которому вы входите в Tilecast Studio. В Studio вы подтвердите адрес и экран.",
    hint: "Введите домен или HTTPS-адрес без пути к странице.",
    label: "Адрес Tilecast Studio",
    submit: "Продолжить в Studio",
    privacy:
      "Эта страница открывает Studio напрямую. Ретранслятор не получает адрес.",
    empty: "Введите адрес Tilecast Studio.",
    invalid: "Это недопустимый адрес.",
    scheme: "Адрес должен начинаться с https:// или http://.",
    credentials: "Удалите имя пользователя и пароль из адреса.",
    path: "Введите только адрес, без пути вроде /screens.",
    httpsRequired:
      "Для настройки с телефона требуется HTTPS. Локальный HTTP-адрес введите на экране.",
    insecure:
      "Публичный адрес должен использовать https://. http:// работает только в локальной сети.",
  },
  fr: {
    lead: "Saisissez l’adresse web que vous utilisez pour vous connecter à Tilecast Studio. Vous confirmerez l’adresse et approuverez l’écran dans Studio.",
    label: "Adresse de Tilecast Studio",
    hint: "Saisissez le domaine ou l’adresse HTTPS, sans chemin de page.",
    submit: "Continuer dans Studio",
    privacy:
      "Cette page ouvre directement Studio. Le relais de configuration ne reçoit pas l’adresse.",
    empty: "Saisissez l’adresse de Tilecast Studio.",
    invalid: "Cette adresse n’est pas valide.",
    scheme: "L’adresse doit commencer par https:// ou http://.",
    credentials:
      "Retirez le nom d’utilisateur et le mot de passe de l’adresse.",
    path: "Saisissez uniquement l’adresse, sans chemin tel que /screens.",
    httpsRequired:
      "La configuration par téléphone nécessite HTTPS. Saisissez une adresse HTTP locale sur l’écran.",
    insecure:
      "Une adresse publique doit utiliser https://. http:// est réservé au réseau local.",
  },
  nl: {
    lead: "Voer het webadres in waarmee je je aanmeldt bij Tilecast Studio. Je bevestigt het adres en keurt het scherm goed in Studio.",
    label: "Tilecast Studio-adres",
    hint: "Voer het domein of HTTPS-adres in, zonder paginapad.",
    submit: "Verder in Studio",
    privacy:
      "Deze pagina opent Studio rechtstreeks. De setuprelay ontvangt het adres niet.",
    empty: "Voer je Tilecast Studio-adres in.",
    invalid: "Dit is geen geldig adres.",
    scheme: "Het adres moet beginnen met https:// of http://.",
    credentials: "Verwijder de gebruikersnaam en het wachtwoord uit het adres.",
    path: "Voer alleen het adres in, zonder een pad zoals /screens.",
    httpsRequired:
      "Instellen met de telefoon vereist HTTPS. Voer een lokaal HTTP-adres op het scherm in.",
    insecure:
      "Een openbaar adres moet https:// gebruiken. http:// werkt alleen op een lokaal netwerk.",
  },
  pt: {
    lead: "Introduza o endereço web que utiliza para iniciar sessão no Tilecast Studio. Vai confirmar o endereço e aprovar o ecrã no Studio.",
    label: "Endereço do Tilecast Studio",
    hint: "Introduza o domínio ou endereço HTTPS, sem o caminho da página.",
    submit: "Continuar no Studio",
    privacy:
      "Esta página abre o Studio diretamente. O relay de configuração não recebe o endereço.",
    empty: "Introduza o endereço do Tilecast Studio.",
    invalid: "O endereço não é válido.",
    scheme: "O endereço deve começar por https:// ou http://.",
    credentials: "Remova o nome de utilizador e a palavra-passe do endereço.",
    path: "Introduza apenas o endereço, sem um caminho como /screens.",
    httpsRequired:
      "A configuração pelo telefone requer HTTPS. Introduza um endereço HTTP local no ecrã.",
    insecure:
      "Um endereço público tem de usar https://. http:// só funciona numa rede local.",
  },
  zh: {
    lead: "请输入用于登录 Tilecast Studio 的网址。你将在 Studio 中确认地址并批准屏幕。",
    label: "Tilecast Studio 地址",
    hint: "输入域名或 HTTPS 地址，不要包含页面路径。",
    submit: "在 Studio 中继续",
    privacy: "此页面直接打开 Studio。设置中继服务不会收到此地址。",
    empty: "请输入 Tilecast Studio 地址。",
    invalid: "地址无效。",
    scheme: "地址必须以 https:// 或 http:// 开头。",
    credentials: "请从地址中删除用户名和密码。",
    path: "仅输入地址，不要包含 /screens 等路径。",
    httpsRequired: "手机设置需要 HTTPS。请在屏幕上输入本地 HTTP 地址。",
    insecure: "公网地址必须使用 https://。http:// 仅适用于本地网络。",
  },
  hi: {
    lead: "वह वेब पता दर्ज करें जिससे आप Tilecast Studio में साइन इन करते हैं। Studio में पता पक्का करें और स्क्रीन को स्वीकृत करें।",
    label: "Tilecast Studio का पता",
    hint: "डोमेन या HTTPS पता दर्ज करें, पेज का पथ नहीं।",
    submit: "Studio में जारी रखें",
    privacy: "यह पेज सीधे Studio खोलता है। सेटअप रिले को पता नहीं मिलता।",
    empty: "Tilecast Studio का पता दर्ज करें।",
    invalid: "यह पता मान्य नहीं है।",
    scheme: "पता https:// या http:// से शुरू होना चाहिए।",
    credentials: "पते से उपयोगकर्ता नाम और पासवर्ड हटाएँ।",
    path: "केवल पता दर्ज करें, /screens जैसा पथ नहीं।",
    httpsRequired:
      "फ़ोन से सेटअप के लिए HTTPS ज़रूरी है। स्थानीय HTTP पता स्क्रीन पर दर्ज करें।",
    insecure:
      "सार्वजनिक पते के लिए https:// ज़रूरी है। http:// केवल स्थानीय नेटवर्क पर काम करता है।",
  },
  bn: {
    lead: "Tilecast Studio-তে সাইন ইন করতে যে ওয়েব ঠিকানা ব্যবহার করেন তা লিখুন। Studio-তে ঠিকানা নিশ্চিত করে স্ক্রিন অনুমোদন করুন।",
    label: "Tilecast Studio-এর ঠিকানা",
    hint: "ডোমেন বা HTTPS ঠিকানা লিখুন, পেজের পাথ নয়।",
    submit: "Studio-তে চালিয়ে যান",
    privacy: "এই পেজটি সরাসরি Studio খোলে। সেটআপ রিলে ঠিকানাটি পায় না।",
    empty: "Tilecast Studio-এর ঠিকানা লিখুন।",
    invalid: "ঠিকানাটি সঠিক নয়।",
    scheme: "ঠিকানা https:// বা http:// দিয়ে শুরু হতে হবে।",
    credentials: "ঠিকানা থেকে ব্যবহারকারীর নাম ও পাসওয়ার্ড সরান।",
    path: "শুধু ঠিকানা লিখুন, /screens-এর মতো পাথ নয়।",
    httpsRequired:
      "ফোনে সেটআপের জন্য HTTPS প্রয়োজন। স্থানীয় HTTP ঠিকানা স্ক্রিনে লিখুন।",
    insecure:
      "পাবলিক ঠিকানায় https:// ব্যবহার করতে হবে। http:// শুধু স্থানীয় নেটওয়ার্কে কাজ করে।",
  },
};

const language =
  navigator.languages
    .map((tag) => tag.slice(0, 2).toLowerCase())
    .find((tag) => tag in STRINGS) ?? "en";
// Keep the code-entry screen in the same nine languages as address entry.
/** @type {Record<string, string[]>} */
const CODE_STRINGS = {
  en: [
    "Set up your display",
    "Enter the setup code shown on your display.",
    "Setup code",
    "Continue",
    "You can also scan the QR code using your phone.",
    "Enter the eight-character setup code.",
    "This code is invalid, expired or used. Show a new code on your display.",
    "Too many attempts. Wait a moment and try again.",
    "Could not connect. Check your connection and try again.",
    "Checking code…",
    "After sending the address in Studio, confirm the connection on your display.",
    "Remember this address on this device",
  ],
  es: [
    "Configura tu pantalla",
    "Introduce el código de configuración que aparece en tu pantalla.",
    "Código de configuración",
    "Continuar",
    "También puedes escanear el código QR con tu teléfono.",
    "Introduce el código de ocho caracteres.",
    "El código no es válido, ha caducado o ya se usó. Muestra un código nuevo en tu pantalla.",
    "Demasiados intentos. Espera un momento e inténtalo de nuevo.",
    "No se pudo conectar. Comprueba tu conexión e inténtalo de nuevo.",
    "Comprobando código…",
    "Tras enviar la dirección en Studio, confirma la conexión en tu pantalla.",
    "Recordar esta dirección en este dispositivo",
  ],
  ru: [
    "Настройте экран",
    "Введите код настройки с экрана.",
    "Код настройки",
    "Продолжить",
    "Вы также можете отсканировать QR-код телефоном.",
    "Введите восьмизначный код настройки.",
    "Код недействителен, истёк или уже использован. Покажите новый код на экране.",
    "Слишком много попыток. Подождите и повторите.",
    "Не удалось подключиться. Проверьте соединение и повторите.",
    "Проверка кода…",
    "После отправки адреса в Studio подтвердите подключение на экране.",
    "Запомнить адрес на этом устройстве",
  ],
  fr: [
    "Configurer votre écran",
    "Saisissez le code de configuration affiché sur votre écran.",
    "Code de configuration",
    "Continuer",
    "Vous pouvez aussi scanner le QR code avec votre téléphone.",
    "Saisissez le code à huit caractères.",
    "Ce code est invalide, expiré ou déjà utilisé. Affichez un nouveau code sur votre écran.",
    "Trop de tentatives. Patientez un instant et réessayez.",
    "Connexion impossible. Vérifiez votre connexion et réessayez.",
    "Vérification du code…",
    "Après avoir envoyé l’adresse dans Studio, confirmez la connexion sur votre écran.",
    "Mémoriser cette adresse sur cet appareil",
  ],
  nl: [
    "Je scherm instellen",
    "Voer de installatiecode op je scherm in.",
    "Installatiecode",
    "Doorgaan",
    "Je kunt ook de QR-code met je telefoon scannen.",
    "Voer de code van acht tekens in.",
    "Deze code is ongeldig, verlopen of gebruikt. Toon een nieuwe code op je scherm.",
    "Te veel pogingen. Wacht even en probeer opnieuw.",
    "Verbinding mislukt. Controleer je verbinding en probeer opnieuw.",
    "Code controleren…",
    "Bevestig na het versturen van het adres in Studio de verbinding op je scherm.",
    "Dit adres op dit apparaat onthouden",
  ],
  pt: [
    "Configurar o seu ecrã",
    "Introduza o código de configuração apresentado no ecrã.",
    "Código de configuração",
    "Continuar",
    "Também pode ler o código QR com o telemóvel.",
    "Introduza o código de oito caracteres.",
    "Este código é inválido, expirou ou já foi usado. Mostre um novo código no ecrã.",
    "Demasiadas tentativas. Aguarde um momento e tente novamente.",
    "Não foi possível ligar. Verifique a ligação e tente novamente.",
    "A verificar o código…",
    "Depois de enviar o endereço no Studio, confirme a ligação no ecrã.",
    "Memorizar este endereço neste dispositivo",
  ],
  zh: [
    "设置您的显示屏",
    "输入显示屏上显示的设置代码。",
    "设置代码",
    "继续",
    "也可以用手机扫描二维码。",
    "输入八位设置代码。",
    "此代码无效、已过期或已使用。请在显示屏上生成新代码。",
    "尝试次数过多。请稍后再试。",
    "连接失败。请检查网络并重试。",
    "正在验证代码…",
    "在 Studio 中发送地址后，请在显示屏上确认连接。",
    "在此设备上记住此地址",
  ],
  hi: [
    "अपना डिस्प्ले सेट करें",
    "डिस्प्ले पर दिख रहा सेटअप कोड दर्ज करें।",
    "सेटअप कोड",
    "जारी रखें",
    "आप फ़ोन से QR कोड भी स्कैन कर सकते हैं।",
    "आठ वर्णों वाला सेटअप कोड दर्ज करें।",
    "यह कोड अमान्य, समाप्त या इस्तेमाल हो चुका है। डिस्प्ले पर नया कोड दिखाएँ।",
    "बहुत अधिक प्रयास। थोड़ी देर बाद फिर कोशिश करें।",
    "कनेक्ट नहीं हो सका। कनेक्शन जाँचें और फिर कोशिश करें।",
    "कोड जाँच रहे हैं…",
    "Studio में पता भेजने के बाद डिस्प्ले पर कनेक्शन की पुष्टि करें।",
    "इस डिवाइस पर यह पता याद रखें",
  ],
  bn: [
    "আপনার ডিসপ্লে সেট আপ করুন",
    "ডিসপ্লেতে দেখানো সেটআপ কোড লিখুন।",
    "সেটআপ কোড",
    "চালিয়ে যান",
    "ফোন দিয়ে QR কোডও স্ক্যান করতে পারেন।",
    "আট অক্ষরের সেটআপ কোড লিখুন।",
    "কোডটি ভুল, মেয়াদ শেষ বা ব্যবহৃত। ডিসপ্লেতে নতুন কোড দেখান।",
    "অনেকবার চেষ্টা করেছেন। কিছুক্ষণ অপেক্ষা করে আবার চেষ্টা করুন।",
    "সংযোগ করা যায়নি। সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।",
    "কোড যাচাই হচ্ছে…",
    "Studio-তে ঠিকানা পাঠানোর পরে ডিসপ্লেতে সংযোগ নিশ্চিত করুন।",
    "এই ডিভাইসে ঠিকানাটি মনে রাখুন",
  ],
};
const codeKeys = [
  "title",
  "codeLead",
  "codeLabel",
  "codeContinue",
  "codeHint",
  "codeInvalid",
  "codeUnavailable",
  "codeLimited",
  "codeNetwork",
  "codeChecking",
  "codeConfirm",
  "remember",
];
const codeCopy = CODE_STRINGS[language] ?? CODE_STRINGS.en;
const strings = /** @type {Record<string, string>} */ ({
  ...STRINGS[language],
  ...Object.fromEntries(codeKeys.map((key, index) => [key, codeCopy[index]])),
});
document.documentElement.lang = language;
document.title = strings.title ?? "";
for (const element of document.querySelectorAll("[data-text]")) {
  element.textContent = strings[element.getAttribute("data-text") ?? ""] ?? "";
}

/** @param {string} key */
function storageGet(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** @param {string} key @param {string} value */
function storageSet(key, value) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // Private browsing. The address is only a convenience for the next screen.
  }
}

let fragment = setupFragment(location.hash);
const form = /** @type {HTMLFormElement} */ (document.getElementById("setup"));
const codeForm = /** @type {HTMLFormElement} */ (
  document.getElementById("code-setup")
);
const codeInput = /** @type {HTMLInputElement} */ (
  document.getElementById("code")
);
const codeError = /** @type {HTMLElement} */ (
  document.getElementById("code-error")
);
const codeButton = /** @type {HTMLButtonElement} */ (
  document.getElementById("code-continue")
);
const input = /** @type {HTMLInputElement} */ (
  document.getElementById("server")
);
const message = /** @type {HTMLElement} */ (document.getElementById("error"));
const remember = /** @type {HTMLInputElement} */ (
  document.getElementById("remember")
);

function showAddress() {
  codeForm.hidden = true;
  form.hidden = false;
  /** @type {HTMLElement} */ (document.getElementById("privacy")).hidden =
    false;
  const saved = storageGet(STORAGE_KEY);
  input.value = saved ?? "";
  remember.checked = Boolean(saved);
  remember.addEventListener("change", () => {
    if (!remember.checked) storageSet(STORAGE_KEY, "");
  });

  input.focus();
}

if (fragment === null) {
  codeForm.hidden = false;
  codeInput.focus();
} else showAddress();

codeInput.addEventListener("input", () => {
  codeError.textContent = "";
  codeInput.removeAttribute("aria-invalid");
});
codeForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (codeButton.disabled) return;
  const code = normalizeSetupCode(codeInput.value);
  if (!code) {
    codeError.textContent = strings.codeInvalid;
    codeInput.setAttribute("aria-invalid", "true");
    codeInput.focus();
    return;
  }
  codeButton.disabled = true;
  codeButton.textContent = strings.codeChecking;
  codeError.textContent = "";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch("/v2/rendezvous", {
      method: "POST",
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      headers: { Authorization: `SetupCode ${code}` },
      signal: controller.signal,
    });
    if (response.status === 429) codeError.textContent = strings.codeLimited;
    else if (!response.ok)
      codeError.textContent =
        response.status === 404 ? strings.codeUnavailable : strings.codeNetwork;
    else {
      const { data } = await response.json();
      if (
        !validSetupBundle(data) ||
        (await setupCode(data.r, data.k)) !== code
      ) {
        codeError.textContent = strings.codeUnavailable;
      } else {
        fragment = setupFragment(`#v=2&r=${data.r}&k=${data.k}`);
        if (fragment === null) throw new Error("invalid setup bundle");
        codeInput.value = "";
        /** @type {HTMLElement} */ (
          document.getElementById("code-confirm")
        ).hidden = false;
        showAddress();
      }
    }
  } catch {
    codeError.textContent = strings.codeNetwork;
  } finally {
    clearTimeout(timer);
    codeButton.disabled = false;
    codeButton.textContent = strings.codeContinue;
    if (!codeForm.hidden) {
      codeInput.setAttribute("aria-invalid", "true");
      codeInput.focus();
    }
  }
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (fragment === null) return;
  const result = normalizeServerUrl(input.value);
  if (!result.ok) {
    message.textContent = strings[result.error] ?? "";
    input.setAttribute("aria-invalid", "true");
    input.focus();
    return;
  }
  if (!result.url.startsWith("https://")) {
    message.textContent = strings.httpsRequired ?? "";
    input.setAttribute("aria-invalid", "true");
    input.focus();
    return;
  }
  storageSet(STORAGE_KEY, remember.checked ? result.url : "");
  location.assign(studioSetupUrl(result.url, fragment));
});
input.addEventListener("input", () => {
  message.textContent = "";
  input.removeAttribute("aria-invalid");
});
