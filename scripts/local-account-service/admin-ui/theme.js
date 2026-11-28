/* 管理端主题初始化：在首屏绘制前应用已保存的偏好，避免深色模式闪白。 */
(function () {
  try {
    var preference = localStorage.getItem("zcode-admin-theme") || "light";
    var theme =
      preference === "system"
        ? window.matchMedia("(prefers-color-scheme: dark)").matches
          ? "dark"
          : "light"
        : preference === "dark"
          ? "dark"
          : "light";
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.themeMode = preference;
  } catch {
    document.documentElement.dataset.theme = "light";
  }
})();
