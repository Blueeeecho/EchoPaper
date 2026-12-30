# EchoPaper

Unpack the release in a stable directory on the host that can access the EchoPaper workspace. The CLI uses Node.js 22.13 or newer, which includes SQLite for evidence lookup. The host supplies the model. To try a read-only command without saving any settings, run `node dist/cli.mjs projects --workspace "/absolute/path/to/workspace"`. The included manifests use a saved `default` profile on the execution host.

```sh
node dist/cli.mjs bind --workspace "/absolute/path/to/workspace" --profile default --project PROJECT_ID
```

`--project PROJECT_ID` selects one paper. With a portable workspace, `--topic TOPIC_ID` selects the papers in one research project. You can also select the absolute path of the research project directory or a paper directory such as `/absolute/path/to/workspace/Graph Research/写作/PROJECT_ID`. Passing the root alone allows access to its visible papers. Legacy `papers/PROJECT_ID` paths still work. The profile starts read-only. On a profile authorized for edits or builds, add `--allow-write` or `--allow-build` respectively. Building requires an existing Tectonic installation and suitable local compile resources.

Use a separate `--profile NAME` to keep each workspace or project binding available. Inspect a binding with `node dist/cli.mjs profile`, adding `--profile NAME` for a named binding. To replace it, repeat the bind command with the complete allowed scope and `--expected-hash HASH` from that inspection. Rebind after moving a workspace, then reconnect the MCP client. Switching projects in the browser leaves the current MCP session bound to its original selection. For an absolute command and argument list to copy into local MCP settings, run `node dist/cli.mjs config`. Keep that output private. You can also use `config --workspace "/absolute/path/to/workspace" --project PROJECT_ID` for a direct binding.

The host can send returned excerpts to a model. Use the narrowest useful project scope. Write access lets the host apply edits. The confirmation hash identifies a proposal, and your host controls human approval. A proposal stores private snapshots under `.workbench/plugin-changes/` in that paper. Keep them out of version control and shared archives. Save external editor buffers before applying changes. An older running workbench may need a restart before edits or builds.

## Write to one paper

Authoring is opt-in. It adds lookup by exact name, read access to linked research records and a static layout check. A read-only lookup leaves manuscripts untouched. After an explicit writing request, use a separate single-paper binding on the authorized execution host. The example assumes `DEMO` is the resolved paper ID.

```sh
node dist/cli.mjs resolve "Example study" --workspace "/absolute/path/to/workspace" --authoring
node dist/cli.mjs config --workspace "/absolute/path/to/workspace" --project DEMO --authoring --allow-write --allow-build
```

Register the resulting stdio entry in the host, or run `call TOOL --input -` with that same authorized selection and JSON on stdin. Use `paper_resolve`, then `paper_context` and `writing_sources`. Check the manuscript entry and saved versions. Review each `change_preview` before `change_apply`, reread the result and run `writing_check`. In authoring mode, edits and builds require a single-paper binding. Pass `manifestHash` from `paper_context` as `expectedManifestHash` in each preview. Pin builds with the original `expectedTargetMain` and the latest `expectedSourceHash` (CLI `--expected-main` and `--expected-hash`). Writing, compiling and inspecting the PDF are separate steps. The host may have only some of these permissions.

To add an approved PNG, JPEG or PDF up to 3 MiB, use `node dist/cli.mjs figure add "/absolute/path/plot.pdf" --workspace "/absolute/path/to/workspace" --project DEMO --authoring --allow-write --expected-manifest-hash MANIFEST_HASH`. Use the selected paper's `manifestHash`. The CLI reads a local file, checks the bytes saved under `manuscript/tab_and_fig/` and refuses to replace existing files. Use a portable filename with a lowercase extension. Create its TeX wrapper separately.

For an explicitly requested new paper, use `--authoring --allow-create` in a workspace or topic binding with its workbench running. `paper_create` takes a new `projectId`, title and an existing `topicId` or a requested `newTopic`. Creation grants no edit or build rights. Single-paper bindings cannot create siblings. Check the same ID and topic link after an uncertain response.

## Check your setup

Run `node dist/cli.mjs info` before binding to see the plugin version and bundled skill directories. Use `--version` for just the plugin version. Host activation and the manuscript's chosen writing style are separate. Run `node dist/cli.mjs doctor --profile default` on the execution host. To inspect a folder without saving a profile, use `node dist/cli.mjs doctor --workspace "/absolute/path/to/workspace"`. The report shows the local runtime, scope, visible counts, effective permissions and available tools. It omits paper names and paths. A permission may apply to only some papers. Check `paper_context` for the individual target and reconnect your host after changing the binding.

For writing, use the [revision guide](skills/echopaper/references/revision.md) with the author's chosen writing style. Read the entire file before proposing a replacement. A complete range can omit other lines. Start `paper_read` without a range. If `complete` is false, pass each `next` object back unchanged until there are no more pages. Preserve line endings and the final newline. See the [skill](skills/echopaper/SKILL.md) for joining split lines.

