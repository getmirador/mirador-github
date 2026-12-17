import { describe, expect, test } from "bun:test";
import host from "../host.ts";
import type { CanvasPluginStorage, PluginWorkspaceTransferContext } from "../mirador/api.ts";

function memoryStorage(initial: Record<string, unknown> = {}): CanvasPluginStorage {
  const data = new Map<string, unknown>(Object.entries(initial));
  return {
    get: (key) => data.get(key),
    set: (key, value) => {
      if (value === undefined) data.delete(key);
      else data.set(key, structuredClone(value));
    },
  };
}

function readOnlyStorage(inner: CanvasPluginStorage): CanvasPluginStorage {
  return {
    get: (key) => inner.get(key),
    set: () => {
      throw new Error("read-only storage");
    },
  };
}

function ctx(
  storage: CanvasPluginStorage,
  sharedStorage: CanvasPluginStorage,
  onChanged?: () => void,
): PluginWorkspaceTransferContext {
  return {
    workspace: { id: "ws-1", name: "mirador", folder: "/tmp/mirador" },
    storage,
    sharedStorage,
    profiles: () => [],
    changed: () => onChanged?.(),
  };
}

describe("GitHub workspaceTransfer (Plugin API 39)", () => {
  test("returns null when workspace has no stored GitHub configuration", async () => {
    const exported = await host.workspaceTransfer!.exportWorkspace(
      ctx(readOnlyStorage(memoryStorage()), readOnlyStorage(memoryStorage())),
      { includeSecrets: false },
    );
    expect(exported).toBeNull();
  });

  test("exports, plans, imports, and merges repository connection, saved views, prefs, and prompts", async () => {
    const srcStorage = memoryStorage({
      connection: { host: "github.com", owner: "getmirador", name: "mirador" },
      savedViews: {
        pr: [{ name: "Urgent", query: "is:open label:urgent" }],
        issue: [{ name: "Bugs", query: "is:open label:bug" }],
      },
      prefs: { kind: "issue", query: { pr: "is:open", issue: "is:open label:bug" } },
      prompts: { "work-pr": "Review {ref} carefully." },
    });
    const srcShared = memoryStorage({
      prompts: { "fix-check": "Fix check {check} on {ref}." },
    });

    const exported = await host.workspaceTransfer!.exportWorkspace(
      ctx(readOnlyStorage(srcStorage), readOnlyStorage(srcShared)),
      { includeSecrets: false },
    );
    expect(exported).toEqual({
      version: 1,
      connection: { host: "github.com", owner: "getmirador", name: "mirador" },
      savedViews: {
        pr: [{ name: "Urgent", query: "is:open label:urgent" }],
        issue: [{ name: "Bugs", query: "is:open label:bug" }],
      },
      prefs: { kind: "issue", query: { pr: "is:open", issue: "is:open label:bug" } },
      prompts: { "work-pr": "Review {ref} carefully." },
      sharedPrompts: { "fix-check": "Fix check {check} on {ref}." },
    });

    // Fresh target workspace plans as "new", with a caution because sharedPrompts changes global prompts.
    const dstStorage = memoryStorage();
    const dstShared = memoryStorage();
    expect(
      await host.workspaceTransfer!.planImportWorkspace(exported!, ctx(readOnlyStorage(dstStorage), readOnlyStorage(dstShared))),
    ).toEqual({ state: "new", needs: [], cautions: ["Updates GitHub prompts for every workspace"] });

    let changed = 0;
    await host.workspaceTransfer!.importWorkspace(
      exported!,
      ctx(dstStorage, dstShared, () => {
        changed++;
      }),
    );
    expect(changed).toBe(1);
    expect(dstStorage.get("connection")).toEqual({ host: "github.com", owner: "getmirador", name: "mirador" });
    expect(dstShared.get("prompts")).toEqual({ "fix-check": "Fix check {check} on {ref}." });

    // Re-planning the same export reports "same".
    expect(
      await host.workspaceTransfer!.planImportWorkspace(exported!, ctx(readOnlyStorage(dstStorage), readOnlyStorage(dstShared))),
    ).toEqual({ state: "same", needs: [] });

    // Updating a saved view and prompt reports "different" with exact labels, preserving other local views.
    dstStorage.set("savedViews", {
      pr: [
        { name: "Urgent", query: "is:open label:urgent" },
        { name: "Local only", query: "is:draft" },
      ],
      issue: [{ name: "Bugs", query: "is:open label:bug" }],
    });
    const modified = structuredClone(exported!) as Record<string, unknown>;
    (modified.savedViews as { pr: { name: string; query: string }[] }).pr[0]!.query = "is:open label:p0";
    (modified.prompts as Record<string, string>)["work-pr"] = "Updated review prompt";

    const diffPlan = await host.workspaceTransfer!.planImportWorkspace(
      modified,
      ctx(readOnlyStorage(dstStorage), readOnlyStorage(dstShared)),
    );
    expect(diffPlan).toEqual({ state: "different", differs: ["saved views", "prompts"], needs: [] });

    await host.workspaceTransfer!.importWorkspace(modified, ctx(dstStorage, dstShared));
    expect((dstStorage.get("savedViews") as { pr: { name: string; query: string }[] }).pr).toEqual([
      { name: "Urgent", query: "is:open label:p0" },
      { name: "Local only", query: "is:draft" },
    ]);
  });

  test("rejects malformed import payloads", async () => {
    const ro = readOnlyStorage(memoryStorage());
    await expect(
      Promise.resolve().then(() => host.workspaceTransfer!.planImportWorkspace({ version: 2 }, ctx(ro, ro))),
    ).rejects.toThrow(/unsupported data version/);
    await expect(
      Promise.resolve().then(() =>
        host.workspaceTransfer!.planImportWorkspace({ version: 1, prompts: { unknownPrompt: "hi" } }, ctx(ro, ro)),
      ),
    ).rejects.toThrow(/unknown prompt/);
    // Inherited Object.prototype property names are rejected as prompt keys.
    for (const key of ["toString", "constructor", "hasOwnProperty"]) {
      await expect(
        Promise.resolve().then(() =>
          host.workspaceTransfer!.planImportWorkspace({ version: 1, prompts: { [key]: "hi" } }, ctx(ro, ro)),
        ),
      ).rejects.toThrow(/unknown prompt/);
    }
    // Leading '-' in repo parts and malformed repo syntax are rejected.
    await expect(
      Promise.resolve().then(() =>
        host.workspaceTransfer!.planImportWorkspace(
          { version: 1, connection: { host: "github.com", owner: "-evil", name: "repo" } },
          ctx(ro, ro),
        ),
      ),
    ).rejects.toThrow(/must not start with '-'/);
    await expect(
      Promise.resolve().then(() =>
        host.workspaceTransfer!.planImportWorkspace(
          { version: 1, connection: { host: "github.com", owner: "bad/owner", name: "repo" } },
          ctx(ro, ro),
        ),
      ),
    ).rejects.toThrow(/not a valid GitHub repository/);
    // Built-in view names cannot be imported as saved views.
    await expect(
      Promise.resolve().then(() =>
        host.workspaceTransfer!.planImportWorkspace(
          { version: 1, savedViews: { pr: [{ name: "Needs my review", query: "is:open" }] } },
          ctx(ro, ro),
        ),
      ),
    ).rejects.toThrow(/built-in view name/);
  });

  test("normalizes connection host case, trims saved view queries, and labels shared prompt changes distinctly", async () => {
    const dstStorage = memoryStorage();
    const dstShared = memoryStorage({
      prompts: { "fix-check": "Original global fix prompt" },
    });

    const payload = {
      version: 1,
      connection: { host: "GitHub.com", owner: "getmirador", name: "mirador" },
      savedViews: { pr: [{ name: "Team", query: "  is:open label:team  " }] },
      sharedPrompts: { "fix-check": "Changed global fix prompt" },
    };

    const plan = await host.workspaceTransfer!.planImportWorkspace(
      payload,
      ctx(readOnlyStorage(dstStorage), readOnlyStorage(dstShared)),
    );
    expect(plan).toEqual({
      state: "different",
      differs: ["prompts for every workspace"],
      needs: [],
      cautions: ["Updates GitHub prompts for every workspace"],
    });

    await host.workspaceTransfer!.importWorkspace(payload, ctx(dstStorage, dstShared));
    expect(dstStorage.get("connection")).toEqual({ host: "github.com", owner: "getmirador", name: "mirador" });
    expect(dstStorage.get("savedViews")).toEqual({ pr: [{ name: "Team", query: "is:open label:team" }], issue: [] });

    // Re-planning reports "same" with no caution once shared prompts match.
    expect(
      await host.workspaceTransfer!.planImportWorkspace(payload, ctx(readOnlyStorage(dstStorage), readOnlyStorage(dstShared))),
    ).toEqual({ state: "same", needs: [] });
  });
});
