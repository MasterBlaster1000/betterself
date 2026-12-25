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
