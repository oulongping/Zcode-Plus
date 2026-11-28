/** 管理端渐进增强：主题、导航、标签、确认弹窗、toast、复制、模型配置编辑器。 */
/* eslint-disable max-lines -- 管理端交互分散在独立页面，集中在一个无构建脚本里便于排查。 */
(function () {
  "use strict";

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const csrfToken = () => $('meta[name="zcode-admin-csrf"]')?.content ?? "";

  document.addEventListener("DOMContentLoaded", () => {
    applyStoredTheme();
    bindThemeToggle();
    bindSidebar();
    bindTabs();
    bindConfirmForms();
    bindFlash();
    bindCopyButtons();
    bindCommandPalette();
    bindDrawerShell();
    bindAuditDrawer();
    bindUserDrawer();
    bindConfigDrawer();
    bindSecretButtons();
    bindCheckAll();
    bindDialogOpeners();
    bindPasswordToggles();
    bindQuickFilters();
    initModelConfigEditor();
  });

  function bindDialogOpeners() {
    $$("[data-open-dialog]").forEach((button) => {
      button.addEventListener("click", () => {
        const dialog = document.getElementById(button.dataset.openDialog);
        if (!dialog) return;
        dialog.showModal();
        const parentSelect = dialog.querySelector('[name="parent_id"]');
        if (parentSelect && button.dataset.dialogParent) {
          parentSelect.value = button.dataset.dialogParent;
        }
        setTimeout(() => dialog.querySelector("input, select, textarea")?.focus(), 30);
      });
    });
    $$("dialog.admin-dialog [data-dialog-close]").forEach((button) =>
      button.addEventListener("click", () => button.closest("dialog")?.close()),
    );
    $$("dialog.admin-dialog").forEach((dialog) => {
      if (dialog.id === "admin-confirm") return;
      dialog.addEventListener("click", (event) => {
        if (event.target === dialog) dialog.close();
      });
    });
    if (new URLSearchParams(location.search).get("new") === "1") {
      const dialog = $("dialog.admin-dialog[data-auto-open]");
      dialog?.showModal();
    }
  }

  function bindPasswordToggles() {
    $$("[data-password-toggle]").forEach((button) => {
      button.addEventListener("click", () => {
        const input = document.getElementById(button.dataset.passwordToggle);
        if (!input) return;
        const show = input.type === "password";
        input.type = show ? "text" : "password";
        button.textContent = show ? "隐藏" : "显示";
      });
    });
  }

  function bindQuickFilters() {
    const permissions = $("[data-permission-search]");
    if (permissions) {
      permissions.addEventListener("input", () => {
        const query = permissions.value.trim().toLowerCase();
        $$(".permission-row").forEach((row) => {
          row.hidden = Boolean(query) && !row.textContent.toLowerCase().includes(query);
        });
        $$("[data-check-scope]").forEach((group) => {
          const rows = $$(".permission-row", group);
          group.hidden = rows.length > 0 && rows.every((row) => row.hidden);
        });
      });
    }
    const configSearch = $("[data-config-search]");
    if (configSearch) {
      configSearch.addEventListener("input", () => {
        const query = configSearch.value.trim().toLowerCase();
        $$("[data-config-item]").forEach((item) => {
          item.hidden = Boolean(query) && !item.dataset.configName.toLowerCase().includes(query);
        });
      });
    }
  }

  /* ------------------------------------------------------------------ theme */
  function applyStoredTheme() {
    const preference = readThemePreference();
    document.documentElement.dataset.theme = resolveTheme(preference);
    document.documentElement.dataset.themeMode = preference;
    updateThemeIcon();
    $$("[data-theme-choice]").forEach((button) =>
      button.classList.toggle("active", button.dataset.themeChoice === preference),
    );
  }
  function readThemePreference() {
    try {
      return localStorage.getItem("zcode-admin-theme") || "light";
    } catch {
      return "light";
    }
  }
  function resolveTheme(preference) {
    if (preference === "system") {
      return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
    return preference === "dark" ? "dark" : "light";
  }
  function bindThemeToggle() {
    $$("[data-theme-toggle]").forEach((button) => {
      button.addEventListener("click", () => {
        const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
        try {
          localStorage.setItem("zcode-admin-theme", next);
        } catch {
          /* localStorage 不可用时仅当前页面生效 */
        }
        document.documentElement.dataset.theme = next;
        document.documentElement.dataset.themeMode = next;
        updateThemeIcon();
        showToast(next === "dark" ? "已切换为深色主题" : "已切换为浅色主题");
      });
    });
    $$("[data-theme-choice]").forEach((button) => {
      button.addEventListener("click", () => {
        const preference = button.dataset.themeChoice;
        try {
          localStorage.setItem("zcode-admin-theme", preference);
        } catch {
          /* ignore */
        }
        document.documentElement.dataset.theme = resolveTheme(preference);
        document.documentElement.dataset.themeMode = preference;
        $$("[data-theme-choice]").forEach((item) =>
          item.classList.toggle("active", item === button),
        );
        updateThemeIcon();
        showToast(preference === "system" ? "主题已切换为跟随系统" : "主题已保存");
      });
    });
  }
  function updateThemeIcon() {
    $$("[data-theme-toggle]").forEach((button) => {
      const dark = document.documentElement.dataset.theme === "dark";
      button.innerHTML = iconMarkup(dark ? "sun" : "moon", 15);
      button.setAttribute("aria-label", dark ? "切换为浅色主题" : "切换为深色主题");
    });
  }
  function iconMarkup(name, size) {
    const template = document.createElement("template");
    template.innerHTML = getIcon(name, size);
    return template.innerHTML;
  }

  /* ------------------------------------------------------------------ sidebar */
  function bindSidebar() {
    $$("[data-sidebar-toggle]").forEach((button) => {
      button.addEventListener("click", () => toggleSidebar());
    });
  }
  function toggleSidebar() {
    const sidebar = $("#admin-sidebar");
    const backdrop = $(".sidebar-backdrop");
    if (!sidebar) return;
    const open = !sidebar.classList.contains("open");
    sidebar.classList.toggle("open", open);
    if (backdrop) backdrop.hidden = !open;
  }

  /* ------------------------------------------------------------------ tabs */
  // scope 允许对抽屉等动态注入的内容重新绑定；默认扫描整个文档。
  function bindTabs(scope = document) {
    $$("[data-tabs]", scope).forEach((container) => {
      const buttons = $$("[data-tab]", container);
      const panels = $$("[data-tab-panel]", container);
      if (!buttons.length) return;
      const requested = new URLSearchParams(location.search).get("tab");
      const initial = buttons.find((button) => button.dataset.tab === requested) ?? buttons[0];
      activateTab(container, initial.dataset.tab, false);
      buttons.forEach((button) => {
        button.addEventListener("click", () => {
          activateTab(container, button.dataset.tab, true);
          const url = new URL(location.href);
          url.searchParams.set("tab", button.dataset.tab);
          history.replaceState(null, "", url);
        });
      });
      function activateTab(scope, key, notify) {
        buttons.forEach((button) => button.classList.toggle("active", button.dataset.tab === key));
        panels.forEach((panel) => {
          panel.hidden = panel.dataset.tabPanel !== key;
        });
        if (notify) {
          scope.dispatchEvent(new CustomEvent("admin-tab-change", { detail: { key } }));
        }
      }
    });
  }

  /* ------------------------------------------------------------------ confirm */
  let pendingConfirm = null;
  function bindConfirmForms() {
    document.addEventListener("submit", (event) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement)) return;
      if (form.dataset.confirmBypass === "1") {
        delete form.dataset.confirmBypass;
        return;
      }
      if (!form.dataset.confirmTitle) return;
      event.preventDefault();
      openConfirm({
        title: form.dataset.confirmTitle,
        description: form.dataset.confirmDescription ?? "",
        confirmLabel: form.dataset.confirmLabel ?? "确认",
        tone: form.dataset.confirmTone ?? "",
        requireText: form.dataset.confirmText ?? "",
        onConfirm: () => {
          form.dataset.confirmBypass = "1";
          form.submit();
        },
      });
    });
    const dialog = $("#admin-confirm");
    if (!dialog) return;
    $("[data-confirm-cancel]", dialog)?.addEventListener("click", () => closeConfirm());
    $$("[data-confirm-cancel]", dialog).forEach((button) =>
      button.addEventListener("click", () => closeConfirm()),
    );
    $("[data-confirm-submit]", dialog)?.addEventListener("click", () => {
      const requireText = dialog.dataset.requireText ?? "";
      const input = $("[data-confirm-input]", dialog);
      if (requireText && input && input.value.trim() !== requireText) {
        const error = $("[data-confirm-error]", dialog);
        error.textContent = `请输入「${requireText}」以确认`;
        error.hidden = false;
        input.focus();
        return;
      }
      const action = pendingConfirm;
      pendingConfirm = null;
      dialog.close();
      if (action) action();
    });
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
  }
  function openConfirm({
    title,
    description = "",
    confirmLabel = "确认",
    tone = "",
    requireText = "",
    onConfirm,
  }) {
    const dialog = $("#admin-confirm");
    if (!dialog) {
      if (onConfirm) onConfirm();
      return;
    }
    dialog.querySelector("#admin-confirm-title").textContent = title;
    dialog.querySelector("[data-confirm-description]").textContent = description;
    const body = dialog.querySelector("[data-confirm-body]");
    body.innerHTML = requireText
      ? `<div class="field"><label>输入「${escapeMarkup(requireText)}」确认</label><input class="input" data-confirm-input autocomplete="off" placeholder="${escapeMarkup(requireText)}"></div>`
      : "";
    const error = dialog.querySelector("[data-confirm-error]");
    error.hidden = true;
    error.textContent = "";
    const submit = dialog.querySelector("[data-confirm-submit]");
    submit.textContent = confirmLabel;
    submit.className = `btn ${tone === "danger" ? "danger-solid" : "primary"}`;
    dialog.dataset.requireText = requireText;
    pendingConfirm = onConfirm;
    dialog.showModal();
    setTimeout(() => body.querySelector("input")?.focus(), 30);
  }
  function closeConfirm() {
    pendingConfirm = null;
    $("#admin-confirm")?.close();
  }

  /* ------------------------------------------------------------------ flash */
  function bindFlash() {
    $$("[data-flash]").forEach((flash) => {
      const tone = flash.dataset.flash === "error" ? "error" : "success";
      const text = flash.textContent?.trim() ?? "";
      if (text) showToast(text, tone);
      flash.hidden = true;
    });
  }
  function showToast(message, tone = "success") {
    const root = $("#admin-toast-root");
    if (!root) return;
    const toast = document.createElement("div");
    toast.className = `toast ${tone}`;
    toast.innerHTML = `${getIcon(tone === "error" ? "alert" : "check", 14)}<span>${escapeMarkup(message)}</span>`;
    root.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add("in"));
    setTimeout(() => {
      toast.classList.remove("in");
      setTimeout(() => toast.remove(), 220);
    }, 3200);
  }

  /* ------------------------------------------------------------------ copy */
  function bindCopyButtons() {
    $$("[data-copy]").forEach((button) => {
      button.addEventListener("click", async () => {
        const value = button.dataset.copy ?? "";
        if (!value) return;
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(value);
          } else {
            const area = document.createElement("textarea");
            area.value = value;
            document.body.appendChild(area);
            area.select();
            document.execCommand("copy");
            area.remove();
          }
          showToast("已复制");
        } catch {
          showToast("复制失败", "error");
        }
      });
    });
  }

  /* ------------------------------------------------------------------ command palette */
  function bindCommandPalette() {
    const dialog = $("#admin-command");
    if (!dialog) return;
    const input = $("[data-command-input]", dialog);
    const items = $$("[data-command-label]", dialog);
    const empty = $("[data-command-empty]", dialog);
    const open = () => {
      dialog.showModal();
      input.value = "";
      filter("");
      setTimeout(() => input.focus(), 20);
    };
    $$("[data-command-open]").forEach((button) => button.addEventListener("click", open));
    document.addEventListener("keydown", (event) => {
      const isMac = navigator.platform.toLowerCase().includes("mac");
      if ((isMac ? event.metaKey : event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        open();
        return;
      }
      if (
        event.key === "/" &&
        !(event.target instanceof HTMLInputElement) &&
        !(event.target instanceof HTMLTextAreaElement) &&
        !(event.target instanceof HTMLSelectElement)
      ) {
        event.preventDefault();
        open();
      }
    });
    input.addEventListener("input", () => filter(input.value));
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        const first = items.find((item) => !item.hidden);
        if (first) {
          event.preventDefault();
          first.click();
        }
      }
    });
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
    items.forEach((item) => {
      item.addEventListener("click", () => {
        dialog.close();
        if (item.dataset.commandAction === "new-user") {
          navigateTo("/admin/users?new=1");
        } else if (item.dataset.commandAction === "new-config") {
          navigateTo("/admin/model-configs?new=1");
        } else if (item.dataset.commandHref) {
          navigateTo(item.dataset.commandHref);
        }
      });
    });
    function filter(query) {
      const normalized = String(query ?? "")
        .trim()
        .toLowerCase();
      let visible = 0;
      items.forEach((item) => {
        const matches = !normalized || item.dataset.commandLabel.toLowerCase().includes(normalized);
        item.hidden = !matches;
        if (matches) visible += 1;
      });
      if (empty) empty.hidden = visible > 0;
    }
  }
  function navigateTo(href) {
    location.href = href;
  }

  /* ------------------------------------------------------------------ drawer */
  function bindDrawerShell() {
    const drawer = $("#admin-drawer");
    const backdrop = $("#admin-drawer-backdrop");
    if (!drawer) return;
    $$("[data-drawer-close]").forEach((button) =>
      button.addEventListener("click", () => closeAdminDrawer()),
    );
    backdrop?.addEventListener("click", () => closeAdminDrawer());
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && drawer.classList.contains("open")) closeAdminDrawer();
    });
  }
  function openAdminDrawer({ title, subtitle = "", body }) {
    const drawer = $("#admin-drawer");
    const backdrop = $("#admin-drawer-backdrop");
    if (!drawer) return;
    $("[data-drawer-title]", drawer).textContent = title;
    $("[data-drawer-subtitle]", drawer).textContent = subtitle;
    $("[data-drawer-body]", drawer).innerHTML = body;
    drawer.classList.add("open");
    drawer.setAttribute("aria-hidden", "false");
    if (backdrop) backdrop.hidden = false;
  }
  function closeAdminDrawer() {
    const drawer = $("#admin-drawer");
    const backdrop = $("#admin-drawer-backdrop");
    if (!drawer) return;
    drawer.classList.remove("open");
    drawer.setAttribute("aria-hidden", "true");
    if (backdrop) backdrop.hidden = true;
  }

  function bindAuditDrawer() {
    $$("[data-audit-detail]").forEach((row) => {
      row.addEventListener("click", (event) => {
        if (event.target.closest("a, button, input")) return;
        let detail;
        try {
          detail = JSON.parse(row.dataset.auditDetail);
        } catch {
          detail = { raw: row.dataset.auditDetail };
        }
        openAdminDrawer({
          title: row.dataset.auditTitle ?? "审计详情",
          subtitle: row.dataset.auditSubtitle ?? "",
          body: `<div class="detail-section"><div class="kv-grid"><div class="kv"><div class="k">操作者</div><div class="v">${escapeMarkup(row.dataset.auditActor ?? "-")}</div></div><div class="kv"><div class="k">操作</div><div class="v mono">${escapeMarkup(row.dataset.auditAction ?? "-")}</div></div><div class="kv"><div class="k">目标</div><div class="v">${escapeMarkup(row.dataset.auditTarget ?? "-")}</div></div><div class="kv"><div class="k">IP</div><div class="v mono">${escapeMarkup(row.dataset.auditIp ?? "-")}</div></div></div></div><div class="detail-section"><div class="section-head"><div><h3>详情</h3><p>原始审计 payload</p></div></div><pre>${escapeMarkup(JSON.stringify(detail, null, 2))}</pre></div>`,
        });
      });
    });
  }

  function bindUserDrawer() {
    $$("[data-user-drawer]").forEach((row) => {
      row.addEventListener("click", (event) => {
        if (event.target.closest("a, button, input, label, select, textarea")) return;
        loadUserDrawer(row.dataset.userDrawer);
      });
    });
    const userId = new URLSearchParams(location.search).get("user");
    if (userId) loadUserDrawer(userId);
  }
  async function loadUserDrawer(id) {
    if (!id) return;
    try {
      const response = await fetch(`/admin/users/${encodeURIComponent(id)}/drawer`, {
        headers: { accept: "text/html" },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const template = document.createElement("template");
      template.innerHTML = (await response.text()).trim();
      const root = template.content.firstElementChild;
      if (!root) throw new Error("empty");
      openAdminDrawer({
        title: root.dataset.title ?? "用户详情",
        subtitle: root.dataset.subtitle ?? "",
        body: root.innerHTML,
      });
      // 与 v3 密表一致：抽屉打开时给对应行加选中态（accent 左侧竖条）。
      $$("[data-user-drawer]").forEach((row) =>
        row.classList.toggle("selected", row.dataset.userDrawer === id),
      );
    } catch {
      showToast("无法加载用户详情，请重试", "error");
    }
  }

  /* ------------------------------------------------------------------ config drawer */
  function bindConfigDrawer() {
    $$("[data-config-drawer]").forEach((row) => {
      row.addEventListener("click", (event) => {
        if (event.target.closest("a, button, input, label, select, textarea")) return;
        loadConfigDrawer(row.dataset.configDrawer);
      });
    });
    const configId = new URLSearchParams(location.search).get("config");
    if (configId) loadConfigDrawer(configId);
  }
  function markConfigRowSelected(id) {
    if (!id) return;
    $$("[data-config-drawer]").forEach((row) =>
      row.classList.toggle("selected", row.dataset.configDrawer === id),
    );
  }
  async function loadConfigDrawer(id) {
    if (!id) return;
    try {
      const response = await fetch(`/admin/model-configs/${encodeURIComponent(id)}/drawer`, {
        headers: { accept: "text/html" },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const template = document.createElement("template");
      template.innerHTML = (await response.text()).trim();
      const root = template.content.firstElementChild;
      if (!root) throw new Error("empty");
      const drawer = $("#admin-drawer");
      openAdminDrawer({
        title: root.dataset.title ?? "模型配置详情",
        subtitle: root.dataset.subtitle ?? "",
        body: root.innerHTML,
      });
      // 抽屉内容是异步注入的：tabs、上游 Key 按钮与结构化编辑器都依赖元素级绑定，
      // 必须在注入后按作用域重绑，否则详情内的操作都不可达。
      if (drawer) {
        const body = $("[data-drawer-body]", drawer);
        bindTabs(body);
        bindSecretButtons(body);
        initModelConfigEditor(body);
      }
      markConfigRowSelected(id);
    } catch {
      showToast("无法加载配置详情，请重试", "error");
    }
  }

  /* ------------------------------------------------------------------ provider secrets */
  function bindSecretButtons(scope = document) {
    $$("[data-secret-provider]", scope).forEach((button) => {
      button.addEventListener("click", () => openSecretDialog(button.dataset.secretProvider));
    });
    document.addEventListener("admin-secret-saved", (event) => {
      const { providerId, hint } = event.detail ?? {};
      if (!providerId) return;
      const selector = cssEscape(providerId);
      $$(`[data-secret-hint="${selector}"]`).forEach((node) => {
        node.textContent = hint || "—";
      });
      $$(`[data-secret-status="${selector}"]`).forEach((node) => {
        node.innerHTML = hint
          ? badgeMarkup("已配置", "success", true)
          : badgeMarkup("未配置", "warning", true);
      });
    });
  }
  function cssEscape(value) {
    return window.CSS?.escape ? CSS.escape(value) : String(value).replaceAll('"', '\\"');
  }
  function openSecretDialog(providerId, providerLabel = "") {
    if (!providerId) return;
    const configId =
      $("#model-config-editor")?.dataset.configId ??
      $(".detail-card[data-config-id]")?.dataset.configId;
    if (!configId) return;
    openEditorDialog({
      title: "更新上游 Key",
      description: `${providerLabel || providerId} · 使用 AES-256-GCM 加密保存，客户端不可见。`,
      fields: [
        {
          name: "secret",
          label: "上游 API Key",
          type: "password",
          required: true,
          placeholder: "输入新的 Key",
        },
      ],
      onSubmit: async (values) => {
        const response = await fetch(
          `/admin/api/model-configs/${encodeURIComponent(configId)}/secrets/${encodeURIComponent(providerId)}`,
          {
            method: "PUT",
            headers: { "content-type": "application/json", "x-csrf-token": csrfToken() },
            body: JSON.stringify({ secret: values.secret }),
          },
        );
        const body = await response.json().catch(() => ({}));
        if (!response.ok || !body.ok) {
          throw new Error(body?.error?.message ?? `保存失败（HTTP ${response.status}）`);
        }
        const hint = body.data?.secret?.hint ?? "已配置";
        document.dispatchEvent(
          new CustomEvent("admin-secret-saved", { detail: { providerId, hint } }),
        );
        showToast("上游 Key 已保存");
      },
    });
  }

  /* ------------------------------------------------------------------ check all */
  function bindCheckAll() {
    $$("[data-check-all]").forEach((master) => {
      const scope = master.closest("[data-check-scope]") ?? master.closest("table");
      if (!scope) return;
      master.addEventListener("change", () => {
        $$('input[type="checkbox"][name]', scope).forEach((item) => {
          if (item.disabled) return;
          item.checked = master.checked;
        });
      });
    });
  }

  /* ------------------------------------------------------------------ model config editor */
  // 编辑器全局只存在一个实例（列表页的实例在抽屉内、独立详情页的实例在卡片内），
  // scope 让抽屉注入后能重新初始化；重复打开抽屉时先移除上一次的 document 级监听。
  let editorSecretListener = null;
  function initModelConfigEditor(scope = document) {
    const root = $("#model-config-editor", scope);
    if (!root) return;
    const dataSource = $("#model-config-data", scope);
    if (!dataSource) return;
    const configId = root.dataset.configId;
    const canWrite = root.dataset.canWrite === "true";
    const canManageSecret = root.dataset.canManageSecret === "true";
    const secretsSource = $("#model-config-secret-hints", scope);
    let secretHints = {};
    try {
      secretHints = JSON.parse(secretsSource?.value ?? "{}");
    } catch {
      secretHints = {};
    }
    let draft;
    try {
      draft = JSON.parse(dataSource.value);
    } catch {
      root.innerHTML =
        '<div class="form-error">模型配置 JSON 无法解析，请使用下方 JSON 表单修复。</div>';
      return;
    }
    let dirty = false;
    let mode = "structured";
    let jsonDraft = "";
    const nameInput = $("#config-name", scope);
    const statusNode = $("[data-config-status]", scope);
    const revisionNode = $("[data-config-revision]", scope);
    const dirtyBar = $("[data-config-dirty-bar]", scope);
    const saveButton = $("[data-config-save]", scope);
    const publishButton = $("[data-config-publish]", scope);
    const viaButtons = $$("[data-config-mode]", scope);

    render();
    bindHeader();
    bindJsonActions();
    if (editorSecretListener) {
      document.removeEventListener("admin-secret-saved", editorSecretListener);
    }
    editorSecretListener = (event) => {
      const { providerId, hint } = event.detail ?? {};
      if (!providerId) return;
      secretHints[providerId] = hint;
      render();
    };
    document.addEventListener("admin-secret-saved", editorSecretListener);
    root.addEventListener("click", (event) => {
      const switchTab = event.target.closest("[data-switch-tab]");
      if (!switchTab) return;
      const tabsRoot = root.closest("[data-tabs]");
      tabsRoot?.querySelector(`[data-tab="${switchTab.dataset.switchTab}"]`)?.click();
    });
    if (saveButton) saveButton.addEventListener("click", () => save());
    viaButtons.forEach((button) =>
      button.addEventListener("click", () => switchMode(button.dataset.configMode)),
    );
    if (nameInput) nameInput.addEventListener("input", () => markDirty());
    setDirty(false);

    function setDirty(next) {
      if (!canWrite) return;
      dirty = next;
      if (dirtyBar) dirtyBar.hidden = !dirty;
      if (saveButton) {
        saveButton.disabled = !dirty;
        saveButton.classList.toggle("primary", dirty);
      }
      if (publishButton) {
        publishButton.disabled = dirty || publishButton.dataset.published === "true";
      }
    }
    function markDirty() {
      setDirty(true);
    }
    function render() {
      root.innerHTML = mode === "json" ? renderJson() : renderStructured();
      bindStructuredEvents();
    }
    function renderStructured() {
      const providers = draft.providers ?? [];
      const defaultProvider =
        providers.find((provider) => provider.providerId === draft.defaults?.providerId) ??
        providers[0];
      const providerOptions = providers
        .map(
          (provider) =>
            `<option value="${escapeAttr(provider.providerId)}"${provider.providerId === draft.defaults?.providerId ? " selected" : ""}>${escapeMarkup(provider.displayName || provider.providerId)}</option>`,
        )
        .join("");
      const modelOptions = (defaultProvider?.models ?? [])
        .map(
          (model) =>
            `<option value="${escapeAttr(model.modelId)}"${model.modelId === draft.defaults?.modelId ? " selected" : ""}>${escapeMarkup(model.displayName || model.modelId)}</option>`,
        )
        .join("");
      return `<div class="editor-shell">
        <div class="detail-section push-summary">
          <div class="section-head" style="margin-bottom:0"><div><h3>推送到客户端</h3><p>按账号、角色或组织推送整份配置；客户端下次同步后生效。</p></div><div class="toolbar"><span class="badge outline">${escapeMarkup(root.dataset.assignmentCount ?? "0")} 条生效推送</span><button type="button" class="btn sm" data-switch-tab="targets">管理推送</button></div></div>
        </div>
        <div class="detail-section"><div class="section-head"><div><h3>默认模型</h3><p>新客户端首次连接时使用；可在客户端覆盖。</p></div><span class="badge outline">schemaVersion ${escapeMarkup(draft.schemaVersion ?? 1)}</span></div>
          <div class="form-grid">
            <div class="field"><label for="default-provider">默认供应商</label><div class="select-wrap"><select class="select" id="default-provider" data-default-provider ${canWrite ? "" : "disabled"}>${providerOptions}</select>${getIcon("chevronDown", 13)}</div></div>
            <div class="field"><label for="default-model">默认模型</label><div class="select-wrap"><select class="select" id="default-model" data-default-model ${canWrite ? "" : "disabled"}>${modelOptions}</select>${getIcon("chevronDown", 13)}</div></div>
          </div>
        </div>
        ${providers.map((provider) => renderProvider(provider)).join("") || '<div class="editor-empty">还没有供应商。添加至少一个供应商和模型后才能发布。</div>'}
        ${canWrite ? `<button type="button" class="add-provider" data-add-provider>${getIcon("plus", 14)}添加供应商</button>` : ""}
        ${editorFooter()}
      </div>`;
    }
    function renderProvider(provider) {
      const secretHint = secretHints[provider.providerId] ?? "";
      const models = (provider.models ?? [])
        .map((model) => {
          const inputCaps = [
            model.inputFormat?.supportsText !== false ? "文" : "",
            model.inputFormat?.supportsImage ? "图" : "",
            model.inputFormat?.supportsVideo ? "视" : "",
            model.inputFormat?.supportsAudio ? "音" : "",
            model.inputFormat?.supportsPdf ? "PDF" : "",
          ].filter(Boolean);
          const reasoning = (model.reasoningLevels ?? []).length
            ? (model.reasoningLevels ?? []).join(" / ")
            : "不支持";
          return `<tr>
            <td><div class="model-id">${escapeMarkup(model.modelId)}</div><div class="cell-sub">${escapeMarkup(model.displayName || model.modelId)}</div></td>
            <td>${badgeMarkup(apiTypeLabel(model.apiType), "outline")}</td>
            <td class="mono muted">${formatCompact(model.contextWindow)}</td>
            <td><div class="caps">${inputCaps.map((capability) => `<span class="cap">${capability}</span>`).join("") || '<span class="subtle">-</span>'}</div></td>
            <td class="mono muted">${model.maxOutputTokens ? formatCompact(model.maxOutputTokens) : "-"}</td>
            <td class="cell-sub">${escapeMarkup(reasoning)}</td>
            <td><button type="button" class="switch${model.enabled === false ? "" : " on"}" role="switch" aria-checked="${model.enabled === false ? "false" : "true"}" data-toggle-model="${escapeAttr(provider.providerId)}|${escapeAttr(model.modelId)}" ${canWrite ? "" : "disabled"}><span></span></button></td>
            <td><div class="row-actions">${canWrite ? `<button type="button" class="icon-btn" aria-label="编辑模型" data-edit-model="${escapeAttr(provider.providerId)}|${escapeAttr(model.modelId)}">${getIcon("edit", 13)}</button><button type="button" class="icon-btn" aria-label="删除模型" data-delete-model="${escapeAttr(provider.providerId)}|${escapeAttr(model.modelId)}">${getIcon("trash", 13)}</button>` : ""}</div></td>
          </tr>`;
        })
        .join("");
      return `<div class="provider-editor">
        <div class="provider-head"><span class="provider-logo">${getIcon("server", 15)}</span><div style="min-width:0"><div class="provider-name">${escapeMarkup(provider.displayName || provider.providerId)}</div><div class="provider-sub"><span class="mono">${escapeMarkup(provider.providerId)}</span>${badgeMarkup(provider.kind ?? "openai-compatible", "outline")}${provider.locked ? badgeMarkup("锁定", "warning") : ""}</div></div><span class="spacer"></span><button type="button" class="switch${provider.enabled === false ? "" : " on"}" role="switch" aria-checked="${provider.enabled === false ? "false" : "true"}" data-toggle-provider="${escapeAttr(provider.providerId)}" ${canWrite ? "" : "disabled"}><span></span></button>${canWrite ? `<button type="button" class="icon-btn" aria-label="删除供应商" data-delete-provider="${escapeAttr(provider.providerId)}">${getIcon("trash", 14)}</button>` : ""}</div>
        <div class="provider-meta"><span class="subtle">上游 Key</span><span class="mono">${escapeMarkup(secretHint || "未配置")}</span>${canManageSecret ? `<button type="button" class="btn ghost sm" data-provider-secret="${escapeAttr(provider.providerId)}">${getIcon("key", 12)}更新 Key</button>` : ""}<span class="spacer"></span>${secretHint ? badgeMarkup("已配置", "success", true) : badgeMarkup("未配置", "warning", true)}</div>
        <div class="provider-body">
          <div class="provider-field"><span>显示名</span><input class="input" value="${escapeAttr(provider.displayName ?? "")}" data-provider-name="${escapeAttr(provider.providerId)}" ${canWrite ? "" : "disabled"}></div>
          <div class="provider-field"><span>上游地址</span><input class="input mono" value="${escapeAttr(provider.upstreamBaseUrl ?? "")}" data-provider-url="${escapeAttr(provider.providerId)}" ${canWrite ? "" : "disabled"}></div>
          <div class="provider-field"><span>上游协议</span><input class="input" value="OpenAI 兼容" disabled></div>
        </div>
        <div class="table-wrap"><table class="model-table"><thead><tr><th>模型</th><th>协议</th><th>上下文</th><th>输入</th><th>最大输出</th><th>思考</th><th style="width:44px">启用</th><th style="width:70px"></th></tr></thead><tbody>${models || '<tr><td colspan="8"><div class="empty"><div class="empty-title">还没有模型</div><div class="empty-desc">添加至少一个模型后才能发布。</div></div></td></tr>'}</tbody></table></div>
        ${canWrite ? `<div class="provider-foot"><button type="button" class="btn ghost sm" data-add-model="${escapeAttr(provider.providerId)}">${getIcon("plus", 12)}添加模型</button></div>` : ""}
      </div>`;
    }
    function editorFooter() {
      if (!canWrite) return "";
      return `<div class="editor-footer"><span class="status${dirty ? " dirty" : ""}" data-editor-status>${dirty ? "有未保存的修改" : "所有修改已保存"}</span><span class="spacer"></span><button type="button" class="btn sm" data-editor-discard ${dirty ? "" : "disabled"}>丢弃</button><button type="button" class="btn sm${dirty ? " primary" : ""}" data-editor-save ${dirty ? "" : "disabled"}>保存草稿</button></div>`;
    }
    function renderJson() {
      return `<div class="json-panel"><div class="json-toolbar"><span class="json-status" data-json-status>${getIcon("terminal", 12)}高级模式</span><span class="spacer"></span><button type="button" class="btn sm" data-json-validate>校验</button><button type="button" class="btn sm" data-json-format>格式化</button><button type="button" class="btn sm primary" data-json-apply ${canWrite ? "" : "disabled"}>应用到结构化视图</button></div><textarea class="json-textarea" data-json-textarea spellcheck="false">${escapeMarkup(jsonDraft)}</textarea><div class="json-apply-row"><span class="hint">JSON 仅用于高级批量修改，应用后会校验字段。</span></div></div>`;
    }
    function bindStructuredEvents() {
      $$("[data-toggle-provider]", root).forEach((button) =>
        button.addEventListener("click", () => {
          const provider = findProvider(button.dataset.toggleProvider);
          if (!provider) return;
          provider.enabled = provider.enabled === false;
          markDirty();
          render();
        }),
      );
      $$("[data-toggle-model]", root).forEach((button) =>
        button.addEventListener("click", () => {
          const [providerId, modelId] = String(button.dataset.toggleModel).split("|");
          const model = findModel(providerId, modelId);
          if (!model) return;
          model.enabled = model.enabled === false;
          markDirty();
          render();
        }),
      );
      $$("[data-provider-name]", root).forEach((input) =>
        input.addEventListener("change", () => {
          const provider = findProvider(input.dataset.providerName);
          if (!provider) return;
          provider.displayName = input.value.trim() || provider.providerId;
          markDirty();
          render();
        }),
      );
      $$("[data-provider-url]", root).forEach((input) =>
        input.addEventListener("change", () => {
          const provider = findProvider(input.dataset.providerUrl);
          if (!provider) return;
          provider.upstreamBaseUrl = input.value.trim();
          markDirty();
        }),
      );
      $$("[data-provider-kind]", root).forEach((select) =>
        select.addEventListener("change", () => {
          const provider = findProvider(select.dataset.providerKind);
          if (!provider) return;
          provider.kind = select.value;
          markDirty();
          render();
        }),
      );
      const defaultProvider = $("[data-default-provider]", root);
      const defaultModel = $("[data-default-model]", root);
      defaultProvider?.addEventListener("change", () => {
        draft.defaults = draft.defaults ?? {};
        draft.defaults.providerId = defaultProvider.value;
        const provider = findProvider(defaultProvider.value);
        if (
          provider &&
          !(provider.models ?? []).some((model) => model.modelId === draft.defaults.modelId)
        ) {
          draft.defaults.modelId = provider.models?.[0]?.modelId ?? "";
        }
        markDirty();
        render();
      });
      defaultModel?.addEventListener("change", () => {
        draft.defaults = draft.defaults ?? {};
        draft.defaults.modelId = defaultModel.value;
        markDirty();
      });
      $$("[data-add-provider]", root).forEach((button) =>
        button.addEventListener("click", openAddProvider),
      );
      $$("[data-add-model]", root).forEach((button) =>
        button.addEventListener("click", () => openModelDialog(button.dataset.addModel)),
      );
      $$("[data-provider-secret]", root).forEach((button) =>
        button.addEventListener("click", () => {
          const provider = findProvider(button.dataset.providerSecret);
          openSecretDialog(button.dataset.providerSecret, provider?.displayName || "");
        }),
      );
      $$("[data-edit-model]", root).forEach((button) =>
        button.addEventListener("click", () => {
          const [providerId, modelId] = String(button.dataset.editModel).split("|");
          openModelDialog(providerId, modelId);
        }),
      );
      $$("[data-delete-model]", root).forEach((button) =>
        button.addEventListener("click", () => {
          const [providerId, modelId] = String(button.dataset.deleteModel).split("|");
          openConfirm({
            title: "删除模型",
            description: `从供应商中删除模型 ${modelId}；保存草稿后生效。`,
            confirmLabel: "删除模型",
            tone: "danger",
            onConfirm: () => {
              const provider = findProvider(providerId);
              if (provider) {
                provider.models = (provider.models ?? []).filter(
                  (model) => model.modelId !== modelId,
                );
                markDirty();
                render();
                showToast("模型已删除");
              }
            },
          });
        }),
      );
      $$("[data-delete-provider]", root).forEach((button) =>
        button.addEventListener("click", () => {
          const provider = findProvider(button.dataset.deleteProvider);
          if (!provider) return;
          openConfirm({
            title: "删除供应商",
            description: `「${provider.displayName || provider.providerId}」及其 ${provider.models?.length ?? 0} 个模型会被移除。`,
            confirmLabel: "删除供应商",
            tone: "danger",
            onConfirm: () => {
              draft.providers = (draft.providers ?? []).filter(
                (item) => item.providerId !== provider.providerId,
              );
              markDirty();
              render();
              showToast("供应商已删除");
            },
          });
        }),
      );
      $("[data-editor-discard]", root)?.addEventListener("click", () => {
        openConfirm({
          title: "丢弃未保存的修改？",
          description: "所有未保存的供应商、模型和默认模型修改都会丢失。",
          confirmLabel: "丢弃修改",
          tone: "danger",
          onConfirm: () => {
            draft = JSON.parse(dataSource.value);
            jsonDraft = "";
            setDirty(false);
            render();
            showToast("已丢弃修改");
          },
        });
      });
      $("[data-editor-save]", root)?.addEventListener("click", () => save());
    }
    function bindJsonActions() {
      bindJsonActionsOnce();
    }
    function bindJsonActionsOnce() {
      root.addEventListener("input", (event) => {
        if (event.target.matches("[data-json-textarea]")) {
          jsonDraft = event.target.value;
        }
      });
      root.addEventListener("click", (event) => {
        const action = event.target.closest(
          "[data-json-validate], [data-json-format], [data-json-apply]",
        );
        if (!action) return;
        if (action.matches("[data-json-validate]")) {
          updateJsonStatus(validateJson(jsonDraft));
        } else if (action.matches("[data-json-format]")) {
          const parsed = validateJson(jsonDraft);
          if (parsed.ok) {
            jsonDraft = JSON.stringify(parsed.value, null, 2);
            const textarea = $("[data-json-textarea]", root);
            if (textarea) textarea.value = jsonDraft;
          }
          updateJsonStatus(parsed);
        } else if (action.matches("[data-json-apply]")) {
          const parsed = validateJson(jsonDraft);
          if (parsed.ok) {
            draft = parsed.value;
            mode = "structured";
            jsonDraft = "";
            markDirty();
            render();
            showToast("JSON 已应用到结构化视图");
          } else {
            updateJsonStatus(parsed);
          }
        }
      });
    }
    function switchMode(next) {
      if (next === mode) return;
      const tabsRoot = root.closest("[data-tabs]");
      if (next === "json") {
        jsonDraft = JSON.stringify(draft, null, 2);
        mode = "json";
        tabsRoot?.querySelector('[data-tab="schema"]')?.click();
        tabsRoot?.classList.add("json-mode");
        render();
      } else {
        const parsed = validateJson(jsonDraft || JSON.stringify(draft, null, 2));
        if (parsed.ok) {
          draft = parsed.value;
          mode = "structured";
          markDirty();
          tabsRoot?.classList.remove("json-mode");
          render();
        } else {
          updateJsonStatus(parsed);
          showToast(parsed.message, "error");
        }
      }
      viaButtons.forEach((button) =>
        button.classList.toggle("active", button.dataset.configMode === mode),
      );
    }
    async function save() {
      if (!canWrite || !dirty) return;
      if (mode === "json") {
        const parsed = validateJson(jsonDraft);
        if (!parsed.ok) {
          updateJsonStatus(parsed);
          showToast(parsed.message, "error");
          return;
        }
        draft = parsed.value;
      }
      if (saveButton) saveButton.disabled = true;
      const payload = {
        name: nameInput?.value.trim() || undefined,
        config: draft,
      };
      try {
        const response = await fetch(`/admin/api/model-configs/${encodeURIComponent(configId)}`, {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            "x-csrf-token": csrfToken(),
          },
          body: JSON.stringify(payload),
        });
        const body = await response.json();
        if (!response.ok || !body.ok) {
          throw new Error(body?.error?.message ?? `保存失败（HTTP ${response.status}）`);
        }
        const config = body.data.config;
        dataSource.value = JSON.stringify(config.configJson ?? draft);
        if (statusNode) {
          statusNode.className =
            config.status === "published"
              ? "badge success"
              : config.status === "draft"
                ? "badge warning"
                : "badge";
          statusNode.innerHTML = `<span class="dot"></span>${config.status === "published" ? "已发布" : config.status === "draft" ? "草稿" : "已归档"}`;
        }
        if (revisionNode) revisionNode.textContent = `revision ${config.revision}`;
        if (publishButton && config.status === "draft") {
          publishButton.dataset.published = "false";
          publishButton.disabled = false;
          publishButton.innerHTML = `${getIcon("zap", 13)}发布`;
        }
        mode = "structured";
        root.closest("[data-tabs]")?.classList.remove("json-mode");
        setDirty(false);
        render();
        showToast("草稿已保存");
      } catch (error) {
        if (saveButton) saveButton.disabled = false;
        showToast(error instanceof Error ? error.message : String(error), "error");
      }
    }
    function findProvider(providerId) {
      return (draft.providers ?? []).find((provider) => provider.providerId === providerId);
    }
    function findModel(providerId, modelId) {
      return findProvider(providerId)?.models?.find((model) => model.modelId === modelId);
    }
    function openAddProvider() {
      openEditorDialog({
        title: "添加供应商",
        description: "供应商是上游 API 的连接信息。",
        fields: [
          {
            name: "providerId",
            label: "供应商 ID",
            placeholder: "例如 azure-openai",
            required: true,
          },
          {
            name: "displayName",
            label: "显示名",
            placeholder: "例如 Azure OpenAI",
            required: true,
          },
          {
            name: "upstreamBaseUrl",
            label: "上游 Base URL",
            placeholder: "https://api.example.com/v1",
            required: true,
          },
        ],
        onSubmit: (values) => {
          if (findProvider(values.providerId)) {
            showToast("供应商 ID 已存在", "error");
            return false;
          }
          draft.providers = draft.providers ?? [];
          draft.providers.push({
            providerId: values.providerId,
            displayName: values.displayName,
            kind: "openai-compatible",
            upstreamBaseUrl: values.upstreamBaseUrl,
            enabled: true,
            locked: false,
            models: [],
          });
          markDirty();
          render();
          showToast("供应商已添加");
          return true;
        },
      });
    }
    function openModelDialog(providerId, modelId) {
      const provider = findProvider(providerId);
      if (!provider) return;
      const editing = modelId ? provider.models.find((model) => model.modelId === modelId) : null;
      const existingCapabilities = new Set(editing?.capabilities ?? []);
      openEditorDialog({
        title: editing ? "编辑模型" : "添加模型",
        description: provider.displayName || provider.providerId,
        fields: [
          {
            name: "modelId",
            label: "模型 ID",
            value: editing?.modelId ?? "",
            placeholder: "例如 gpt-4.1",
            required: true,
            disabled: Boolean(editing),
          },
          {
            name: "displayName",
            label: "显示名",
            value: editing?.displayName ?? "",
            placeholder: "例如 GPT-4.1",
          },
          {
            name: "apiType",
            label: "模型协议",
            type: "select",
            options: ["openai-chat-completions", "openai-responses", "anthropic-messages"],
            value: editing?.apiType ?? "openai-chat-completions",
          },
          {
            name: "contextWindow",
            label: "上下文窗口",
            type: "number",
            value: String(editing?.contextWindow ?? 128000),
          },
          {
            name: "maxOutputTokens",
            label: "最大输出 token",
            type: "number",
            value: String(editing?.maxOutputTokens ?? 8192),
          },
          {
            name: "inputFormat",
            label: "输入格式",
            type: "checks",
            options: [
              ["supportsText", "文本"],
              ["supportsImage", "图片"],
              ["supportsVideo", "视频"],
              ["supportsAudio", "音频"],
              ["supportsPdf", "PDF"],
            ],
            values: [
              ...(editing?.inputFormat?.supportsText !== false ? ["supportsText"] : []),
              ...(editing?.inputFormat?.supportsImage ||
              existingCapabilities.has("image") ||
              existingCapabilities.has("vision")
                ? ["supportsImage"]
                : []),
              ...(editing?.inputFormat?.supportsVideo || existingCapabilities.has("video")
                ? ["supportsVideo"]
                : []),
              ...(editing?.inputFormat?.supportsAudio || existingCapabilities.has("audio")
                ? ["supportsAudio"]
                : []),
              ...(editing?.inputFormat?.supportsPdf || existingCapabilities.has("pdf")
                ? ["supportsPdf"]
                : []),
            ],
          },
          {
            name: "reasoningLevels",
            label: "思考等级（不勾选表示不支持）",
            type: "checks",
            options: [
              ["disabled", "关闭"],
              ["low", "低"],
              ["high", "高"],
              ["max", "最大"],
            ],
            values:
              editing?.reasoningLevels ??
              (existingCapabilities.has("reasoning") ? ["disabled", "low", "high", "max"] : []),
          },
          {
            name: "supportsToolCall",
            label: "工具调用",
            type: "checks",
            options: [["on", "支持工具调用"]],
            values: (editing?.supportsToolCall ?? existingCapabilities.has("tools")) ? ["on"] : [],
          },
          {
            name: "inputPerMillionCredits",
            label: "输入积分单价 / 百万 token（留空不计积分）",
            type: "number",
            value:
              editing?.pricing?.inputPerMillionCredits != null
                ? String(editing.pricing.inputPerMillionCredits)
                : "",
          },
          {
            name: "outputPerMillionCredits",
            label: "输出积分单价 / 百万 token（留空不计积分）",
            type: "number",
            value:
              editing?.pricing?.outputPerMillionCredits != null
                ? String(editing.pricing.outputPerMillionCredits)
                : "",
          },
        ],
        onSubmit: (values) => {
          if (!values.modelId) return false;
          if (!editing && provider.models.some((model) => model.modelId === values.modelId)) {
            showToast("模型 ID 已存在", "error");
            return false;
          }
          const inputFormat = {
            supportsText: values.inputFormat.includes("supportsText"),
            supportsImage: values.inputFormat.includes("supportsImage"),
            supportsVideo: values.inputFormat.includes("supportsVideo"),
            supportsAudio: values.inputFormat.includes("supportsAudio"),
            supportsPdf: values.inputFormat.includes("supportsPdf"),
          };
          const capabilities = [];
          if (inputFormat.supportsText) capabilities.push("text");
          if (inputFormat.supportsImage) capabilities.push("image");
          if (inputFormat.supportsVideo) capabilities.push("video");
          if (inputFormat.supportsAudio) capabilities.push("audio");
          if (inputFormat.supportsPdf) capabilities.push("pdf");
          if (values.supportsToolCall.includes("on")) capabilities.push("tools");
          if (values.reasoningLevels.length) capabilities.push("reasoning");
          const next = {
            modelId: values.modelId,
            displayName: values.displayName || values.modelId,
            apiType: values.apiType,
            contextWindow: Number(values.contextWindow) || 128000,
            maxOutputTokens: Number(values.maxOutputTokens) || undefined,
            inputFormat,
            reasoningLevels: values.reasoningLevels,
            supportsToolCall: values.supportsToolCall.includes("on"),
            capabilities,
            pricing:
              values.inputPerMillionCredits || values.outputPerMillionCredits
                ? {
                    ...(values.inputPerMillionCredits
                      ? { inputPerMillionCredits: Number(values.inputPerMillionCredits) }
                      : {}),
                    ...(values.outputPerMillionCredits
                      ? { outputPerMillionCredits: Number(values.outputPerMillionCredits) }
                      : {}),
                  }
                : undefined,
            enabled: editing?.enabled !== false,
          };
          if (editing) {
            Object.assign(editing, next);
          } else {
            provider.models = provider.models ?? [];
            provider.models.push(next);
          }
          markDirty();
          render();
          showToast(editing ? "模型已更新" : "模型已添加");
          return true;
        },
      });
    }
    function updateJsonStatus(parsed) {
      const node = $("[data-json-status]", root);
      if (!node) return;
      node.className = `json-status ${parsed.ok ? "ok" : "err"}`;
      node.innerHTML = parsed.ok
        ? `${getIcon("check", 12)}JSON 有效`
        : `${getIcon("alert", 12)}${escapeMarkup(parsed.message)}`;
    }
    function bindHeader() {
      // 头部操作由页面表单提供；这里只同步脏状态按钮。
    }
  }

  /* ------------------------------------------------------------------ model editor dialog */
  function openEditorDialog({ title, description = "", fields, onSubmit }) {
    const dialog = document.createElement("dialog");
    dialog.className = "admin-dialog";
    dialog.innerHTML = `<div class="admin-dialog-head"><div><h2>${escapeMarkup(title)}</h2><p>${escapeMarkup(description)}</p></div><button type="button" class="icon-btn" aria-label="关闭" data-dialog-close>${getIcon("x", 16)}</button></div><div class="admin-dialog-body"><form class="editor-dialog-form" data-editor-form>${fields.map(renderDialogField).join("")}</form><div class="form-error" data-dialog-error hidden></div></div><div class="admin-dialog-foot"><button type="button" class="btn" data-dialog-close>取消</button><button type="button" class="btn primary" data-dialog-submit>保存</button></div>`;
    document.body.appendChild(dialog);
    const form = $("[data-editor-form]", dialog);
    const errorNode = $("[data-dialog-error]", dialog);
    $$("[data-dialog-close]", dialog).forEach((button) =>
      button.addEventListener("click", () => dialog.close()),
    );
    $("[data-dialog-submit]", dialog).addEventListener("click", async () => {
      const values = {};
      fields.forEach((field) => {
        if (field.type === "checks") {
          values[field.name] = $$(`input[name="${field.name}"]:checked`, form).map(
            (input) => input.value,
          );
        } else {
          const input = form.querySelector(`[name="${field.name}"]`);
          values[field.name] = input ? input.value.trim() : "";
        }
      });
      const invalid = fields.find((field) => field.required && !values[field.name]);
      if (invalid) {
        errorNode.textContent = `请填写${invalid.label}`;
        errorNode.hidden = false;
        return;
      }
      const submit = $("[data-dialog-submit]", dialog);
      errorNode.hidden = true;
      errorNode.textContent = "";
      submit.disabled = true;
      try {
        const result = await onSubmit(values);
        if (result === false) {
          errorNode.textContent = errorNode.textContent || "请检查填写内容";
          errorNode.hidden = false;
          return;
        }
        dialog.close();
      } catch (error) {
        errorNode.textContent = error instanceof Error ? error.message : String(error);
        errorNode.hidden = false;
      } finally {
        submit.disabled = false;
      }
    });
    dialog.addEventListener("close", () => dialog.remove());
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
    dialog.showModal();
    setTimeout(() => form.querySelector("input, select")?.focus(), 30);
  }
  function renderDialogField(field) {
    const value = escapeAttr(field.value ?? "");
    if (field.type === "select") {
      return `<div class="field"><label>${escapeMarkup(field.label)}</label><div class="select-wrap"><select class="select" name="${escapeAttr(field.name)}"${field.disabled ? " disabled" : ""}>${(field.options ?? []).map((option) => `<option value="${escapeAttr(option)}"${field.value === option ? " selected" : ""}>${escapeMarkup(option)}</option>`).join("")}</select>${getIcon("chevronDown", 12)}</div></div>`;
    }
    if (field.type === "checks") {
      const selected = new Set(field.values ?? []);
      return `<div class="field"><span class="label">${escapeMarkup(field.label)}</span><div class="check-row">${(field.options ?? []).map(([optionValue, optionLabel]) => `<label class="check-chip"><input type="checkbox" name="${escapeAttr(field.name)}" value="${escapeAttr(optionValue)}"${selected.has(optionValue) ? " checked" : ""}${field.disabled ? " disabled" : ""}>${escapeMarkup(optionLabel)}</label>`).join("")}</div></div>`;
    }
    return `<div class="field"><label>${escapeMarkup(field.label)}</label><input class="input" name="${escapeAttr(field.name)}" type="${escapeAttr(field.type ?? "text")}" value="${value}" placeholder="${escapeAttr(field.placeholder ?? "")}"${field.required ? " required" : ""}${field.disabled ? " disabled" : ""}></div>`;
  }

  /* ------------------------------------------------------------------ helpers */
  function validateJson(text) {
    try {
      return { ok: true, value: JSON.parse(text) };
    } catch (error) {
      return {
        ok: false,
        message: `JSON 解析失败：${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
  function escapeMarkup(value) {
    return String(value ?? "").replace(
      /[&<>"']/gu,
      (character) =>
        ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character],
    );
  }
  function escapeAttr(value) {
    return escapeMarkup(value).replaceAll("\n", "&#10;");
  }
  function formatCompact(value) {
    const number = Number(value ?? 0);
    if (number >= 1e9) return `${(number / 1e9).toFixed(1).replace(/\.0$/u, "")}B`;
    if (number >= 1e6) return `${(number / 1e6).toFixed(1).replace(/\.0$/u, "")}M`;
    if (number >= 1e3) return `${(number / 1e3).toFixed(1).replace(/\.0$/u, "")}K`;
    return String(number);
  }
  function apiTypeLabel(apiType) {
    if (apiType === "openai-responses") return "Responses";
    if (apiType === "anthropic-messages") return "Anthropic";
    return "Chat";
  }
  function badgeMarkup(text, tone = "", dot = false) {
    return `<span class="badge ${tone}">${dot ? '<span class="dot"></span>' : ""}${escapeMarkup(text)}</span>`;
  }

  const ICONS = {
    dashboard:
      '<rect x="3" y="3" width="7" height="7" rx="1.4"/><rect x="14" y="3" width="7" height="7" rx="1.4"/><rect x="3" y="14" width="7" height="7" rx="1.4"/><rect x="14" y="14" width="7" height="7" rx="1.4"/>',
    users:
      '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    building:
      '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M9 22v-4h6v4"/><path d="M8 6h.01M16 6h.01M12 6h.01M8 10h.01M16 10h.01M12 10h.01M8 14h.01M16 14h.01M12 14h.01"/>',
    sliders:
      '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3"/><path d="M2 14h4M10 8h4M18 16h4"/>',
    chart: '<path d="M3 3v18h18"/><path d="M7 16v-5M12 16V8M17 16v-3"/>',
    audit:
      '<path d="M8 3h8a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M9 7h6M9 11h6M9 15h4"/>',
    settings:
      '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9c.14.35.38.64.68.86.3.22.66.34 1.03.34H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/>',
    moon: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
    copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    alert:
      '<path d="M12 9v4M12 17h.01"/><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>',
    trash:
      '<path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>',
    chevronDown: '<path d="m6 9 6 6 6-6"/>',
    chevronRight: '<path d="m9 18 6-6-6-6"/>',
    server:
      '<rect x="2" y="2" width="20" height="8" rx="2"/><rect x="2" y="14" width="20" height="8" rx="2"/><path d="M6 6h.01M6 18h.01"/>',
    lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
    zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>',
    globe:
      '<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15.3 15.3 0 0 1 0 20 15.3 15.3 0 0 1 0-20z"/>',
    layers: '<path d="m12 2 9 5-9 5-9-5 9-5z"/><path d="m3 12 9 5 9-5"/><path d="m3 17 9 5 9-5"/>',
    terminal: '<path d="m4 17 6-6-6-6"/><path d="M12 19h8"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    logout:
      '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
  };
  function getIcon(name, size) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] ?? ""}</svg>`;
  }
})();
