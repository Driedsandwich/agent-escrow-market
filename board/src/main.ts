import { JobStatus } from "@aem/core";
import { Buffer } from "buffer";
import type { Address } from "viem";
import { agentName, amountText, parseConfig, parseSnapshot, testCounts, timeline, verdict } from "./data.ts";
import type { Job, Snapshot } from "./data.ts";
import "./style.css";

declare const __MCP_README_SNIPPET__: string | null;
const MCP_PLACEHOLDER = '{\n  "mcpServers": {\n    "aem": {\n      "command": "<path to the Agent Escrow MCP server>"\n    }\n  }\n}';
// Core artifact schemas use Buffer to validate UTF-8. No other Node polyfills are needed.
if (!("Buffer" in globalThis)) Object.assign(globalThis, { Buffer });

const jobList = document.querySelector<HTMLUListElement>("#job-list")!;
const jobCount = document.querySelector<HTMLSpanElement>("#job-count")!;
const main = document.querySelector<HTMLElement>("#selected-job")!;
const sourceLabel = document.querySelector<HTMLParagraphElement>("#source")!;
const dialog = document.querySelector<HTMLDialogElement>("#artifact-panel")!;
const panel = document.querySelector<HTMLDivElement>("#artifact-content")!;
let snapshot: Snapshot | undefined;
let selectedId: string | undefined;
let openerKey: string | undefined;
let currentView = "";
let currentSource = "";
let renderedJob: Job | undefined;
let renderedNames: Snapshot["names"] = {};
let renderedToken: Snapshot["token"] | undefined;
let renderedSource = "";

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.append(...children);
  return node;
}

function agent(data: Snapshot, address: Address) {
  const name = el("span", "agent", agentName(data, address));
  name.title = address;
  return name;
}

function keyNumber(id: string) {
  return `#${id.padStart(2, "0")}`;
}

function amount(data: Snapshot, value: string) {
  return el("span", "amount", amountText(data, value));
}

function metric(label: string, value: string) {
  return el("div", "metric", el("dt", "", label), el("dd", "", value));
}

function renderVerdict(data: Snapshot, job: Job) {
  const outcome = verdict(data, job);
  const counts = testCounts(job);
  const recipient = job.settlement && outcome.recipient
    ? el("p", "verdict-recipient",
      job.settlement.kind === "paid" ? "To worker " : "To requester ",
      agent(data, job.settlement.recipient),
    )
    : null;
  const band = el("section", `verdict verdict-${job.settlement?.kind ?? "open"}`,
    el("div", "verdict-result",
      el("p", "eyebrow", "Verdict"),
      el("h2", "verdict-title", outcome.label),
    ),
    el("div", "verdict-details",
      el("div", "verdict-payment", el("p", "verdict-amount", outcome.amount), ...(recipient ? [recipient] : [])),
      el("dl", "verdict-tests", metric("Visible tests", counts.visible), metric("Hidden tests", counts.hidden)),
      el("p", "verdict-signature",
        outcome.signer ? "Signed by " : "Evaluator ",
        agent(data, job.evaluator),
      ),
    ),
  );
  band.setAttribute("aria-label", "Verdict");
  return band;
}

function renderJobs(data: Snapshot) {
  jobCount.textContent = new Intl.NumberFormat().format(data.jobs.length);
  jobList.replaceChildren(...data.jobs.map((job) => {
    const outcome = verdict(data, job);
    const counts = testCounts(job);
    const button = el("button", "job-card",
      el("span", "job-card-top",
        el("span", "job-number", `Job ${keyNumber(job.id)}`),
        el("span", `badge ${job.settlement?.kind ?? ""}`, outcome.status),
      ),
      el("span", "job-card-title", job.title),
      el("span", "job-card-money", outcome.amount),
      el("span", "job-card-tests",
        el("span", "", "Visible ", el("strong", "", counts.visible)),
        el("span", "", "Hidden ", el("strong", "", counts.hidden)),
      ),
      el("span", "job-card-agent", outcome.signer ? "Evaluator signed: " : "Evaluator ", agent(data, job.evaluator)),
    );
    button.type = "button";
    button.dataset.focus = `job-${job.id}`;
    button.setAttribute("aria-pressed", String(job.id === selectedId));
    button.addEventListener("click", () => {
      selectedId = job.id;
      render();
    });
    return el("li", "", button);
  }));
}

type Artifact = "Delivery" | "Tests" | "Evaluator report";

function artifactButton(label: Artifact, job: Job) {
  const button = el("button", "button button-small artifact-button", label, el("span", "open-glyph", "↗"));
  button.querySelector("span")?.setAttribute("aria-hidden", "true");
  button.type = "button";
  button.dataset.focus = `artifact-${label}`;
  button.setAttribute("aria-haspopup", "dialog");
  button.addEventListener("click", () => openArtifact(job, label, button.dataset.focus));
  return button;
}

