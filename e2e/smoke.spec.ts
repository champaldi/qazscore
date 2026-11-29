import { test, expect } from "@playwright/test";

// The mock starts signed in; its first test is the Level 2 YNNG fixture.
const L2 = "/app/reading/00000000-0000-4000-8000-000000000001";

test("start a Reading test, survive a reload, submit, see the review", async ({ page }) => {
  await page.goto("/app/reading");
  await page.locator(`a[href="${L2}"]`).click();

  const answer = page.getByRole("radiogroup", { name: "Ответ на вопрос 1" }).getByRole("radio").first();
  await answer.check();
  await expect(page.getByText("Сохранено")).toBeVisible();

  await page.reload();
  await expect(page.getByRole("radiogroup", { name: "Ответ на вопрос 1" }).getByRole("radio").first()).toBeChecked();

  await page.getByRole("button", { name: "Завершить и проверить" }).click();
  await expect(page).toHaveURL(/\/app\/reading\/review\//);
  await expect(page.getByText(/Правильно: \d+ из \d+/)).toBeVisible();

  await page.goto("/app/progress");
  await expect(page.getByText("Всего правильно")).toBeVisible();
  await expect(page.getByRole("region", { name: "Последние задания" }).getByRole("link")).toHaveCount(1);
});
