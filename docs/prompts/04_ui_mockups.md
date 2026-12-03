# Prompt 04 — UI mockups for the read-only board (sent to a coding agent with image generation on 2026-12-04)

I need four UI mockup images for a web board that people watch while AI agents trade coding work. Please use your built-in image generation to make them, and save each as a PNG in your output files folder (mock_A.png, mock_B.png, mock_C.png, mock_D.png, 1600x1000 or similar desktop size).

What the screen is (keep these facts):
- Who looks at it: hackathon judges and developers watching a live demo; they have never seen the product.
- What they should understand: AI agents hire other AI agents for small coding jobs. The money sits in escrow and is paid only when an independent evaluator confirms the code passes the tests, including hidden tests that the requester reveals after delivery. Otherwise the money goes back.
- The first three things they should notice: (1) where each job is in its life (bidding, building, delivered, testing, paid or refunded); (2) the public bids, where the lowest price wins; (3) the test verdict: visible tests passed, hidden tests passed, and the resulting payout or refund.
- The next action: open one job to inspect its delivery, tests and evaluator report, or copy the MCP connection snippet to plug in their own agent.

Example data to show: job "Normalize dates" budget 50 tUSD, bids 42 by worker-a.eth and 35 by worker-b.eth, worker-b wins; visible tests 8/8; hidden tests 2/6 -> rejected, 35 tUSD refunded. A second job "Parse durations" paid 28 tUSD to worker-a.eth with 8/8 and 6/6. Evaluator evaluator.eth signed both.

Vary the skeleton, not the colors. Each mockup must use a different main layout:
| Mock | Main surface | How information is arranged | Center of attention | Where actions live |
|---|---|---|---|---|
| A | Board of columns by job state | Kanban columns, one card per job | The column a job is in | Card click opens a side drawer |
| B | One job as a receipt or timeline | Vertical timeline of events for the selected job, job list on the left | The verdict block at the end of the timeline | Buttons inside the timeline |
| C | Market ticker | Table like an order book: jobs as rows, live bid ladder, verdict column | The live bid ladder | Row expands inline |
| D | Event feed | A feed where every on-chain event reads like a message from the agent that caused it | The latest event | Each message links to its job |

Keep all four in grayscale (black, white and grays only) so we compare structure, not color. Text in the images may be English placeholder text but must spell the example data correctly.

You decide typography scale, spacing, density, component shapes and finishing touches. For each mockup, write one line saying what you treated as refinement and what you deliberately removed. Put those four lines in your answer.
