import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

export const PROTOCOL_VERSION = "2025-06-18";
export const GO_RUN_PACKAGE = "github.com/Emil-02/jaga/cmd/jaga-mcp@latest";

export interface SpawnOptions {
  stdio: ["pipe", "pipe", "pipe"];
  windowsHide: boolean;
}

export interface ChildLike {
  stdin: { write(chunk: string): boolean; end(): void } | null;
  stdout: { on(event: "data", listener: (chunk: Buffer | string) => void): unknown } | null;
  stderr: { on(event: "data", listener: (chunk: Buffer | string) => void): unknown } | null;
  on(event: string, listener: (...args: any[]) => void): unknown;
  kill(): boolean;
}

export type SpawnFn = (command: string, args: readonly string[], options: SpawnOptions) => ChildLike;

export interface RpcError {
  code: number;
  message: string;
}

export interface ToolResult {
  content?: Array<{ type?: string; text?: string }>;
  isError?: boolean;
  [key: string]: unknown;
}

export interface RpcResponse {
  jsonrpc?: string;
  id?: number | string | null;
  result?: ToolResult;
  error?: RpcError;
}

export interface ToolResponse {
  text: string;
  isError: boolean;
}

export interface CommandSpec {
  command: string;
  args: string[];
  source: "setting" | "path" | "go";
}

export interface ClientOptions {
  workspaceRoot: string;
  mcpCommand?: string;
  spawnFn?: SpawnFn;
  exists?: (path: string) => boolean;
  env?: NodeJS.ProcessEnv;
  allowGoRun?: boolean;
  timeoutMs?: number;
}

export function splitCommand(input: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | undefined;
  let started = false;
  for (const ch of input.trim()) {
    if (quote) {
      if (ch === quote) {
        quote = undefined;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      started = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (started) {
        tokens.push(current);
        current = "";
        started = false;
      }
      continue;
    }
    current += ch;
    started = true;
  }
  if (quote) {
    throw new Error("jaga.mcpCommand memiliki tanda kutip yang belum ditutup.");
  }
  if (started) {
    tokens.push(current);
  }
  return tokens;
}

function findExecutable(
  name: string,
  env: NodeJS.ProcessEnv,
  exists: (path: string) => boolean,
): string | undefined {
  if (!name) {
    return undefined;
  }
  if (name.includes("/") || name.includes("\\")) {
    return exists(name) ? name : undefined;
  }
  for (const dir of (env.PATH ?? env.Path ?? "").split(delimiter)) {
    if (!dir) {
      continue;
    }
    const candidate = join(dir, name);
    if (exists(candidate)) {
      return candidate;
    }
    if (process.platform === "win32" && exists(`${candidate}.exe`)) {
      return `${candidate}.exe`;
    }
  }
  return undefined;
}

export function resolveCommand(
  setting: string,
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = existsSync,
  allowGoRun = true,
): CommandSpec {
  const tokens = splitCommand(setting);
  if (tokens.length > 0) {
    const configured = findExecutable(tokens[0], env, exists);
    if (configured) {
      return { command: configured, args: tokens.slice(1), source: "setting" };
    }
  }
  const onPath = findExecutable("jaga-mcp", env, exists);
  if (onPath) {
    return { command: onPath, args: [], source: "path" };
  }
  if (allowGoRun) {
    const go = findExecutable("go", env, exists);
    if (go) {
      return { command: go, args: ["run", GO_RUN_PACKAGE], source: "go" };
    }
  }
  throw new Error(
    "jaga-mcp tidak ditemukan. Set jaga.mcpCommand, pasang binary di PATH, atau pasang Go untuk fallback go run.",
  );
}

export function parseResponseLine(line: string): RpcResponse | undefined {
  const trimmed = line.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(trimmed) as RpcResponse;
    return parsed && typeof parsed === "object" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function textFromResult(result: ToolResult | undefined): string {
  const first = result?.content?.[0];
  return typeof first?.text === "string" ? first.text : "";
}

export function isToolError(result: ToolResult | undefined): boolean {
  return result?.isError === true;
}

interface Pending {
  resolve: (response: RpcResponse) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface RpcConnection {
  request(method: string, params: unknown): Promise<RpcResponse>;
}

export function connect(child: ChildLike, timeoutMs = 30_000): RpcConnection {
  const pending = new Map<number, Pending>();
  let nextId = 1;
  let buffer = "";
  let stderr = "";
  let failure: Error | undefined;

  child.stdout?.on("data", (chunk: Buffer | string) => {
    buffer += chunk.toString("utf8");
    let index = buffer.indexOf("\n");
    while (index !== -1) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      const response = parseResponseLine(line);
      if (response) {
        const id = typeof response.id === "number" ? response.id : Number(response.id);
        const entry = pending.get(id);
        if (entry) {
          pending.delete(id);
          clearTimeout(entry.timer);
          if (response.error) {
            entry.reject(new Error(`jaga-mcp RPC ${response.error.code}: ${response.error.message}`));
          } else {
            entry.resolve(response);
          }
        }
      }
      index = buffer.indexOf("\n");
    }
  });

  child.stderr?.on("data", (chunk: Buffer | string) => {
    stderr += chunk.toString("utf8");
  });

  const failAll = (error: Error): void => {
    failure = error;
    for (const [id, entry] of pending) {
      pending.delete(id);
      clearTimeout(entry.timer);
      entry.reject(error);
    }
  };

  child.on("error", (error: Error) => failAll(error));
  child.on("exit", (code: number | null) => {
    const detail = stderr.trim();
    failAll(new Error(`jaga-mcp keluar dengan kode ${code}${detail ? `: ${detail}` : ""}`));
  });

  return {
    request(method: string, params: unknown): Promise<RpcResponse> {
      if (failure) {
        return Promise.reject(failure);
      }
      const id = nextId++;
      return new Promise<RpcResponse>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`jaga-mcp tidak merespons ${method} dalam ${timeoutMs} ms.`));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        const line = `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`;
        try {
          if (!child.stdin || !child.stdin.write(line)) {
            pending.delete(id);
            clearTimeout(timer);
            reject(new Error("Gagal menulis ke stdin jaga-mcp."));
          }
        } catch (error) {
          pending.delete(id);
          clearTimeout(timer);
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    },
  };
}

const defaultSpawn: SpawnFn = (command, args, options) =>
  spawn(command, args, options) as unknown as ChildLike;

export async function callTool(
  name: string,
  args: Record<string, unknown>,
  options: ClientOptions,
): Promise<ToolResponse> {
  const spec = resolveCommand(
    options.mcpCommand ?? "",
    options.env,
    options.exists,
    options.allowGoRun,
  );
  const child = (options.spawnFn ?? defaultSpawn)(spec.command, [...spec.args, "-root", options.workspaceRoot], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  const connection = connect(child, options.timeoutMs ?? 30_000);
  try {
    await connection.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "jaga-vscode", version: "0.1.0" },
    });
    const response = await connection.request("tools/call", { name, arguments: args });
    return {
      text: textFromResult(response.result),
      isError: isToolError(response.result),
    };
  } finally {
    try {
      child.stdin?.end();
    } catch {
      void 0;
    }
    child.kill();
  }
}
