// Stands in for zod's locales barrel (every language, ~270 KB) in the native bundle.
// The app only uses English, which zod registers from locales/en.js on its own.
export { default as en } from "zod/v4/locales/en.js";