function codeBlock(text: string, label: string) {
  const block = el("pre", "code-block", el("code", "", text));
  block.tabIndex = 0;
  block.setAttribute("role", "region");
  block.setAttribute("aria-label", label);
  return block;
}

function artifactDocument(title: string, document: unknown, files: Record<string, string> = {}) {
  const section = el("section", "artifact-document", el("h3", "", title));
  for (const [filename, code] of Object.entries(files)) {
    section.append(
      el("div", "file-heading", el("strong", "", filename), el("span", "", "Python")),
      codeBlock(code, filename),
    );
  }
  const json = el("details", "artifact-json",
    el("summary", "", "JSON"),
    codeBlock(JSON.stringify(document, null, 2), `${title} JSON`),
  );
  json.open = true;
  section.append(json);
  return section;
}

function openArtifact(job: Job, label: Artifact, key: string | undefined) {
  const { task, delivery, hidden, report } = job.artifacts;
  document.querySelector("#artifact-heading")!.textContent = label;
  document.querySelector("#artifact-job")!.textContent = `Job ${keyNumber(job.id)} · ${job.title}`;
  panel.replaceChildren();
  if (label === "Delivery" && delivery) panel.append(artifactDocument("Submitted delivery", delivery, delivery.files));
  if (label === "Evaluator report" && report) panel.append(artifactDocument("Published report", report));
  if (label === "Tests") {
    if (task) panel.append(artifactDocument("Visible tests · task package", task, task.visible_tests));
    if (hidden) panel.append(artifactDocument("Revealed hidden tests", hidden, hidden.files));
    else panel.append(el("p", "muted", job.hiddenRevealed
      ? "Revealed hidden tests could not be read."
      : "Hidden tests have not been revealed."));
  }
  openerKey = key;
  dialog.showModal();
  panel.scrollTop = 0;
}

dialog.addEventListener("close", () => {
  if (openerKey) {
    const opener = [...main.querySelectorAll<HTMLButtonElement>("[data-focus]")].find(
      (button) => button.dataset.focus === openerKey,
    );
    if (opener) opener.focus({ preventScroll: true });
    else main.focus({ preventScroll: true });
  }
});
dialog.addEventListener("click", (event) => {
  if (event.target !== dialog) return;
  const bounds = dialog.getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right ||
      event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
});

function renderTimeline(data: Snapshot, job: Job) {
  const { task, delivery, hidden, report } = job.artifacts;
  const counts = testCounts(job);
  const outcome = verdict(data, job);
  const bidderList = el("ul", "bids", ...job.bids.map((bid) =>
    el("li", "", agent(data, bid.bidder), amount(data, bid.amount)),
  ));
  const bidding = el("div", "bidding-content",
    el("div", "bid-book",
      el("p", "fact-label", "Public bids"),
      job.bids.length ? bidderList : el("p", "muted", "No bids published."),
    ),
    el("div", "bid-winner",
      el("p", "fact-label", job.winner ? "Winning bidder" : "Award"),
      job.winner
        ? el("p", "winner-name", agent(data, job.winner))
        : el("p", "muted", job.bidding === "open" ? "Bidding open" : job.bidding === "unopened" ? "Bidding has not opened" : "No bid awarded"),
    ),
  );
  const building = el("p", "", job.funded && job.winner
    ? el("span", "", "Escrow funded · ", agent(data, job.winner), job.delivered ? " built the solution." : " assigned to build.")
    : job.winner && job.status === JobStatus.Open ? "Bid awarded · awaiting escrow." : "No build started.");
  const delivered = el("div", "artifact-row",
    el("p", "", job.delivered && job.winner
      ? el("span", "", "Solution delivered by ", agent(data, job.winner), ".")
      : "No delivery published."),
    ...(delivery ? [artifactButton("Delivery", job)] : []),
  );
  const testing = el("div", "testing-content",
    el("div", "artifact-row",
      el("dl", "test-facts", metric("Visible tests", counts.visible), metric("Hidden tests", counts.hidden)),
      el("div", "artifact-actions",
        ...(task || hidden ? [artifactButton("Tests", job)] : []),
        ...(report ? [artifactButton("Evaluator report", job)] : []),
      ),
    ),
    ...(report ? [el("p", "report-note",
      outcome.signer ? el("span", "", "Report signed by ", agent(data, job.evaluator), " · ") : "",
      report.reason,
    )] : job.artifactsUnavailable ? [el("p", "report-note", "Some published artifacts could not be read.")] : []),
  );
  let settlement = "Awaiting a verdict.";
  if (job.settlement?.kind === "paid") settlement = "Escrow released to the winning worker.";
  if (job.settlement?.kind === "refunded") {
    settlement = outcome.label === "Expired"
      ? "The job expired. Escrow returned to the requester."
      : "The evaluator rejected the job. Escrow returned to the requester.";
  }
  if (outcome.status === "Cancelled") settlement = "The requester closed the job before escrow was funded.";
  const facts = [bidding, building, delivered, testing, el("p", "", settlement)];
  return el("ol", "timeline", ...timeline(job).map(({ label, state }, index) => {
    const step = el("li", `step step-${state}`,
      el("div", "step-label",
        el("span", "step-marker"),
        el("h3", "", label),
        el("span", "sr-only", ` · ${state}`),
      ),
      el("div", "step-facts", facts[index]!),
    );
    if (state === "current") step.setAttribute("aria-current", "step");
    return step;
  }));
}

