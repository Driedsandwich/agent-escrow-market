# Decisions

This file records the decisions that shape the product, who made them, and when.
"Human" means the project owner. Proposals and options were drafted with AI assistance; the choice itself was made by the human.

## Before the start (words only, no code or design)

| Date (UTC) | Decision | By |
|---|---|---|
| 2026-11-23 | Build a market where agents pay agents for coding work only when tests pass ("pay on pass"), chosen from several candidate ideas. | Human |
| 2026-12-01 | Bidding: public lowest price. Bids are visible; at the deadline the lowest bid wins; ties go to the earlier bid. | Human |
| 2026-12-01 | Trust in test results: an evaluator is always required. Payment needs the evaluator's second signature, and the evaluator's key lives outside the sandbox that runs the tests. | Human |
| 2026-12-01 | Anti-cheating: hidden tests. The requester commits a hash of part of the tests before delivery and reveals them afterwards; the evaluator also checks that the delivery did not modify the test files. | Human |

## During the hackathon

(added as decisions are made)
