# jaga untuk VS Code

Ekstensi VS Code yang memanggil [`jaga-mcp`](../../cmd/jaga-mcp/main.go) lewat JSON-RPC 2.0 over stdio.
Pemeriksaan tetap berjalan lokal: tidak ada akun, tidak ada data yang dikirim keluar.

## Perintah

| Perintah | Fungsi |
|---|---|
| `jaga: Check Workspace` | Jalankan `jaga_check`, tampilkan skor di status bar. |
| `jaga: Gate (sebelum commit/deploy)` | Jalankan `jaga_gate` dengan ambang `jaga.failOn`. |
| `jaga: Copy Badge SVG` | Jalankan `jaga_badge`, salin SVG ke clipboard. |
| `jaga: Fix Plan (dry-run)` | Jalankan `jaga_fix` tanpa `apply`, tampilkan rencana di panel Output. |

## Pengaturan

| Setting | Default | Keterangan |
|---|---|---|
| `jaga.mcpCommand` | `""` | Path/perintah ke `jaga-mcp`. Kosongkan untuk mencari di `PATH`, lalu fallback ke `go run github.com/Emil-02/jaga/cmd/jaga-mcp@latest` bila Go tersedia. |
| `jaga.failOn` | `high` | Ambang untuk `jaga.gate`: `low`, `medium`, `high`, atau `critical`. |
| `jaga.mcp.register` | `true` | Daftarkan jaga sebagai server MCP ke VS Code bila API `lm.registerMcpServerDefinitionProvider` tersedia. |

Ekstensi secara otomatis mendeteksi dukungan MCP di VS Code: pada versi yang tidak menyediakan API
tersebut, perintah di atas tetap berfungsi lewat koneksi JSON-RPC langsung.

## Pengembangan

```sh
npm install
npm run compile
npm test
npm run lint
```

`npm run compile` membundel `src/extension.ts` menjadi `dist/extension.js` dengan esbuild.
`npm test` mengompilasi TypeScript ke `out/` lalu menjalankan tes unit klien JSON-RPC dengan
`node --test` (spawn server diganti proses palsu, jadi tidak perlu binary jaga terpasang).
