const path = require("node:path");
const { withVarlockMetroConfig } = require("@varlock/expo-integration/metro-config");
const { getDefaultConfig } = require("expo/metro-config");
const { withUniwindConfig } = require("uniwind/metro");
const { wrapWithReanimatedMetroConfig } = require("react-native-reanimated/metro-config");

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(__dirname);

const uniwindConfig = withUniwindConfig(wrapWithReanimatedMetroConfig(config), {
  cssEntryFile: "./global.css",
  dtsFile: "./uniwind-types.d.ts",
});

const finalConfig = withVarlockMetroConfig(uniwindConfig);

const ZOD_LOCALES_IMPORTER = /[\\/]zod[\\/]v4[\\/](classic|core|mini)[\\/][^\\/]+\.js$/;
const resolveRequest = finalConfig.resolver.resolveRequest;

finalConfig.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === "../locales/index.js" && ZOD_LOCALES_IMPORTER.test(context.originModulePath)) {
    return { type: "sourceFile", filePath: path.join(__dirname, "metro-shims/zod-locales.js") };
  }

  return (resolveRequest ?? context.resolveRequest)(context, moduleName, platform);
};

module.exports = finalConfig;
