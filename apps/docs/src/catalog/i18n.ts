/**
 * The shared catalog components speak through i18next. The website is in
 * English, so it reads Studio's English strings and ships no other language.
 * Import this file before any component that renders one of them.
 */
import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import { a11y, actions } from "../../../dashboard/src/locales/en/common.json";
import { widgets } from "../../../dashboard/src/locales/en/content.json";
import {
  catalog,
  hosted,
  store,
  storeDetail,
} from "../../../dashboard/src/locales/en/plugins.json";

const i18n = i18next.createInstance();

void i18n.use(initReactI18next).init({
  lng: "en",
  fallbackLng: "en",
  initAsync: false,
  interpolation: { escapeValue: false },
  resources: {
    en: {
      common: { a11y, actions },
      content: { widgets: { gallery: widgets.gallery } },
      plugins: {
        catalog,
        hosted: {
          connections: { review: hosted.connections.review },
          feeds: { review: hosted.feeds.review },
        },
        store,
        storeDetail,
      },
    },
  },
});
