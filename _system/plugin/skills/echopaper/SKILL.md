---
name: echopaper
description: Use the local EchoPaper binding to inspect a manuscript, trace evidence, audit citations, propose and apply reviewed changes, or compile a specific target.
---

# EchoPaper

- Start with `paper_context` to identify the workspace, project, and configured manuscript targets. If the project is ambiguous, ask which project to use. Read the relevant workspace and project instructions. Maintain the project's single current manuscript and its established structure.
- Use `paper_search` to find locations and `paper_read` to read the relevant lines and obtain the full-file hash. Use `citation_audit` for bibliography checks and `evidence_trace` for evidence links, source versions, and gaps. Cross-check original results and cite their locations. Missing evidence stays missing. Distinguish proposals, implemented methods, and verified results.
- For edits, call `change_preview` using the hashes from your reads, with `null` for a permitted new file. Reopen a saved proposal with `change_inspect`. Never replace a file using a partial read. If a diff is truncated, review the entire proposed edit before proceeding. Apply using `change_apply` when authorized to make the reviewed changes, and use `change_undo` for an authorized reversal. On conflicts, keep the proposal and re-read and compare the files. Retain any author changes. Keep the proposal available for review if the local binding or editor state blocks writing.
- For a requested compilation, use `build_start` for the selected configured target and verify the returned source version. Use `build_status` to report the result, diagnostics, and whether it matches the current source. Check the PDF itself if asked to verify presentation. Submission requirements and standalone submission builds have their own checks.
- For LaTeX writing or scientific revision, follow the project’s approved writing conventions. Ground the paper in the closest prior work, its scope, the concrete difference in the proposed work, and the evidence that could distinguish the two. Keep each claim within the evidence. Scope the work to the author's request and report gaps that affect the conclusion.
