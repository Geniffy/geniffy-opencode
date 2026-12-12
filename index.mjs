// Geniffy for OpenCode 1, for versions that load a plugin by its main file: they take every export of it for a plugin, so
// this one exports the plugin and nothing else. Newer ones, and OpenCode 2, load server.mjs.
export { server as default } from "./scripts/v1.mjs";
