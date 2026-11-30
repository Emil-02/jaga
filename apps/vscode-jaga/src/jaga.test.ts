import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import {
  callTool,
  ChildLike,
  connect,
  GO_RUN_PACKAGE,
  isToolError,
  parseResponseLine,
  resolveCommand,
  splitCommand,
  SpawnFn,
  textFromResult,
} from "./jaga";

type Request = { id: number; method: string; params?: unknown };

class FakeChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed = false;
  requests: Request[] = [];

  constructor(responder?: (request: Request, child: FakeChild) => void) {
    super();
    this.stdin.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString("utf8").split("\n")) {
        if (!line.trim()) {
          continue;
        }
        const request = JSON.parse(line) as Request;
        this.requests.push(request);
        responder?.(request, this);
      }
    });
  }

  writeResponse(response: unknown): void {
    this.stdout.write(`${JSON.stringify(response)}\n`);
  }

  kill(): boolean {
    this.killed = true;
    return true;
  }
}

const fakeSpawn = (child: FakeChild, calls: Array<{ command: string; args: readonly string[] }>): SpawnFn =>
  (command, args) => {
    calls.push({ command, args });
    return child as unknown as ChildLike;
  };

test("parseResponseLine dan helper hasil tool", () => {
  assert.equal(parseResponseLine(""), undefined);
  assert.equal(parseResponseLine("bukan json"), undefined);
  assert.equal(parseResponseLine("null"), undefined);
  assert.deepEqual(parseResponseLine('  {"jsonrpc":"2.0","id":1,"result":{}}  '), {
    jsonrpc: "2.0",
    id: 1,
    result: {},
  });
  assert.equal(
    textFromResult({ content: [{ type: "text", text: "skor 88" }] }),
    "skor 88",
  );
  assert.equal(textFromResult({ content: [{ type: "text" }] }), "");
  assert.equal(textFromResult(undefined), "");
  assert.equal(isToolError({ isError: true }), true);
  assert.equal(isToolError({ isError: false }), false);
  assert.equal(isToolError(undefined), false);
});

test("splitCommand menghargai kutip", () => {
  assert.deepEqual(splitCommand('  /opt/jaga/jaga-mcp  -root "/tmp/my project" '), [
    "/opt/jaga/jaga-mcp",
    "-root",
    "/tmp/my project",
  ]);
  assert.throws(() => splitCommand('jaga-mcp "buka'), /belum ditutup/);
});

test("resolveCommand: setting lalu PATH lalu go run", () => {
  const env = { PATH: "/bin:/tools" };
  const exists = (path: string): boolean =>
    ["/custom/jaga-mcp", "/tools/jaga-mcp", "/bin/go"].includes(path);

  assert.deepEqual(resolveCommand('"/custom/jaga-mcp" -root /x', env, exists), {
    command: "/custom/jaga-mcp",
    args: ["-root", "/x"],
    source: "setting",
  });
  assert.deepEqual(resolveCommand("", env, exists), {
    command: "/tools/jaga-mcp",
    args: [],
    source: "path",
  });
  assert.deepEqual(resolveCommand("", env, exists), {
    command: "/tools/jaga-mcp",
    args: [],
    source: "path",
  });
  assert.deepEqual(resolveCommand("", { PATH: "/bin" }, exists), {
    command: "/bin/go",
    args: ["run", GO_RUN_PACKAGE],
    source: "go",
  });
  assert.equal(resolveCommand("", env, exists, false).source, "path");
  assert.throws(() => resolveCommand("", { PATH: "/bin" }, exists, false), /tidak ditemukan/);
});

