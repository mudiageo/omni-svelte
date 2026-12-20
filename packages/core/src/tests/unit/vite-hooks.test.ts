import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import { omni } from "../../vite/index.js";

const tmpRoot = path.join(process.cwd(), ".tmp-vite-hooks-test");

function getCorePlugin() {
  const plugins = omni({});
  const core = (plugins as any[]).find((p) => p?.name === "omni-svelte");
  if (!core) throw new Error("omni-svelte core plugin not found");
  return core;
}

describe("vite hooks virtual module", () => {
  beforeEach(() => {
    fs.mkdirSync(path.join(tmpRoot, "src"), { recursive: true });
  });
  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("serves TS user server hooks via a .ts virtual id (no type-syntax parse error)", async () => {
    const hooksPath = path.join(tmpRoot, "src/hooks.server.ts");
    fs.writeFileSync(
      hooksPath,
      [
        "import { redirect, type Handle } from '@sveltejs/kit';",
        "export const handle: Handle = async ({ event, resolve }) => resolve(event);",
      ].join("\n"),
    );

    const core = getCorePlugin();
    await core.configResolved({
      root: tmpRoot,
      plugins: [{ name: "vite-plugin-sveltekit-setup" }],
    });

    const resolved = core.resolveId("virtual:user-hooks/server.ts");
    expect(resolved).toBe("virtual:user-hooks/server.ts");

    const loaded = core.load("virtual:user-hooks/server.ts");
    expect(loaded).toContain("import { redirect, type Handle } from '@sveltejs/kit'");

    const generated = core.load("src/hooks.server.ts");
    expect(generated).toContain("import * as userHooks from 'virtual:user-hooks/server.ts'");
    expect(generated).toContain("export * from 'virtual:user-hooks/server.ts'");
  });

  it("serves JS user server hooks via a .js virtual id", async () => {
    const hooksPath = path.join(tmpRoot, "src/hooks.server.js");
    fs.writeFileSync(hooksPath, "export const handle = ({ event, resolve }) => resolve(event);");

    const core = getCorePlugin();
    await core.configResolved({
      root: tmpRoot,
      plugins: [{ name: "vite-plugin-sveltekit-setup" }],
    });

    expect(core.resolveId("virtual:user-hooks/server.js")).toBe("virtual:user-hooks/server.js");
    const generated = core.load("src/hooks.server.ts");
    expect(generated).toContain("from 'virtual:user-hooks/server.js'");
  });

  it("serves TS user client hooks via a .ts virtual id", async () => {
    const hooksPath = path.join(tmpRoot, "src/hooks.client.ts");
    fs.writeFileSync(
      hooksPath,
      "export const handleError = (e: unknown) => { console.error(e); };",
    );

    const core = getCorePlugin();
    await core.configResolved({
      root: tmpRoot,
      plugins: [{ name: "vite-plugin-sveltekit-setup" }],
    });

    expect(core.resolveId("virtual:user-hooks/client.ts")).toBe("virtual:user-hooks/client.ts");
    const generated = core.load("src/hooks.client.ts");
    expect(generated).toContain("from 'virtual:user-hooks/client.ts'");
  });
});
