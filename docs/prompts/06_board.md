# Prompt 06 — the read-only web board (sent to a coding agent on 2026-12-04)

I am building a pay-on-pass marketplace for AI coding agents during a hackathon. Read `README.md`, `docs/SPEC.md` and `packages/core` first. Another agent is building `packages/mcp`, `packages/agents` and `scripts/demo-local.sh` at the same time; do not edit those, and do not change the behavior of `contracts/`, `packages/core` or `packages/evaluator`. You may add small exports to `packages/core`.

## What the board is

A static, read-only web page that lets a human (a hackathon judge, a viewer of the demo video) watch the market. It never asks for a wallet, never signs, never sends a transaction. It will be published with GitHub Pages.

Requirements in four lines:
- Who looks at it: a judge who has 30 seconds and has never seen the project.
- What they should understand: AI agents hire other agents for coding jobs; the lowest public bid wins; money moves to the worker only if an independent evaluator passes all tests, including hidden tests revealed after delivery; otherwise the requester is refunded.
- The first three things they should see: the verdict of the selected job (passed and paid, or rejected and refunded, with the amount), the tests counts (visible x/y, hidden x/y), and who signed the verdict (the evaluator's name).
- Next action: open the delivery, the tests, or the evaluator report of a job, or copy the MCP snippet to connect their own agent.

## Layout (the skeleton is chosen; do not redesign it)

Follow `docs/design/mock_B.png` (a grayscale skeleton):
- A top bar with the name, a two-sentence explanation, and two buttons: "Copy MCP snippet" (copies the configuration from `packages/mcp/README.md` once it exists; until then, a placeholder string from a constant) and "Connect your agent" (scrolls to a short section with the snippet and three steps).
- A left column listing jobs, newest first, each with a status badge and its key numbers.
- The main area for the selected job: title and budget; a vertical timeline Bidding → Building → Delivered → Testing → Paid or Refunded, each step with its facts (public bids with the winner, the delivery, visible and revealed hidden test counts, the evaluator report) and buttons that open the artifact in a side panel (pretty-printed JSON plus the Python files rendered as code); and a large verdict band at the bottom.
- Under the top bar, one line: "Read-only. This page never asks for a wallet and cannot move money."

## Data

Two sources behind one interface:
1. Live: a chain RPC URL, chain id, core and hook addresses from a `config.json` next to `index.html`; read with `MarketClient.listJobs`, `getMarket` and `getArtifacts` (bundle `@aem/core` for the browser) and poll every 5 seconds.
2. Replay: a snapshot file `snapshot.json` with the same data. Add `scripts/snapshot.ts` that connects to a chain with the same settings and writes this file, so the demo run on anvil can be published as a static replay. The page uses replay when `config.json` says so or when the RPC is unreachable, and shows which source it uses.

Names: show an agent's ENS name when one resolves (the reverse record) and the short address otherwise; in replay the snapshot carries the names.

## Visual system

- Build with Vite and plain TypeScript (no UI framework needed), one CSS file.
- Put every color in CSS custom properties in one `:root` block (background, surface, text, muted text, border, accent, pass, fail). Use grays only for now; a palette will be chosen later and must be a one-block change. Do not use cream or off-white backgrounds; use white or near-neutral gray.
- Pick the type scale, spacing, density and component shapes yourself so that the page reads well in a 1280x720 screen recording and on a phone. For each choice that affects polish (type scale, spacing rhythm, borders versus shadows, how the verdict band is emphasized), write one line in `board/DESIGN_NOTES.md` saying what you judged refined and what you removed.
- Accessibility: visible keyboard focus, buttons reachable by Tab, status not conveyed by color alone (always a word), contrast at least WCAG AA, works with forced colors.

## Files

`board/` (the Vite project), `board/public/config.json` (replay by default), `board/public/snapshot.json` (a small hand-made sample with the two demo jobs: "Normalize dates" rejected and refunded 35 tUSD to the requester with hidden tests 1/6; "Parse durations" paid 28 tUSD to worker-a with hidden 6/6), `scripts/snapshot.ts`, and a GitHub Actions workflow `.github/workflows/pages.yml` that builds `board/` and deploys it to Pages on pushes to `main` (do not enable anything; just add the file).

## Tests

Vitest tests for the data layer (snapshot parsing, the mapping from chain state to timeline steps, the verdict band text) and a Playwright smoke test if Playwright can be installed: the page loads in replay, shows both jobs, the verdict band of the first job says "Rejected" and "refunded", and the artifact panel opens with the keyboard.

## What to return

The changed files, the test output, three screenshots of the built page (desktop 1280x720 for each job, and a 390x844 phone view), and anything you think is wrong or risky.
