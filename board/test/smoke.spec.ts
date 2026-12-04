import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

const sample = fileURLToPath(new URL("./fixtures/sample-snapshot.json", import.meta.url));

test.beforeEach(async ({ page }) => {
  await page.route("**/snapshot.json", (route) => route.fulfill({ path: sample }));
});

test("replay shows the two settlements and opens the delivery by keyboard", async ({ page }) => {
  await page.goto("/");
  const jobList = page.getByRole("complementary", { name: "Jobs" });
  const rejectedJob = jobList.getByRole("button", { name: /Normalize dates/ });
  const paidJob = jobList.getByRole("button", { name: /Parse durations/ });
  await expect(jobList.getByRole("button")).toHaveCount(2);
  await expect(rejectedJob).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("status").filter({ hasText: /^Replay$/ })).toBeVisible();

  const verdict = page.getByRole("region", { name: "Verdict" });
  await expect(verdict.getByRole("heading", { name: "Rejected" })).toBeVisible();
  await expect(verdict).toContainText("35 tUSD refunded");
  await expect(verdict).toContainText("1/6");
  await expect(verdict).toContainText("Signed by evaluator.eth");

  await paidJob.focus();
  await page.keyboard.press("Tab");
  const delivery = page.getByRole("button", { name: "Delivery" });
  await expect(delivery).toBeFocused();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("dialog", { name: "Delivery" });
  await expect(panel.getByRole("region", { name: "solution.py", exact: true })).toContainText("def normalize_date");
  await expect(panel.getByRole("region", { name: "Submitted delivery JSON" })).toContainText("aem.delivery/0");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(delivery).toBeFocused();

  await paidJob.click();
  await expect(verdict.getByRole("heading", { name: "Passed" })).toBeVisible();
  await expect(verdict).toContainText("28 tUSD paid");
  await expect(verdict).toContainText("worker-a.eth");
  await expect(verdict).toContainText("6/6");
});

test("an unreachable live RPC falls back to the configured replay", async ({ page }) => {
  await page.route("**/config.json", (route) => route.fulfill({ json: {
    mode: "live",
    rpcUrl: "http://127.0.0.1:18545",
    chainId: 31337,
    coreAddress: "0x1111111111111111111111111111111111111111",
    hookAddress: "0x2222222222222222222222222222222222222222",
  } }));
  await page.route("http://127.0.0.1:18545/", (route) => route.abort());
  await page.goto("/");
  await expect(page.getByRole("status").filter({ hasText: "Replay · RPC unavailable" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Verdict" })).toContainText("35 tUSD refunded");
});