For an individual paper, `paper_context` includes `writingGuide.skill`, `rules` and the revision hash of that excerpt. These come from this installation, including for MCP clients that cannot discover skills. Check both the active guide and the actual target before preparing a full manuscript. A matching revision identifies the instructions. Check the resulting draft separately.

## Open the existing workbench

Run `node dist/cli.mjs ui --section papers` to open the paper list on this machine. The command verifies that the running workbench serves the bound workspace. It uses that installation's interface, research features and user permissions. The ZIP includes the launcher. The original application supplies the UI and its local HTTP service. MCP uses stdio and works independently of that service.

- Use `ui` to open the overview, the bound research project or the bound paper's writing view. Use `ui --file manuscript/main.tex` with a paper binding to open a readable manuscript file. Run `help` for all sections. Both `--section experiments` and the compatibility alias `--section results` open the experiment-record list, where you can switch to the paper-evidence tab.
- Add `--no-open` to print the verified URL. Use `--port 4173` to check only that port.
- If the workbench is closed, open EchoPaper and select the bound workspace. To use `ui --start` from the standalone bundle, set `ECHOPAPER_CONTROL_PATH` to the absolute path of your installed `control.mjs`. The source CLI uses its own installed script. The startup command passes the selected workspace as an argument. Choose either `--start` or `--port`. Workbench launch is a CLI operation.

The source launchers for macOS and Windows start in plugin mode. You can also use `node _system/scripts/control.mjs start --plugin` from the workspace root. The browser keeps the original research workbench, including editing, PDF, review, evidence, translation, OCR and presentation export. General chat, agent tasks and assistant model settings stay with the host.

### Send a research request to your host

Use **研究 → 交给宿主写作** to request changes to a selection, a file or a manuscript, with an optional build. Review the proposed scope and instructions first. A handoff receipt confirms transmission only. The host needs a matching binding and permission to save. For read-only feedback, use **研究 → 交给宿主审阅** on a saved manuscript, or choose a host action for search terms, paper analysis, questions, graph extraction, outlines or slide revisions. Review the text and destination, then confirm. Choose a general review, paragraph revision, structural critique or check of experimental numbers. The request identifies the paper ID, paper-relative file, saved version and any selected line ranges. The workbench does not attach the manuscript. Your host handles execution, permissions, history and replies. EchoPaper does not automatically import the answer.

- **Codex** lists recent interactive sessions for this workspace through the local [app-server](https://developers.openai.com/codex/app-server/). It rechecks the session before using [`codex queue`](https://github.com/openai/codex/blob/main/codex-rs/cli/src/main.rs) with `--resume`. A queue receipt confirms submission. Open the session if it does not resume.
- **[T3 Code](https://github.com/pingdotgg/t3code/blob/main/docs/user/outside-agents.md)** requests the original project folder using `--local` when supported. The older CLI is accepted only when its help confirms that default. **[Orca](https://orca.dev/docs/cli/reference)** targets `--environment local` and the current workspace path. Both require compatible local CLIs and host setup.
- **[Antigravity](https://antigravity.google/press/)** on macOS opens a prefilled draft. Check the workspace and send it inside Antigravity.

These controls require an updated plugin-mode workbench. They are available in the local UI only. The server validates a single-use confirmation for up to five minutes. If the receipt is missing or unexpected, verify the session in your host before making another request. The host's own file permissions can extend beyond the MCP binding. Some hosts receive text in local command arguments or a desktop link, so keep secrets out of requests.

A new plugin-mode process reports `capabilities.externalHarness: true` at `/api/health`. Opening `?plugin=1` on an existing server selects the browser interface only. The launcher never replaces a running server. To switch modes, save your work, let active tasks finish and stop EchoPaper normally. Use `node _system/scripts/control.mjs start` without the flag to access the standalone assistant and previously saved conversations.

## Host setup

- **Codex and Antigravity** use the package root containing `plugin.json` and `mcp.json`. The bundled server runs using `node` on the host's `PATH` and the host's plugin root. [Codex local plugins](https://developers.openai.com/plugins/build/plugins), [Antigravity plugins](https://antigravity.google/docs/build-plugins/)
- **T3 Code** can register the `echopaper` entry from `hosts/t3-code.settings.json` under Settings → Tools. Merge the entry into existing settings. [T3 Code tools](https://github.com/pingdotgg/t3code/blob/main/docs/user/tools.md)
- **Orca** can use `orca-plugin.json` or register the server in Settings → MCP servers. Choose the applicable workspaces and agents. [Orca MCP servers](https://orca.dev/docs/agents/mcp-servers)

The T3 Code template and Orca manifest use an `echopaper` command on the execution host's `PATH`. Run `npm link` from this directory to make that command available, or manually register `node` with an absolute path to `dist/cli.mjs` followed by `mcp --profile default`. If the host already supplies EchoPaper through the underlying agent, use one registration. Reopen the agent session after registration and ask it to call `paper_context` for the bound project.

For hosts with separate skill installation, use `skills/echopaper` as a skill directory. Private builds made with `--with-ccfa` have the `echopaper-personal` name and include `skills/ccfa-writing` with its optional Python 3 manuscript audit. Third-party licenses for the bundled CLI are in `licenses/`.
