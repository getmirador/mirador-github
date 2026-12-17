import type { PluginWorkspaceTransferContext, PluginWorkspaceTransferPlan } from "../mirador/api.ts";
import type { ItemKind, Prefs, SavedView } from "./model.ts";
import { PROMPTS, promptLevelOf, type PromptKind } from "./prompts.ts";
import { BUILT_IN_VIEWS, DEFAULT_QUERY } from "./query.ts";
import { parseRepo, repoArg, type RepoRef } from "./remote.ts";

export interface GitHubExportData {
  version: 1;
  connection?: RepoRef;
  savedViews?: Partial<Record<ItemKind, SavedView[]>>;
  prefs?: Prefs;
  prompts?: Partial<Record<PromptKind, string>>;
  sharedPrompts?: Partial<Record<PromptKind, string>>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRepo(value: unknown): value is RepoRef {
  return (
    isPlainObject(value) &&
    typeof value.host === "string" &&
    value.host.trim() !== "" &&
    typeof value.owner === "string" &&
    value.owner.trim() !== "" &&
    typeof value.name === "string" &&
    value.name.trim() !== ""
  );
}

function savedViewsOf(value: unknown): Record<ItemKind, SavedView[]> {
  const stored = isPlainObject(value) ? (value as Partial<Record<ItemKind, unknown>>) : {};
  const list = (raw: unknown): SavedView[] =>
    Array.isArray(raw)
      ? raw.filter((v): v is SavedView => isPlainObject(v) && typeof v.name === "string" && typeof v.query === "string")
      : [];
  return { pr: list(stored.pr), issue: list(stored.issue) };
}

function prefsOf(value: unknown): Prefs {
  const stored = isPlainObject(value) ? (value as Partial<Prefs>) : {};
  return { kind: stored.kind === "issue" ? "issue" : "pr", query: { ...DEFAULT_QUERY, ...(isPlainObject(stored.query) ? stored.query : {}) } };
}

const DEFAULT_PREFS: Prefs = { kind: "pr", query: { ...DEFAULT_QUERY } };

function hasNonDefaultPrefs(prefs: Prefs): boolean {
  return prefs.kind !== DEFAULT_PREFS.kind || prefs.query.pr !== DEFAULT_PREFS.query.pr || prefs.query.issue !== DEFAULT_PREFS.query.issue;
}

function parseSavedViewList(raw: unknown, kind: ItemKind, field: string): SavedView[] {
  if (!Array.isArray(raw)) throw new Error(`GitHub import: ${field} must be an array.`);
  const builtIns = new Set(BUILT_IN_VIEWS[kind].map((view) => view.name.toLowerCase()));
  return raw.map((item, idx) => {
    if (!isPlainObject(item) || typeof item.name !== "string" || !item.name.trim() || typeof item.query !== "string") {
      throw new Error(`GitHub import: ${field}[${idx}] must have non-empty name and string query.`);
    }
    const name = item.name.trim();
    if (builtIns.has(name.toLowerCase())) {
      throw new Error(`GitHub import: ${field}[${idx}] uses built-in view name "${name}".`);
    }
    return { name, query: item.query.trim() };
  });
}

function parsePromptMap(raw: unknown, field: string): Partial<Record<PromptKind, string>> {
  if (!isPlainObject(raw)) throw new Error(`GitHub import: ${field} must be an object.`);
  const out: Partial<Record<PromptKind, string>> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!Object.hasOwn(PROMPTS, k)) throw new Error(`GitHub import: ${field} has unknown prompt "${k}".`);
    if (typeof v !== "string") throw new Error(`GitHub import: ${field}.${k} must be a string.`);
    out[k as PromptKind] = v;
  }
  return out;
}

