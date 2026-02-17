import { expect, test } from "@playwright/test";

test.describe("frontend smoke", () => {
  test("renders console and supports role-driven view switch", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Role-Oriented R&D Copilot Console" })).toBeVisible();

    await expect(page.getByRole("button", { name: "运维观测" })).toHaveCount(0);
    await page.locator("select").first().selectOption("product_owner");
    await expect(page.getByRole("button", { name: "运维观测" })).toBeVisible();

    await page.getByRole("button", { name: "运维观测" }).click();
    await expect(page.getByRole("heading", { name: "Ops Telemetry" })).toBeVisible();
  });
});