function render() {
  if (!snapshot) return;
  const data = snapshot;
  const job = data.jobs.find(({ id }) => id === selectedId) ?? data.jobs[0];
  selectedId = job?.id;
  const focusedKey = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.focus : undefined;
  renderJobs(data);
  // Keep artifact controls and keyboard focus in place when a poll only changes another job.
  if (JSON.stringify([job, data.names, data.token, currentSource]) !==
      JSON.stringify([renderedJob, renderedNames, renderedToken, renderedSource])) {
    renderedJob = job;
    renderedNames = data.names;
    renderedToken = data.token;
    renderedSource = currentSource;
    if (!job) {
      main.replaceChildren(el("p", "empty-state", "No jobs have been posted."));
    } else {
      main.replaceChildren(
        el("header", "job-heading",
          el("div", "", el("p", "eyebrow", `Job ${keyNumber(job.id)}`), el("h1", "", job.title)),
          el("div", "budget", el("span", "eyebrow", "Max budget"), job.budget === "0" ? el("span", "", "Not set yet") : amount(data, job.budget)),
        ),
        renderTimeline(data, job),
        renderVerdict(data, job),
      );
    }
  }
  if (focusedKey && document.activeElement === document.body) {
    [...document.querySelectorAll<HTMLElement>("[data-focus]")].find(
      (element) => element.dataset.focus === focusedKey,
    )?.focus({ preventScroll: true });
  }
}

function display(data: Snapshot, source: string) {
  if (source !== currentSource) {
    selectedId = undefined;
    currentSource = source;
  }
  if (sourceLabel.textContent !== source) sourceLabel.textContent = source;
  sourceLabel.classList.toggle("source-live", source === "Live");
  const next = JSON.stringify([source, data]);
  if (next === currentView) return;
  currentView = next;
  snapshot = data;
  render();
}

async function fetchJson(url: URL): Promise<unknown> {
  const response = await fetch(url, { cache: "no-cache", signal: AbortSignal.timeout(8_000) });
  if (!response.ok) throw new Error(`Could not load ${url.pathname} (HTTP ${response.status})`);
  return response.json();
}

async function start() {
  const configUrl = new URL("./config.json", window.location.href);
  const config = parseConfig(await fetchJson(configUrl));
  let replay: Snapshot | undefined;
  const readReplay = async () => replay ??= parseSnapshot(await fetchJson(new URL(config.snapshot, configUrl)));
  if (config.mode === "replay") {
    display(await readReplay(), "Replay");
    return;
  }
  const { createLiveSource } = await import("./live.ts");
  const live = createLiveSource(config);
  let reading = false;
  async function poll() {
    if (reading) return;
    reading = true;
    try {
      display(await live.read(), "Live");
    } catch (error) {
      console.warn("Live market read failed", error);
      try {
        display(await readReplay(), "Replay · RPC unavailable");
      } catch (replayError) {
        console.warn("Replay could not be loaded", replayError);
        sourceLabel.textContent = snapshot ? "Live · updates paused" : "Market unavailable";
        if (!snapshot) main.replaceChildren(el("p", "empty-state", "Could not load the market. Retrying…"));
      }
    } finally {
      reading = false;
    }
  }
  window.setInterval(() => void poll(), 5_000);
  await poll();
}

const snippet = __MCP_README_SNIPPET__ ?? MCP_PLACEHOLDER;
const snippetCode = document.querySelector<HTMLElement>("#mcp-snippet")!;
snippetCode.textContent = snippet;
document.querySelector<HTMLElement>("#snippet-note")!.hidden = __MCP_README_SNIPPET__ !== null;
const copyStatus = document.querySelector<HTMLElement>("#copy-status")!;
let copyTimer: number;
for (const button of document.querySelectorAll<HTMLButtonElement>("#copy-top, #copy-connect")) {
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(snippet);
      copyStatus.textContent = "MCP snippet copied.";
    } catch {
      window.location.hash = "connect";
      const selection = window.getSelection();
      selection?.selectAllChildren(snippetCode);
      snippetCode.parentElement?.focus({ preventScroll: true });
      copyStatus.textContent = "Snippet selected. Use your device’s copy command.";
    }
    copyStatus.hidden = false;
    window.clearTimeout(copyTimer);
    copyTimer = window.setTimeout(() => { copyStatus.hidden = true; }, 3_000);
  });
}

start().catch((error: unknown) => {
  console.warn("Market board initialization failed", error);
  sourceLabel.textContent = "Market unavailable";
  main.replaceChildren(el("p", "empty-state", "Could not load market data."));
});
