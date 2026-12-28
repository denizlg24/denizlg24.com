// CommonJS on purpose: Expo compiles app.config.ts but requires local plugins
// as plain JavaScript.
const { withSceneLifecycle } = require("@repo/expo-ios-targets");

/** @type {import("expo/config-plugins").ConfigPlugin} */
module.exports = (config) => withSceneLifecycle(config);
