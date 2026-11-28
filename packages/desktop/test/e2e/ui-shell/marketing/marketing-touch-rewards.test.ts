import { TID_LOGIN_TRIGGER } from "@zcode/shared/test-ids";

/**
 * 私有化部署分享入口。
 *
 * 头像菜单不再打开官方奖励网页，改为应用内分享面板；
 * 官方营销触达仍可通过 RewardsProvider 打开奖励网页，不在本用例覆盖。
 */
describe("Local account share entry", () => {
  it("SHARE-01: 头像菜单打开应用内分享面板，不加载奖励网页", async () => {
    await $(`[data-testid="${TID_LOGIN_TRIGGER}"]`).click();
    const entry = $('[data-testid="share-menu-item"]');
    await entry.waitForDisplayed();
    expect(await entry.getText()).toMatch(/^(分享|Share)$/);
    await entry.click();

    const dialog = $('[data-testid="local-account-share-dialog"]');
    await dialog.waitForDisplayed();
    expect(await dialog.isDisplayed()).toBe(true);
    expect(await $('[data-testid="rewards-webview"]').isExisting()).toBe(false);
  });
});
