# EchoPaper

Unpack the release in a stable directory on the host that can access the EchoPaper workspace. The CLI uses Node.js 22.13 or newer, which includes SQLite for evidence lookup. The host supplies the model. To try a read-only command without saving any settings, run `node dist/cli.mjs projects --workspace "/absolute/path/to/workspace"`. The included manifests use a saved `default` profile on the execution host.

```sh
node dist/cli.mjs bind --workspace "/absolute/path/to/workspace" --profile default --project PROJECT_ID
```

Omit `--project` to bind the workspace without narrowing it to one project. The profile starts read-only. On a profile authorized for edits or builds, add `--allow-write` or `--allow-build` respectively. Building requires an existing Tectonic installation and suitable local compile resources.

Inspect a binding with `node dist/cli.mjs profile`. To replace it, repeat the bind command with `--expected-hash HASH` using the hash from that inspection and the complete allowed scope. Reconnect the MCP client after changing a profile. For an absolute command and argument list to copy into local MCP settings, run `node dist/cli.mjs config`. Keep that output private. You can also use `config --workspace "/absolute/path/to/workspace" --project PROJECT_ID` without saving a profile.

The host can send returned excerpts to a model. Use the narrowest useful project scope. Write access lets the host apply edits. The confirmation hash identifies a proposal, and your host controls human approval. A proposal stores private snapshots under `.workbench/plugin-changes/` in that paper. Keep them out of version control and shared archives. Save external editor buffers before applying changes. An older running workbench may need a restart before edits or builds.

- **Codex and Antigravity** use the package root containing `plugin.json` and `mcp.json`. The bundled server runs using `node` on the host's `PATH` and the host's plugin root. [Codex local plugins](https://developers.openai.com/plugins/build/plugins), [Antigravity plugins](https://antigravity.google/docs/build-plugins/)
- **T3 Code** can register the `echopaper` entry from `hosts/t3-code.settings.json` under Settings → Tools. Merge the entry into existing settings. [T3 Code tools](https://github.com/pingdotgg/t3code/blob/v0.1.16/docs/user/tools.md)
- **Orca** can use `orca-plugin.json` or register the server in Settings → MCP servers. Choose the applicable workspaces and agents. [Orca MCP servers](https://orca.dev/docs/agents/mcp-servers)

The T3 Code template and Orca manifest use an `echopaper` command on the execution host's `PATH`. Run `npm link` from this directory to make that command available, or manually register `node` with an absolute path to `dist/cli.mjs` followed by `mcp --profile default`. If the host already supplies EchoPaper through the underlying agent, use one registration. Reopen the agent session after registration and ask it to call `paper_context` for the bound project.

For hosts with separate skill installation, use `skills/echopaper` as a skill directory. Third-party licenses for the bundled CLI are in `licenses/`.