export function parseGitHubExportData(raw: Record<string, unknown>): GitHubExportData {
  if (!isPlainObject(raw)) throw new Error("GitHub import: data must be an object.");
  if (raw.version !== 1) throw new Error(`GitHub import: unsupported data version "${String(raw.version)}".`);

  let connection: RepoRef | undefined;
  if (raw.connection !== undefined) {
    if (!isRepo(raw.connection)) throw new Error("GitHub import: connection must have non-empty host, owner, and name.");
    const candidate: RepoRef = {
      host: raw.connection.host.trim().toLowerCase(),
      owner: raw.connection.owner.trim(),
      name: raw.connection.name.trim(),
    };
    if (candidate.host.startsWith("-") || candidate.owner.startsWith("-") || candidate.name.startsWith("-")) {
      throw new Error("GitHub import: connection host, owner, and name must not start with '-'.");
    }
    const parsed = parseRepo(repoArg(candidate));
    if (!parsed || parsed.host !== candidate.host || parsed.owner !== candidate.owner || parsed.name !== candidate.name) {
      throw new Error("GitHub import: connection is not a valid GitHub repository.");
    }
    connection = parsed;
  }

  let savedViews: Partial<Record<ItemKind, SavedView[]>> | undefined;
  if (raw.savedViews !== undefined) {
    if (!isPlainObject(raw.savedViews)) throw new Error("GitHub import: savedViews must be an object.");
    savedViews = {};
    if (raw.savedViews.pr !== undefined) savedViews.pr = parseSavedViewList(raw.savedViews.pr, "pr", "savedViews.pr");
    if (raw.savedViews.issue !== undefined) savedViews.issue = parseSavedViewList(raw.savedViews.issue, "issue", "savedViews.issue");
  }

  let prefs: Prefs | undefined;
  if (raw.prefs !== undefined) {
    if (!isPlainObject(raw.prefs)) throw new Error("GitHub import: prefs must be an object.");
    if (raw.prefs.kind !== undefined && raw.prefs.kind !== "pr" && raw.prefs.kind !== "issue") {
      throw new Error(`GitHub import: prefs.kind must be "pr" or "issue".`);
    }
    if (raw.prefs.query !== undefined) {
      if (!isPlainObject(raw.prefs.query)) throw new Error("GitHub import: prefs.query must be an object.");
      if (raw.prefs.query.pr !== undefined && typeof raw.prefs.query.pr !== "string") {
        throw new Error("GitHub import: prefs.query.pr must be a string.");
      }
      if (raw.prefs.query.issue !== undefined && typeof raw.prefs.query.issue !== "string") {
        throw new Error("GitHub import: prefs.query.issue must be a string.");
      }
    }
    prefs = prefsOf(raw.prefs);
  }

  const prompts = raw.prompts !== undefined ? parsePromptMap(raw.prompts, "prompts") : undefined;
  const sharedPrompts = raw.sharedPrompts !== undefined ? parsePromptMap(raw.sharedPrompts, "sharedPrompts") : undefined;

  return {
    version: 1,
    ...(connection ? { connection } : {}),
    ...(savedViews && ((savedViews.pr?.length ?? 0) > 0 || (savedViews.issue?.length ?? 0) > 0) ? { savedViews } : {}),
    ...(prefs ? { prefs } : {}),
    ...(prompts && Object.keys(prompts).length > 0 ? { prompts } : {}),
    ...(sharedPrompts && Object.keys(sharedPrompts).length > 0 ? { sharedPrompts } : {}),
  };
}

export function exportGitHubWorkspace(
  context: Pick<PluginWorkspaceTransferContext, "storage" | "sharedStorage">,
): Record<string, unknown> | null {
  const rawConn = context.storage.get("connection");
  const connection = isRepo(rawConn) ? { host: rawConn.host, owner: rawConn.owner, name: rawConn.name } : undefined;
  const views = savedViewsOf(context.storage.get("savedViews"));
  const hasViews = views.pr.length > 0 || views.issue.length > 0;
  const rawPrefs = context.storage.get("prefs");
  const prefs = rawPrefs !== undefined ? prefsOf(rawPrefs) : undefined;
  const exportPrefs = prefs && hasNonDefaultPrefs(prefs) ? prefs : undefined;
  const prompts = promptLevelOf(context.storage.get("prompts"));
  const hasPrompts = Object.keys(prompts).length > 0;

  // Skip workspaces without any GitHub data so global prompts aren't duplicated into every unrelated workspace.
  if (!connection && !hasViews && !exportPrefs && !hasPrompts) return null;

  const sharedPrompts = promptLevelOf(context.sharedStorage.get("prompts"));
  const hasSharedPrompts = Object.keys(sharedPrompts).length > 0;

  const payload: GitHubExportData = {
    version: 1,
    ...(connection ? { connection } : {}),
    ...(hasViews
      ? {
          savedViews: {
            ...(views.pr.length > 0 ? { pr: views.pr } : {}),
            ...(views.issue.length > 0 ? { issue: views.issue } : {}),
          },
        }
      : {}),
    ...(exportPrefs ? { prefs: exportPrefs } : {}),
    ...(hasPrompts ? { prompts } : {}),
    ...(hasSharedPrompts ? { sharedPrompts } : {}),
  };
  return payload as unknown as Record<string, unknown>;
}

