# EchoPaper

Unpack the release in a stable directory on the host that can access the EchoPaper workspace. The CLI uses Node.js 22.13 or newer, which includes SQLite for evidence lookup. The host supplies the model. To try a read-only command without saving any settings, run `node dist/cli.mjs projects --workspace "/absolute/path/to/workspace"`. The included manifests use a saved `default` profile on the execution host.

```sh
node dist/cli.mjs bind --workspace "/absolute/path/to/workspace" --profile default --project PROJECT_ID
```

Omit `--project` to bind the workspace without narrowing it to one project. The profile starts read-only. On a profile authorized for edits or builds, add `--allow-write` or `--allow-build` respectively. Building requires an existing Tectonic installation and suitable local compile resources.

Inspect a binding with `node dist/cli.mjs profile`. To replace it, repeat the bind command with `--expected-hash HASH` using the hash from that inspection and the complete allowed scope. Reconnect the MCP client after changing a profile. For an absolute command and argument list to copy into local MCP settings, run `node dist/cli.mjs config`. Keep that output private. You can also use `config --workspace "/absolute/path/to/workspace" --project PROJECT_ID` without saving a profile.

The host can send returned excerpts to a model. Use the narrowest useful project scope. Write access lets the host apply edits. The confirmation hash identifies a proposal, and your host controls human approval. A proposal stores private snapshots under `.workbench/plugin-changes/` in that paper. Keep them out of version control and shared archives. Save external editor buffers before applying changes. An older running workbench may need a restart before edits or builds.

## Open the existing workbench

Run `node dist/cli.mjs ui --section papers` to open the paper list on this machine. The command verifies that the running workbench serves the bound workspace. It uses that installation's interface, research features and user permissions. The ZIP includes the launcher. The original application supplies the UI and its local HTTP service. MCP uses stdio and works independently of that service.

- Use `ui` to open the overview or, for a project binding, the writing view. Use `ui --file manuscript/main.tex` with a project binding to open a readable manuscript file. Run `help` for all sections.
- Add `--no-open` to print the verified URL. Use `--port 4173` to check only that port.
- If the workbench is closed, launch EchoPaper or use `ui --start` only with a trusted source checkout. This runs its local startup script, which may install dependencies and build the web app. Choose either `--start` or `--port`. MCP tools cannot launch the workbench.

The source launchers for macOS and Windows start in plugin mode. You can also use `node _system/scripts/control.mjs start --plugin` from the workspace root. The browser keeps the original research workbench, including editing, PDF, review, evidence, translation, OCR and presentation export. General chat, agent tasks and assistant model settings stay with the host. Selected research actions copy task instructions to the clipboard for you to paste in the host. They do not automatically send materials or import results.

A new plugin-mode process reports `capabilities.externalHarness: true` at `/api/health`. Opening `?plugin=1` on an existing server selects the browser interface only. The launcher never replaces a running server. To switch modes, save your work, let active tasks finish and stop EchoPaper normally. Use `node _system/scripts/control.mjs start` without the flag to access the standalone assistant and previously saved conversations.

## Host setup

- **Codex and Antigravity** use the package root containing `plugin.json` and `mcp.json`. The bundled server runs using `node` on the host's `PATH` and the host's plugin root. [Codex local plugins](https://developers.openai.com/plugins/build/plugins), [Antigravity plugins](https://antigravity.google/docs/build-plugins/)
- **T3 Code** can register the `echopaper` entry from `hosts/t3-code.settings.json` under Settings → Tools. Merge the entry into existing settings. [T3 Code tools](https://github.com/pingdotgg/t3code/blob/v0.1.16/docs/user/tools.md)
- **Orca** can use `orca-plugin.json` or register the server in Settings → MCP servers. Choose the applicable workspaces and agents. [Orca MCP servers](https://orca.dev/docs/agents/mcp-servers)

The T3 Code template and Orca manifest use an `echopaper` command on the execution host's `PATH`. Run `npm link` from this directory to make that command available, or manually register `node` with an absolute path to `dist/cli.mjs` followed by `mcp --profile default`. If the host already supplies EchoPaper through the underlying agent, use one registration. Reopen the agent session after registration and ask it to call `paper_context` for the bound project.

For hosts with separate skill installation, use `skills/echopaper` as a skill directory. Third-party licenses for the bundled CLI are in `licenses/`.
