import type { Page } from "@playwright/test";

export type SidebarSection = "Bots" | "Projects" | "Automations";

/** Show one section in the sidebar footer. */
export async function openSidebarSection(
  page: Page,
  section: SidebarSection
): Promise<void> {
  await page
    .locator('[data-slot="sidebar-sections"]')
    .getByRole("button", { name: section, exact: true })
    .click();
}