function compareViews(local: SavedView[], incoming: SavedView[] | undefined): { hasNew: boolean; differs: boolean } {
  let hasNew = false;
  let differs = false;
  for (const view of incoming ?? []) {
    const match = local.find((each) => each.name.toLowerCase() === view.name.toLowerCase());
    if (!match) hasNew = true;
    else if (match.query.trim() !== view.query) differs = true;
  }
  return { hasNew, differs };
}

function comparePrompts(
  local: Partial<Record<PromptKind, string>>,
  incoming: Partial<Record<PromptKind, string>> | undefined,
): { hasNew: boolean; differs: boolean } {
  let hasNew = false;
  let differs = false;
  for (const [k, v] of Object.entries(incoming ?? {})) {
    const current = local[k as PromptKind];
    if (current === undefined) hasNew = true;
    else if (current !== v) differs = true;
  }
  return { hasNew, differs };
}

export function planGitHubWorkspaceImport(
  rawData: Record<string, unknown>,
  context: Pick<PluginWorkspaceTransferContext, "storage" | "sharedStorage">,
): PluginWorkspaceTransferPlan {
  const data = parseGitHubExportData(rawData);
  const differs = new Set<string>();
  const cautions: string[] = [];
  let hasNew = false;

  if (data.connection) {
    const localConn = context.storage.get("connection");
    if (!isRepo(localConn)) {
      hasNew = true;
    } else if (
      localConn.host.toLowerCase() !== data.connection.host ||
      localConn.owner !== data.connection.owner ||
      localConn.name !== data.connection.name
    ) {
      differs.add("repository");
    }
  }

  if (data.savedViews) {
    const localViews = savedViewsOf(context.storage.get("savedViews"));
    for (const kind of ["pr", "issue"] as const) {
      const res = compareViews(localViews[kind], data.savedViews[kind]);
      if (res.hasNew) hasNew = true;
      if (res.differs) differs.add("saved views");
    }
  }

  if (data.prefs) {
    const rawLocalPrefs = context.storage.get("prefs");
    const localPrefs = prefsOf(rawLocalPrefs);
    if (JSON.stringify(localPrefs) !== JSON.stringify(data.prefs)) {
      if (rawLocalPrefs === undefined) hasNew = true;
      else differs.add("preferences");
    }
  }

  if (data.prompts) {
    const res = comparePrompts(promptLevelOf(context.storage.get("prompts")), data.prompts);
    if (res.hasNew) hasNew = true;
    if (res.differs) differs.add("prompts");
  }

  if (data.sharedPrompts) {
    const res = comparePrompts(promptLevelOf(context.sharedStorage.get("prompts")), data.sharedPrompts);
    if (res.hasNew) hasNew = true;
    if (res.differs) differs.add("prompts for every workspace");
    if (res.hasNew || res.differs) cautions.push("Updates GitHub prompts for every workspace");
  }

  if (differs.size > 0) {
    return { state: "different", differs: [...differs], needs: [], ...(cautions.length > 0 && { cautions }) };
  }
  return { state: hasNew ? "new" : "same", needs: [], ...(cautions.length > 0 && { cautions }) };
}

function mergeViews(local: SavedView[], incoming: SavedView[] | undefined): SavedView[] {
  const merged = [...local];
  for (const view of incoming ?? []) {
    const idx = merged.findIndex((each) => each.name.toLowerCase() === view.name.toLowerCase());
    if (idx !== -1) merged[idx] = view;
    else merged.push(view);
  }
  return merged;
}

export function applyGitHubWorkspaceImport(
  rawData: Record<string, unknown>,
  context: PluginWorkspaceTransferContext,
  resetWorkspace?: (workspaceId: string) => void,
): void {
  const data = parseGitHubExportData(rawData);

  if (data.connection) {
    context.storage.set("connection", data.connection);
  }
  if (data.savedViews) {
    const local = savedViewsOf(context.storage.get("savedViews"));
    context.storage.set("savedViews", {
      pr: mergeViews(local.pr, data.savedViews.pr),
      issue: mergeViews(local.issue, data.savedViews.issue),
    });
  }
  if (data.prefs) {
    context.storage.set("prefs", data.prefs);
  }
  if (data.prompts) {
    const local = promptLevelOf(context.storage.get("prompts"));
    context.storage.set("prompts", { ...local, ...data.prompts });
  }
  if (data.sharedPrompts) {
    const local = promptLevelOf(context.sharedStorage.get("prompts"));
    context.sharedStorage.set("prompts", { ...local, ...data.sharedPrompts });
  }

  resetWorkspace?.(context.workspace.id);
  context.changed();
}
