import { readFileSync } from "node:fs";
import { JobStatus } from "@aem/core";
import { describe, expect, it } from "vitest";
import { agentName, parseSnapshot, testCounts, timeline, verdict } from "../src/data.ts";
import type { Job } from "../src/data.ts";

const sample = JSON.parse(readFileSync(new URL("./fixtures/sample-snapshot.json", import.meta.url), "utf8"));
const snapshot = parseSnapshot(sample);
const [dates, durations] = snapshot.jobs as [Job, Job];

describe("snapshot parsing", () => {
  it("sorts newest first and preserves full-size integer fields", () => {
    const input = structuredClone(sample);
    const latest = input.jobs[0];
    latest.id = "90071992547409931234";
    latest.artifacts = { task: null, delivery: null, hidden: null, report: null };
    latest.budget = "123456789012345678901234567890";
    input.jobs.reverse();
    const parsed = parseSnapshot(input);
    expect(parsed.jobs.map(({ id }) => id)).toEqual(["90071992547409931234", "1"]);
    expect(parsed.jobs[0]?.budget).toBe("123456789012345678901234567890");
  });

  it("rejects malformed amounts, duplicate jobs and reports for a different job", () => {
    for (const modify of [
      (input: typeof sample) => { input.jobs[0].settlement.amount = 35; },
      (input: typeof sample) => { input.jobs.push(input.jobs[0]); },
      (input: typeof sample) => { input.jobs[0].artifacts.report.task_id = 500; },
      (input: typeof sample) => { input.jobs[0].artifacts.report.hidden.passed = 7; },
    ]) {
      const input = structuredClone(sample);
      modify(input);
      expect(() => parseSnapshot(input)).toThrow();
    }
  });

  it("uses the snapshot's reverse names and shortens unknown addresses", () => {
    expect(agentName(snapshot, dates.evaluator)).toBe("evaluator.eth");
    expect(agentName(snapshot, "0x1234567890123456789012345678901234567890")).toBe("0x1234…7890");
  });
});

describe("timeline", () => {
  const active = (overrides: Partial<Job>): Job => ({
    ...dates,
    status: JobStatus.Open,
    bidding: "open",
    funded: false,
    delivered: false,
    hiddenRevealed: false,
    testing: false,
    settlement: null,
    ...overrides,
  });

  it.each([
    [active({}), "Bidding"],
    [active({ status: JobStatus.Funded, funded: true }), "Building"],
    [active({ status: JobStatus.Submitted, funded: true, delivered: true }), "Delivered"],
    [active({ status: JobStatus.Submitted, funded: true, delivered: true, testing: true }), "Testing"],
  ])("maps active chain states", (job, label) => {
    expect(timeline(job).filter(({ state }) => state === "current").map((step) => step.label)).toEqual([label]);
  });

  it("records the completed stages and the correct terminal event", () => {
    expect(timeline(dates).map(({ label, state }) => [label, state])).toEqual([
      ["Bidding", "done"], ["Building", "done"], ["Delivered", "done"], ["Testing", "done"], ["Refunded", "done"],
    ]);
    expect(timeline(durations).at(-1)).toEqual({ label: "Paid", state: "done" });
    const expired = { ...dates, status: JobStatus.Expired, delivered: false, testing: false };
    expect(timeline(expired).map(({ state }) => state)).toEqual(["done", "done", "skipped", "skipped", "done"]);
    const cancelled = active({ status: JobStatus.Rejected, bidding: "closed" });
    expect(timeline(cancelled).at(-1)).toEqual({ label: "Cancelled", state: "done" });
  });
});

describe("verdict", () => {
  it("shows the refund, paid amount, counts, recipient and signer", () => {
    expect(verdict(snapshot, dates)).toMatchObject({
      label: "Rejected", amount: "35 tUSD refunded", recipient: "requester.eth", signer: "evaluator.eth",
    });
    expect(testCounts(dates)).toEqual({ visible: "8/8", hidden: "1/6" });
    expect(verdict(snapshot, durations)).toMatchObject({
      label: "Passed", amount: "28 tUSD paid", recipient: "worker-a.eth", signer: "evaluator.eth",
    });
    expect(testCounts(durations)).toEqual({ visible: "8/8", hidden: "6/6" });
  });

  it("does not count unrevealed tests as zero tests passed", () => {
    const report = durations.artifacts.report!;
    const visibleOnly = {
      ...durations, hiddenRevealed: false, artifacts: { ...durations.artifacts, hidden: null, report: {
        ...report, hidden: { revealed: false, passed: 0, total: 0 },
      } },
    };
    expect(testCounts(visibleOnly)).toEqual({ visible: "8/8", hidden: "Not revealed" });
  });

  it("shows cancellation and expiry without attributing an evaluator verdict", () => {
    expect(verdict(snapshot, { ...dates, funded: false, settlement: null })).toMatchObject({
      label: "Cancelled", amount: "No funds escrowed", signer: null,
    });
    expect(verdict(snapshot, { ...dates, status: JobStatus.Expired })).toMatchObject({
      label: "Expired", amount: "35 tUSD refunded", signer: null,
    });
  });
});
