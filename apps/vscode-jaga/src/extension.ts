import { existsSync } from "node:fs";
import * as vscode from "vscode";
import { callTool, resolveCommand, ToolResponse } from "./jaga";

interface ScanResult {
  score?: number;
  grade?: string;
  allowed?: boolean;
  message?: string;
  findings?: unknown[];
}

interface McpApi {
  registerMcpServerDefinitionProvider(id: string, provider: unknown): vscode.Disposable;
  McpStdioServerDefinition?: new (
    label: string,
    command: string,
    args?: readonly string[],
    env?: Record<string, string>,
  ) => unknown;
}

let outputChannel: vscode.OutputChannel | undefined;
let statusBar: vscode.StatusBarItem | undefined;

function settings(): { mcpCommand: string; failOn: string; registerMcp: boolean } {
  const cfg = vscode.workspace.getConfiguration("jaga");
  return {
    mcpCommand: cfg.get<string>("mcpCommand", ""),
    failOn: cfg.get<string>("failOn", "high"),
    registerMcp: cfg.get<boolean>("mcp.register", true),
  };
}

function workspaceRoot(): string {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    throw new Error("Buka folder workspace terlebih dahulu sebelum memakai jaga.");
  }
  const editor = vscode.window.activeTextEditor;
  const active = editor ? vscode.workspace.getWorkspaceFolder(editor.document.uri) : undefined;
  return (active ?? folders[0]).uri.fsPath;
}

function output(): vscode.OutputChannel {
  if (!outputChannel) {
    outputChannel = vscode.window.createOutputChannel("jaga");
  }
  return outputChannel;
}

async function runTool(name: string, args: Record<string, unknown>): Promise<ToolResponse> {
  const response = await callTool(name, args, {
    workspaceRoot: workspaceRoot(),
    mcpCommand: settings().mcpCommand,
  });
  if (response.isError) {
    throw new Error(response.text || "jaga-mcp mengembalikan isError.");
  }
  return response;
}

function parseResult(text: string): ScanResult {
  try {
    return JSON.parse(text) as ScanResult;
  } catch {
    throw new Error(`Respons jaga bukan JSON: ${text.slice(0, 200)}`);
  }
}

function updateStatus(result: ScanResult): void {
  if (!statusBar || typeof result.score !== "number") {
    return;
  }
  const label = `${result.score}/100${result.grade ? ` (${result.grade})` : ""}`;
  statusBar.text = `$(shield) jaga: ${label}`;
  statusBar.tooltip = `jaga — skor ${label}`;
  statusBar.color = new vscode.ThemeColor(
    result.score >= 80 ? "testing.iconPassed" : result.score >= 60 ? "testing.iconQueued" : "testing.iconFailed",
  );
  statusBar.show();
}

async function check(): Promise<void> {
  const result = parseResult((await runTool("jaga_check", {})).text);
  updateStatus(result);
  const count = result.findings?.length ?? 0;
  await vscode.window.showInformationMessage(
    `jaga: skor ${result.score ?? "?"}/100${result.grade ? ` (${result.grade})` : ""} — ${count} temuan.`,
  );
}

async function gate(): Promise<void> {
  const result = parseResult((await runTool("jaga_gate", { fail_on: settings().failOn })).text);
  updateStatus(result);
  const message = result.message ?? "Gate jaga selesai.";
  if (result.allowed) {
    await vscode.window.showInformationMessage(`jaga: ${message}`);
  } else {
    await vscode.window.showWarningMessage(`jaga: ${message}`);
  }
}

async function badge(): Promise<void> {
  const svg = (await runTool("jaga_badge", {})).text;
  await vscode.env.clipboard.writeText(svg);
  await vscode.window.showInformationMessage("SVG badge jaga disalin ke clipboard.");
}

async function fix(): Promise<void> {
  const plan = (await runTool("jaga_fix", { apply: false, format: "text" })).text;
  const channel = output();
  channel.clear();
  channel.appendLine(plan);
  channel.show(true);
  await vscode.window.showInformationMessage("Rencana perbaikan jaga (dry-run) dibuka di panel Output.");
}

function guarded(handler: () => Promise<void>): () => Promise<void> {
  return async () => {
    try {
      await handler();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      output().appendLine(`jaga: ${message}`);
      await vscode.window.showErrorMessage(`jaga: ${message}`);
    }
  };
}

function registerMcpProvider(): vscode.Disposable | undefined {
  if (!settings().registerMcp) {
    return undefined;
  }
  const lm = (vscode as unknown as { lm?: McpApi }).lm;
  if (!lm || typeof lm.registerMcpServerDefinitionProvider !== "function") {
    return undefined;
  }
  const emitter = new vscode.EventEmitter<void>();
  const listener = vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration("jaga")) {
      emitter.fire();
    }
  });
  const provider = {
    onDidChangeServerDefinitions: emitter.event,
    provideMcpServerDefinitions: () => {
      try {
        const spec = resolveCommand(settings().mcpCommand, process.env, existsSync, true);
        const args = [...spec.args, "-root", workspaceRoot()];
        const Definition = lm.McpStdioServerDefinition;
        const definition = Definition
          ? new Definition("jaga", spec.command, args, {})
          : { label: "jaga", command: spec.command, args };
        return [definition];
      } catch {
        return [];
      }
    },
  };
  const registration = lm.registerMcpServerDefinitionProvider("jaga", provider);
  return vscode.Disposable.from(registration, listener, emitter);
}

export function activate(context: vscode.ExtensionContext): void {
  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBar.name = "jaga";
  statusBar.command = "jaga.check";
  statusBar.text = "$(shield) jaga";
  statusBar.tooltip = "Klik untuk menjalankan jaga check";
  statusBar.show();
  context.subscriptions.push(statusBar);

  const commands: Array<[string, () => Promise<void>]> = [
    ["jaga.check", check],
    ["jaga.gate", gate],
    ["jaga.badge", badge],
    ["jaga.fix", fix],
  ];
  for (const [id, handler] of commands) {
    context.subscriptions.push(vscode.commands.registerCommand(id, guarded(handler)));
  }

  const mcp = registerMcpProvider();
  if (mcp) {
    context.subscriptions.push(mcp);
  }
}

export function deactivate(): void {
  outputChannel?.dispose();
  outputChannel = undefined;
  statusBar = undefined;
}
