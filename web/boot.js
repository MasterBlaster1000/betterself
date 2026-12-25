/**
 * @fileoverview Is the microkernel entry point that parses the declarative JSON manifest from `#app` and composes the core, mesh, UI, and plugin subsystems.
 * It constructs the frozen `ctx` dependency container shared across all cartridges and awaits sequential discovery and initialization of configured module directories.
 * As boot-time side effects, it updates `document.title`, initiates the P2P mesh connection via `createMesh`, registers runtime hot-plug hooks on `window`, and mounts the active shell cartridge to `document.body`.
 */
import van from "van";
import { createCore } from "./core.js";
import { createMesh } from "./mesh.js";
import { createUI, mountShell } from "./ui.js";
import { bootPlugins } from "./plug.js";

const app = Object.freeze(JSON.parse(document.getElementById("app").textContent));
document.title = app.name;

const core = createCore(app);
const net = createMesh(app, core);
const ui = createUI(core.emit);
const registry = van.state([]);
const ctx = Object.freeze({ van, tags: van.tags, ...net, ...core, ui, registry });

await bootPlugins(app, ctx);
mountShell(registry);
