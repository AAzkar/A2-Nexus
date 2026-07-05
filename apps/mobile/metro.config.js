// expo-sqlite's web implementation ships a WASM SQLite build
// (wa-sqlite.wasm) that Metro's default resolver treats as source, not an
// asset, and refuses to bundle. This is documented Expo web+SQLite setup,
// not something specific to this app.
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);

config.resolver.assetExts.push("wasm");

// wa-sqlite uses SharedArrayBuffer for OPFS-backed persistence on web,
// which requires the page to be cross-origin isolated.
config.server.enhanceMiddleware = (middleware) => {
  return (req, res, next) => {
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
    return middleware(req, res, next);
  };
};

module.exports = config;