test("connect mencocokkan respons berdasarkan id", async () => {
  const child = new FakeChild((request, target) => {
    if (request.method === "ping") {
      return;
    }
    setTimeout(() => {
      target.writeResponse({ jsonrpc: "2.0", id: request.id, result: { echo: request.method } });
    }, request.id === 1 ? 15 : 0);
  });
  const connection = connect(child as unknown as ChildLike, 1_000);
  const [first, second] = await Promise.all([
    connection.request("initialize", {}),
    connection.request("tools/call", { name: "jaga_check" }),
  ]);
  assert.equal((first.result as { echo: string }).echo, "initialize");
  assert.equal((second.result as { echo: string }).echo, "tools/call");
  assert.deepEqual(child.requests.map((r) => r.id), [1, 2]);
});

test("connect menolak error RPC dan menangani baris terpotong", async () => {
  const child = new FakeChild();
  const connection = connect(child as unknown as ChildLike, 1_000);
  const pending = connection.request("ping", {});
  child.stdout.write('{"jsonrpc":"2.0","id":1,"err');
  child.stdout.write('or":{"code":-32601,"message":"tak dikenal"}}\r\n');
  await assert.rejects(pending, /-32601.*tak dikenal/);
});

test("connect menolak saat child keluar", async () => {
  const child = new FakeChild();
  const connection = connect(child as unknown as ChildLike, 1_000);
  const pending = connection.request("ping", {});
  child.stderr.write("boom\n");
  child.emit("exit", 1);
  await assert.rejects(pending, /kode 1.*boom/);
});

test("callTool mengirim initialize lalu tools/call dengan -root", async () => {
  const child = new FakeChild((request, target) => {
    if (request.method === "initialize") {
      target.writeResponse({
        jsonrpc: "2.0",
        id: request.id,
        result: { protocolVersion: "2025-06-18" },
      });
      return;
    }
    target.writeResponse({
      jsonrpc: "2.0",
      id: request.id,
      result: { content: [{ type: "text", text: '{"score":88,"grade":"A"}' }] },
    });
  });
  const calls: Array<{ command: string; args: readonly string[] }> = [];
  const result = await callTool("jaga_check", {}, {
    workspaceRoot: "/workspace",
    mcpCommand: "/custom/jaga-mcp",
    env: { PATH: "" },
    exists: () => true,
    spawnFn: fakeSpawn(child, calls),
  });

  assert.equal(result.text, '{"score":88,"grade":"A"}');
  assert.equal(result.isError, false);
  assert.deepEqual(child.requests.map((r) => r.method), ["initialize", "tools/call"]);
  assert.deepEqual(calls, [
    { command: "/custom/jaga-mcp", args: ["-root", "/workspace"] },
  ]);
  assert.deepEqual(child.requests[1].params, { name: "jaga_check", arguments: {} });
  assert.equal(child.killed, true);
});

test("callTool meneruskan isError", async () => {
  const child = new FakeChild((request, target) => {
    const result =
      request.method === "initialize"
        ? {}
        : { content: [{ type: "text", text: "path di luar root" }], isError: true };
    target.writeResponse({ jsonrpc: "2.0", id: request.id, result });
  });
  const result = await callTool("jaga_check", { path: "/etc" }, {
    workspaceRoot: "/workspace",
    mcpCommand: "jaga-mcp",
    env: { PATH: "/tools" },
    exists: (path) => path === "/tools/jaga-mcp",
    spawnFn: fakeSpawn(child, []),
  });
  assert.equal(result.text, "path di luar root");
  assert.equal(result.isError, true);
});

test("callTool gagal batas waktu bila respons tidak datang", async () => {
  const child = new FakeChild((request, target) => {
    if (request.method === "initialize") {
      target.writeResponse({ jsonrpc: "2.0", id: request.id, result: {} });
    }
  });
  await assert.rejects(
    callTool("jaga_check", {}, {
      workspaceRoot: "/workspace",
      mcpCommand: "jaga-mcp",
      env: { PATH: "/tools" },
      exists: (path) => path === "/tools/jaga-mcp",
      spawnFn: fakeSpawn(child, []),
      timeoutMs: 50,
    }),
    /tidak merespons tools\/call/,
  );
  assert.equal(child.killed, true);
});
