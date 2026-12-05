// @ts-check
import {
  normalizeServerUrl,
  setupFragment,
  studioSetupUrl,
} from "./address.js";

const STORAGE_KEY = "tilecast.setup.server";

/** @type {Record<string, Record<string, string>>} */
const STRINGS = {
  en: {
    title: "Set up a Tilecast screen",
    lead: "Enter the web address you use to sign in to Tilecast Studio. You will confirm it and approve the screen in Studio.",
    hint: "Enter the domain or HTTPS address, without a page path.",
    remember: "Remember this address on this phone",
    label: "Tilecast Studio address",
    submit: "Continue in Studio",
    privacy:
      "This page opens your Studio directly. The setup relay does not receive the address.",
    missingTitle: "Scan the code on your screen",
    missingLead:
      "Open this page from the QR code that a Tilecast screen shows during setup. You can also type the server address on the screen with the remote.",
    empty: "Enter your Tilecast Studio address.",
    invalid: "That is not a valid address.",
    scheme: "The address must start with https:// or http://.",
    credentials: "Remove the user name and password from the address.",
    path: "Enter only the address, without a path such as /screens.",
    httpsRequired:
      "Phone setup requires HTTPS. Enter a local HTTP address on the screen instead.",
    insecure:
      "A public address must use https://. Plain http:// works only on a local network.",
  },
  es: {
    title: "Configurar una pantalla Tilecast",
    lead: "Escribe la dirección web que usas para iniciar sesión en Tilecast Studio. Confirmarás la dirección y aprobarás la pantalla en Studio.",
    hint: "Introduce el dominio o la dirección HTTPS, sin la ruta de una página.",
    remember: "Recordar esta dirección en este teléfono",
    label: "Dirección de Tilecast Studio",
    submit: "Continuar en Studio",
    privacy:
      "Esta página abre Studio directamente. El servicio de conexión no recibe la dirección.",
    missingTitle: "Escanea el código de tu pantalla",
    missingLead:
      "Abre esta página desde el código QR que muestra una pantalla Tilecast durante la configuración. También puedes escribir la dirección del servidor en la pantalla con el mando.",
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
    title: "Настройка экрана Tilecast",
    lead: "Введите веб-адрес, по которому вы входите в Tilecast Studio. В Studio вы подтвердите адрес и экран.",
    hint: "Введите домен или HTTPS-адрес без пути к странице.",
    remember: "Запомнить адрес на этом телефоне",
    label: "Адрес Tilecast Studio",
    submit: "Продолжить в Studio",
    privacy:
      "Эта страница открывает Studio напрямую. Ретранслятор не получает адрес.",
    missingTitle: "Отсканируйте код на экране",
    missingLead:
      "Откройте эту страницу по QR-коду, который экран Tilecast показывает во время настройки. Адрес сервера также можно ввести на экране с пульта.",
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
    title: "Configurer un écran Tilecast",
    lead: "Saisissez l’adresse web que vous utilisez pour vous connecter à Tilecast Studio. Vous confirmerez l’adresse et approuverez l’écran dans Studio.",
    label: "Adresse de Tilecast Studio",
    hint: "Saisissez le domaine ou l’adresse HTTPS, sans chemin de page.",
    remember: "Mémoriser cette adresse sur ce téléphone",
    submit: "Continuer dans Studio",
    privacy:
      "Cette page ouvre directement Studio. Le relais de configuration ne reçoit pas l’adresse.",
    missingTitle: "Scannez le code sur votre écran",
    missingLead:
      "Ouvrez cette page à partir du QR code affiché pendant la configuration d’un écran Tilecast. Vous pouvez aussi saisir l’adresse du serveur sur l’écran avec la télécommande.",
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
    title: "Een Tilecast-scherm instellen",
    lead: "Voer het webadres in waarmee je je aanmeldt bij Tilecast Studio. Je bevestigt het adres en keurt het scherm goed in Studio.",
    label: "Tilecast Studio-adres",
    hint: "Voer het domein of HTTPS-adres in, zonder paginapad.",
    remember: "Dit adres op deze telefoon onthouden",
    submit: "Verder in Studio",
    privacy:
      "Deze pagina opent Studio rechtstreeks. De setuprelay ontvangt het adres niet.",
    missingTitle: "Scan de code op je scherm",
    missingLead:
      "Open deze pagina via de QR-code op een Tilecast-scherm tijdens de installatie. Je kunt het serveradres ook met de afstandsbediening op het scherm invoeren.",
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
    title: "Configurar um ecrã Tilecast",
    lead: "Introduza o endereço web que utiliza para iniciar sessão no Tilecast Studio. Vai confirmar o endereço e aprovar o ecrã no Studio.",
    label: "Endereço do Tilecast Studio",
    hint: "Introduza o domínio ou endereço HTTPS, sem o caminho da página.",
    remember: "Guardar este endereço neste telefone",
    submit: "Continuar no Studio",
    privacy:
      "Esta página abre o Studio diretamente. O relay de configuração não recebe o endereço.",
    missingTitle: "Leia o código no seu ecrã",
    missingLead:
      "Abra esta página a partir do código QR que um ecrã Tilecast apresenta durante a configuração. Também pode introduzir o endereço do servidor no ecrã com o comando.",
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
    title: "设置 Tilecast 屏幕",
    lead: "请输入用于登录 Tilecast Studio 的网址。你将在 Studio 中确认地址并批准屏幕。",
    label: "Tilecast Studio 地址",
    hint: "输入域名或 HTTPS 地址，不要包含页面路径。",
    remember: "在此手机上记住此地址",
    submit: "在 Studio 中继续",
    privacy: "此页面直接打开 Studio。设置中继服务不会收到此地址。",
    missingTitle: "请扫描屏幕上的二维码",
    missingLead:
      "请扫描 Tilecast 屏幕在设置时显示的二维码，以打开此页面。你也可以使用遥控器在屏幕上输入服务器地址。",
    empty: "请输入 Tilecast Studio 地址。",
    invalid: "地址无效。",
    scheme: "地址必须以 https:// 或 http:// 开头。",
    credentials: "请从地址中删除用户名和密码。",
    path: "仅输入地址，不要包含 /screens 等路径。",
    httpsRequired: "手机设置需要 HTTPS。请在屏幕上输入本地 HTTP 地址。",
    insecure: "公网地址必须使用 https://。http:// 仅适用于本地网络。",
  },
  hi: {
    title: "Tilecast स्क्रीन सेट अप करें",
    lead: "वह वेब पता दर्ज करें जिससे आप Tilecast Studio में साइन इन करते हैं। Studio में पता पक्का करें और स्क्रीन को स्वीकृत करें।",
    label: "Tilecast Studio का पता",
    hint: "डोमेन या HTTPS पता दर्ज करें, पेज का पथ नहीं।",
    remember: "इस फ़ोन पर यह पता याद रखें",
    submit: "Studio में जारी रखें",
    privacy: "यह पेज सीधे Studio खोलता है। सेटअप रिले को पता नहीं मिलता।",
    missingTitle: "अपनी स्क्रीन पर कोड स्कैन करें",
    missingLead:
      "सेटअप के दौरान Tilecast स्क्रीन पर दिखाए गए QR कोड से यह पेज खोलें। आप रिमोट से स्क्रीन पर सर्वर का पता भी दर्ज कर सकते हैं।",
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
    title: "Tilecast স্ক্রিন সেট আপ করুন",
    lead: "Tilecast Studio-তে সাইন ইন করতে যে ওয়েব ঠিকানা ব্যবহার করেন তা লিখুন। Studio-তে ঠিকানা নিশ্চিত করে স্ক্রিন অনুমোদন করুন।",
    label: "Tilecast Studio-এর ঠিকানা",
    hint: "ডোমেন বা HTTPS ঠিকানা লিখুন, পেজের পাথ নয়।",
    remember: "এই ফোনে ঠিকানাটি মনে রাখুন",
    submit: "Studio-তে চালিয়ে যান",
    privacy: "এই পেজটি সরাসরি Studio খোলে। সেটআপ রিলে ঠিকানাটি পায় না।",
    missingTitle: "আপনার স্ক্রিনের কোড স্ক্যান করুন",
    missingLead:
      "সেটআপের সময় Tilecast স্ক্রিনে দেখানো QR কোড স্ক্যান করে এই পেজ খুলুন। রিমোট দিয়েও স্ক্রিনে সার্ভারের ঠিকানা লিখতে পারেন।",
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
const strings = /** @type {Record<string, string>} */ (STRINGS[language]);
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

const fragment = setupFragment(location.hash);
const form = /** @type {HTMLFormElement} */ (document.getElementById("setup"));
const missing = /** @type {HTMLElement} */ (document.getElementById("missing"));
const input = /** @type {HTMLInputElement} */ (
  document.getElementById("server")
);
const message = /** @type {HTMLElement} */ (document.getElementById("error"));
const remember = /** @type {HTMLInputElement} */ (
  document.getElementById("remember")
);

if (fragment === null) {
  missing.hidden = false;
} else {
  form.hidden = false;
  /** @type {HTMLElement} */ (document.getElementById("privacy")).hidden =
    false;
  const saved = storageGet(STORAGE_KEY);
  input.value = saved ?? "";
  remember.checked = Boolean(saved);
  remember.addEventListener("change", () => {
    if (!remember.checked) storageSet(STORAGE_KEY, "");
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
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
}
