# How AI tools were used

This project was built with AI assistance. This file says where and how, file by file, so that it can be checked against the repository history. The human decisions are listed separately in `docs/DECISIONS.md`.

## Tools

| Tool | Role |
|---|---|
| Claude Code (Anthropic, Claude Opus) | Planning, writing the specification and the contract interfaces, writing the prompts in `docs/prompts/`, reviewing and testing every change from the other agents, small fixes, commits. |
| Codex CLI (OpenAI, GPT-6.2 Sol) | Implementation of the parts described by the prompts in `docs/prompts/`, run as a headless coding agent on a separate machine. Its output was applied as patches and reviewed before each commit. |
| Claude (Haiku) as a sub-agent | A first-look test of the four UI skeleton mockups: it saw only the images and described what each screen is and what to press next. |
| Image generation (through Codex) | The four grayscale UI skeleton mockups in `docs/design/` (layout only; no final art). |
| Claude (Fable) and Gemini | Brainstorming candidate product names. |

## Spec-driven flow

All prompts that produced code are committed verbatim in `docs/prompts/`, numbered in the order they were sent. The specification they refer to is `docs/SPEC.md`; the agreed contract boundary is `contracts/src/interfaces/`, written before any implementation and not changed by the implementing agent.

## By area

| Area | Written by | Reviewed and changed by Claude Code |
|---|---|---|
| `docs/SPEC.md`, `contracts/src/interfaces/` | Claude Code | — |
| `contracts/src/`, `contracts/test/`, `contracts/script/` | Codex (prompt 01) | Added the rule that a delivery must leave the whole reveal window before expiry (`SubmitTooLate`) and its test; checked deployment gas on anvil (all three contracts under 1,000,000 gas). |
| `packages/core`, `packages/evaluator`, `runner/`, `examples/normalize-date/` | Codex (prompt 02) | Ran the Docker sandbox tests on macOS and added `AEM_WORK_DIR` so Docker on macOS can mount the work files. |
| `integrations/` (ENS names, Bloxchain account) | Codex (prompt 03), on a local fork of Sepolia | Replaced machine-local paths in the logs with the repository URL. |
| `packages/mcp`, `packages/agents`, `scripts/`, `examples/parse-durations/` | Codex (prompt 05) | Ran the whole local demo on macOS with the Docker evaluator (two jobs: one rejected and refunded, one paid) and checked that the logs carry no keys. |
| `board/`, `scripts/snapshot.ts` | Codex (prompt 06) | Fixed the shared core so it also builds for the browser (Web Crypto instead of `node:crypto`), checked the page in Chrome, moved the Pages workflow to `docs/deploy/`. |

## Inside the product

The demo worker agents can call any coding-agent command line as their "brain" (`AEM_SOLVER_CMD`); which model was used in the recorded demo is stated in the demo notes. The evaluator does not use AI: it runs the tests in a network-isolated container.
