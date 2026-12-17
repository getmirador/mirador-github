import type { CanvasHost } from "./mirador/api.ts";
import { GitHubTab } from "./github/tab.ts";
import { applyGitHubWorkspaceImport, exportGitHubWorkspace, planGitHubWorkspaceImport } from "./github/transfer.ts";

const tab = new GitHubTab();

/** Issues and pull requests of the workspace's GitHub repository, in a tab of its canvas, through the gh signed in on this computer. */
const host: CanvasHost = {
  items: {},
  tools: {},
  workspaceTab: tab,
  workspaceTransfer: {
    exportWorkspace: (context) => exportGitHubWorkspace(context),
    planImportWorkspace: (data, context) => planGitHubWorkspaceImport(data, context),
    importWorkspace: (data, context) => applyGitHubWorkspaceImport(data, context, (id) => tab.resetWorkspace(id)),
  },
};

export default host;
