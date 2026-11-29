/** 管理端 HTML 表单提交路由。 */
import { hasPermission } from "./admin-store.mjs";
import { CLIENT_UPDATE_PLATFORM_SUFFIXES } from "./client-update-config.mjs";
import { parseAssignmentTarget, readAdminForm, redirectWith } from "./admin-http-utils.mjs";
import { sendErrorPage } from "./admin-page-routes.mjs";

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function parseConfigJson(form) {
  const raw = form.get("config_json") ?? "";
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("配置 JSON 不是合法 JSON");
  }
}

/** 结构化创建表单：避免新建配置时直接暴露 JSON。 */
function buildStructuredConfig(form) {
  const providerId = String(form.get("provider_id") ?? "").trim();
  const upstreamBaseUrl = String(form.get("upstream_base_url") ?? "").trim();
  const modelId = String(form.get("model_id") ?? "").trim();
  if (!providerId || !upstreamBaseUrl || !modelId) {
    throw new Error("请填写供应商和默认模型信息");
  }
  const providerName = String(form.get("provider_display_name") ?? "").trim() || providerId;
  const modelName = String(form.get("model_display_name") ?? "").trim() || modelId;
  const contextWindow = Number(form.get("context_window")) || 128_000;
  const maxOutputTokens = Number(form.get("max_output_tokens")) || undefined;
  const apiType = String(form.get("model_api_type") ?? "").trim() || "openai-chat-completions";
  const inputFormat = {
    supportsText: true,
    supportsImage: form.get("supports_image") === "on",
    supportsVideo: form.get("supports_video") === "on",
    supportsAudio: form.get("supports_audio") === "on",
    supportsPdf: form.get("supports_pdf") === "on",
  };
  const supportsToolCall = form.get("supports_tool_call") === "on";
  const reasoningLevels = form
    .getAll("reasoning_levels")
    .map((level) => String(level ?? "").trim())
    .filter((level) => ["disabled", "low", "high", "max"].includes(level));
  const capabilities = [
    "text",
    ...(inputFormat.supportsImage ? ["image"] : []),
    ...(inputFormat.supportsVideo ? ["video"] : []),
    ...(inputFormat.supportsAudio ? ["audio"] : []),
    ...(inputFormat.supportsPdf ? ["pdf"] : []),
    ...(supportsToolCall ? ["tools"] : []),
    ...(reasoningLevels.length ? ["reasoning"] : []),
  ];
  return {
    schemaVersion: 1,
    defaults: { providerId, modelId },
    providers: [
      {
        providerId,
        displayName: providerName,
        kind: "openai-compatible",
        upstreamBaseUrl,
        models: [
          {
            modelId,
            displayName: modelName,
            apiType,
            contextWindow,
            maxOutputTokens,
            inputFormat,
            capabilities,
            supportsToolCall,
            reasoningLevels,
          },
        ],
        enabled: true,
        locked: false,
      },
    ],
    features: {},
  };
}

export async function handleAdminAction(request, response, url, auth, context) {
  if (request.method !== "POST") {
    sendErrorPage(response, 405, "方法不允许", "请使用页面表单操作。");
    return;
  }
  const form = await readAdminForm(request);
  if (!context.adminAuth.verifyCsrf(auth.session, form.get("_csrf"))) {
    sendErrorPage(response, 403, "CSRF 校验失败", "请刷新页面后重试。");
    return;
  }
  const allow = (permission) => {
    if (hasPermission(auth.access, permission)) {
      return true;
    }
    sendErrorPage(response, 403, "没有权限", "当前账号没有执行该操作的权限。");
    return false;
  };
  const service = context.adminService;
  const actor = auth.session.account;
  const ip = auth.session.ip;
  const segments = url.pathname.split("/").filter(Boolean);
  const section = segments[1];

  if (section === "users") {
    if (segments.length === 2) {
      if (!allow("user.create")) return;
      try {
        const user = await service.createUser(
          {
            username: form.get("username"),
            displayName: form.get("display_name"),
            email: form.get("email"),
            password: form.get("password"),
            roleIds: hasPermission(auth.access, "user.role.assign") ? form.getAll("role_ids") : [],
          },
          actor,
          ip,
        );
        redirectWith(response, `/admin/users?user=${encodeURIComponent(user.id)}`, {
          ok: "用户已创建",
        });
      } catch (error) {
        redirectWith(response, "/admin/users", { error: errorMessage(error) });
      }
      return;
    }
    const userId = segments[2];
    const action = segments[3];
    const target = `/admin/users?user=${encodeURIComponent(userId)}`;
    if (action === "update") {
      if (!allow("user.update")) return;
      try {
        await service.updateUser(
          userId,
          {
            displayName: form.get("display_name"),
            email: form.get("email"),
            roleIds: hasPermission(auth.access, "user.role.assign")
              ? form.getAll("role_ids")
              : undefined,
          },
          actor,
          ip,
        );
        redirectWith(response, target, { ok: "用户已更新" });
      } catch (error) {
        redirectWith(response, target, { error: errorMessage(error) });
      }
      return;
    }
    if (action === "reset-password") {
      if (!allow("user.reset_password")) return;
      try {
        await service.resetUserPassword(userId, form.get("password"), actor, ip);
        redirectWith(response, target, { ok: "密码已重置，旧会话与网关 token 已失效" });
      } catch (error) {
        redirectWith(response, target, { error: errorMessage(error) });
      }
      return;
    }
    if (action === "disable" || action === "enable") {
      if (!allow("user.disable")) return;
      try {
        await service.setUserDisabled(userId, action === "disable", actor, ip);
        redirectWith(response, target, { ok: action === "disable" ? "用户已禁用" : "用户已启用" });
      } catch (error) {
        redirectWith(response, target, { error: errorMessage(error) });
      }
      return;
    }
    if (action === "revoke-sessions") {
      if (!allow("session.revoke")) return;
      try {
        await service.revokeUserSessions(userId, actor, ip);
        redirectWith(response, target, { ok: "已强制下线" });
      } catch (error) {
        redirectWith(response, target, { error: errorMessage(error) });
      }
      return;
    }
    if (action === "revoke-gateway-tokens") {
      if (!allow("session.revoke")) return;
      try {
        const count = await service.revokeUserGatewayTokens(userId, actor, ip);
        redirectWith(response, target, { ok: `已撤销 ${count} 个网关 token` });
      } catch (error) {
        redirectWith(response, target, { error: errorMessage(error) });
      }
      return;
    }
    if (action === "quotas") {
      if (!allow("gateway.manage")) return;
      try {
        await service.setAccountQuota(
          userId,
          {
            rpmLimit: form.get("rpm_limit"),
            dailyTokenLimit: form.get("daily_token_limit"),
            periodTokenLimit: form.get("period_token_limit"),
            creditLimit: form.get("credit_limit"),
          },
          actor,
          ip,
        );
        redirectWith(response, target, { ok: "个人额度已保存" });
      } catch (error) {
        redirectWith(response, target, { error: errorMessage(error) });
      }
      return;
    }
  }

  if (section === "roles") {
    if (segments.length === 2) {
      if (!allow("role.write")) return;
      try {
        const role = await service.createRole(
          {
            roleKey: form.get("role_key"),
            name: form.get("name"),
            description: form.get("description"),
          },
          actor,
          ip,
        );
        redirectWith(response, `/admin/roles?role=${encodeURIComponent(role.id)}`, {
          ok: "角色已创建",
        });
      } catch (error) {
        redirectWith(response, "/admin/roles", { error: errorMessage(error) });
      }
      return;
    }
    const roleId = segments[2];
    const action = segments[3];
    const target = `/admin/roles?role=${encodeURIComponent(roleId)}`;
    if (action === "update") {
      if (!allow("role.write")) return;
      try {
        await service.updateRole(
          roleId,
          { name: form.get("name"), description: form.get("description") },
          actor,
          ip,
        );
        redirectWith(response, target, { ok: "角色已更新" });
      } catch (error) {
        redirectWith(response, target, { error: errorMessage(error) });
      }
      return;
    }
    if (action === "permissions") {
      if (!allow("role.write")) return;
      try {
        await service.setRolePermissions(roleId, form.getAll("permission_keys"), actor, ip);
        redirectWith(response, target, { ok: "权限已保存" });
      } catch (error) {
        redirectWith(response, target, { error: errorMessage(error) });
      }
      return;
    }
    if (action === "quotas") {
      if (!allow("gateway.manage")) return;
      try {
        await service.setRoleQuotas(
          roleId,
          { rpmLimit: form.get("rpm_limit"), dailyTokenLimit: form.get("daily_token_limit") },
          actor,
          ip,
        );
        redirectWith(response, target, { ok: "配额已保存" });
      } catch (error) {
        redirectWith(response, target, { error: errorMessage(error) });
      }
      return;
    }
    if (action === "delete") {
      if (!allow("role.write")) return;
      try {
        await service.deleteRole(roleId, actor, ip);
        redirectWith(response, "/admin/roles", { ok: "角色已删除" });
      } catch (error) {
        redirectWith(response, target, { error: errorMessage(error) });
      }
      return;
    }
    if (action === "members" && segments[4] === "remove") {
      if (!allow("role.write")) return;
      try {
        await service.removeRoleMember(roleId, form.get("account_id"), actor, ip);
        redirectWith(response, `${target}&tab=members`, { ok: "成员已移除" });
      } catch (error) {
        redirectWith(response, `${target}&tab=members`, { error: errorMessage(error) });
      }
      return;
    }
  }

  if (section === "organizations") {
    if (segments.length === 2) {
      if (!allow("organization.write")) return;
      try {
        const organization = await service.createOrganization(
          {
            name: form.get("name"),
            description: form.get("description"),
            parentId: form.get("parent_id"),
          },
          actor,
          ip,
        );
        redirectWith(response, `/admin/organizations?org=${encodeURIComponent(organization.id)}`, {
          ok: "组织已创建",
        });
      } catch (error) {
        redirectWith(response, "/admin/organizations", { error: errorMessage(error) });
      }
      return;
    }
    const organizationId = segments[2];
    const action = segments[3];
    const target = `/admin/organizations?org=${encodeURIComponent(organizationId)}`;
    if (action === "update") {
      if (!allow("organization.write")) return;
      try {
        await service.updateOrganization(
          organizationId,
          {
            name: form.get("name"),
            description: form.get("description"),
            parentId: form.get("parent_id"),
          },
          actor,
          ip,
        );
        redirectWith(response, target, { ok: "组织已更新" });
      } catch (error) {
        redirectWith(response, target, { error: errorMessage(error) });
      }
      return;
    }
    if (action === "members") {
      if (!allow("organization.write")) return;
      if (segments[4] === "remove") {
        try {
          await service.removeOrganizationMember(organizationId, form.get("account_id"), actor, ip);
          redirectWith(response, target, { ok: "成员已移除" });
        } catch (error) {
          redirectWith(response, target, { error: errorMessage(error) });
        }
        return;
      }
      if (segments[4] === "primary") {
        try {
          await service.setPrimaryOrganization(organizationId, form.get("account_id"), actor, ip);
          redirectWith(response, target, { ok: "已设为主组织" });
        } catch (error) {
          redirectWith(response, target, { error: errorMessage(error) });
        }
        return;
      }
      if (form.get("mode") === "append") {
        try {
          await service.addOrganizationMembers(
            organizationId,
            form.getAll("account_ids"),
            actor,
            ip,
          );
          redirectWith(response, target, { ok: "成员已添加" });
        } catch (error) {
          redirectWith(response, target, { error: errorMessage(error) });
        }
        return;
      }
      const primary = form.get("primary_account_id") ?? "";
      const members = form.getAll("account_ids").map((accountId) => ({
        accountId,
        isPrimary: accountId === primary,
      }));
      try {
        await service.setOrganizationMembers(organizationId, members, actor, ip);
        redirectWith(response, target, { ok: "成员已保存" });
      } catch (error) {
        redirectWith(response, target, { error: errorMessage(error) });
      }
      return;
    }
    if (action === "quotas") {
      if (!allow("gateway.manage")) return;
      try {
        await service.setOrganizationQuota(
          organizationId,
          {
            rpmLimit: form.get("rpm_limit"),
            dailyTokenLimit: form.get("daily_token_limit"),
            periodTokenLimit: form.get("period_token_limit"),
            creditLimit: form.get("credit_limit"),
            period: form.get("period"),
          },
          actor,
          ip,
        );
        redirectWith(response, target, { ok: "组织额度已保存" });
      } catch (error) {
        redirectWith(response, target, { error: errorMessage(error) });
      }
      return;
    }
    if (action === "delete") {
      if (!allow("organization.write")) return;
      try {
        await service.deleteOrganization(organizationId, actor, ip);
        redirectWith(response, "/admin/organizations", { ok: "组织已删除" });
      } catch (error) {
        redirectWith(response, target, { error: errorMessage(error) });
      }
      return;
    }
  }

  if (section === "model-configs") {
    if (segments.length === 2) {
      if (!allow("model_config.write")) return;
      const apiKey = String(form.get("upstream_api_key") ?? "").trim();
      const providerId = String(form.get("provider_id") ?? "").trim();
      if (apiKey && !hasPermission(auth.access, "model_secret.write")) {
        redirectWith(response, "/admin/model-configs", {
          error: "当前账号没有保存上游 Key 的权限",
        });
        return;
      }
      let created = null;
      try {
        created = await service.createModelConfig(
          {
            name: form.get("name"),
            config: form.get("config_json") ? parseConfigJson(form) : buildStructuredConfig(form),
          },
          actor,
          ip,
        );
        if (apiKey && providerId) {
          await service.setModelProviderSecret(created.id, providerId, apiKey, actor, ip);
        }
        redirectWith(response, `/admin/model-configs?config=${encodeURIComponent(created.id)}`, {
          ok: apiKey && providerId ? "草稿已保存，上游 Key 已配置" : "草稿已保存",
        });
      } catch (error) {
        if (created) {
          redirectWith(response, `/admin/model-configs?config=${encodeURIComponent(created.id)}`, {
            error: `草稿已创建，但上游 Key 保存失败：${errorMessage(error)}`,
          });
        } else {
          redirectWith(response, "/admin/model-configs", { error: errorMessage(error) });
        }
      }
      return;
    }
    const configId = segments[2];
    const action = segments[3];
    const target = `/admin/model-configs?config=${encodeURIComponent(configId)}`;
    if (action === "update") {
      if (!allow("model_config.write")) return;
      try {
        await service.updateModelConfig(
          configId,
          { name: form.get("name"), config: parseConfigJson(form) },
          actor,
          ip,
        );
        redirectWith(response, target, { ok: "配置已保存" });
      } catch (error) {
        redirectWith(response, target, { error: errorMessage(error) });
      }
      return;
    }
    if (action === "publish") {
      if (!allow("model_config.publish")) return;
      try {
        const config = await service.publishModelConfig(configId, actor, ip);
        redirectWith(response, target, { ok: `已发布 revision ${config.revision}` });
      } catch (error) {
        redirectWith(response, target, { error: errorMessage(error) });
      }
      return;
    }
    if (action === "archive") {
      if (!allow("model_config.publish")) return;
      try {
        await service.archiveModelConfig(configId, actor, ip);
        redirectWith(response, target, { ok: "配置已归档，全部推送已撤销" });
      } catch (error) {
        redirectWith(response, target, { error: errorMessage(error) });
      }
      return;
    }
    if (action === "rollback") {
      if (!allow("model_config.publish")) return;
      try {
        const config = await service.rollbackModelConfig(configId, form.get("revision"), actor, ip);
        redirectWith(response, target, { ok: `已回滚并发布 revision ${config.revision}` });
      } catch (error) {
        redirectWith(response, target, { error: errorMessage(error) });
      }
      return;
    }
    if (action === "secrets") {
      if (!allow("model_secret.write")) return;
      try {
        await service.setModelProviderSecret(
          configId,
          form.get("provider_id"),
          form.get("secret"),
          actor,
          ip,
        );
        redirectWith(response, target, { ok: "上游 Key 已保存" });
      } catch (error) {
        redirectWith(response, target, { error: errorMessage(error) });
      }
      return;
    }
    if (action === "assignments") {
      if (!allow("model_config.assign")) return;
      try {
        const { targetType, targetId } = parseAssignmentTarget(form.get("target"));
        await service.createModelAssignment(
          configId,
          { targetType, targetId, priority: form.get("priority") },
          actor,
          ip,
        );
        redirectWith(response, target, { ok: "配置已推送" });
      } catch (error) {
        redirectWith(response, target, { error: errorMessage(error) });
      }
      return;
    }
  }

  if (section === "model-config-assignments" && segments[3] === "revoke") {
    if (!allow("model_config.assign")) return;
    const configId = form.get("config_id") ?? "";
    const back = configId
      ? `/admin/model-configs?config=${encodeURIComponent(configId)}`
      : "/admin/model-configs";
    try {
      await service.revokeModelAssignment(segments[2], actor, ip);
      redirectWith(response, back, { ok: "推送已撤销" });
    } catch (error) {
      redirectWith(response, back, { error: errorMessage(error) });
    }
    return;
  }

  if (section === "clients" && segments.length === 4) {
    if (!allow("client.manage")) return;
    const deviceId = decodeURIComponent(segments[2] ?? "");
    const action = segments[3];
    try {
      if (action === "block") {
        await service.blockClient({ deviceId, reason: form.get("reason") }, actor, ip);
        redirectWith(response, "/admin/clients", { ok: "设备已禁用" });
      } else if (action === "unblock") {
        await service.unblockClient({ deviceId }, actor, ip);
        redirectWith(response, "/admin/clients", { ok: "设备已解禁" });
      } else if (action === "remove") {
        await service.removeClient({ deviceId, accountId: form.get("account_id") }, actor, ip);
        redirectWith(response, "/admin/clients", { ok: "设备记录已移除" });
      } else {
        sendErrorPage(response, 404, "操作不存在", "请从客户端页面重新操作。");
      }
    } catch (error) {
      redirectWith(response, "/admin/clients", { error: errorMessage(error) });
    }
    return;
  }

  if (section === "feedback" && segments.length === 4 && segments[3] === "status") {
    if (!allow("feedback.manage")) return;
    const target = `/admin/feedback/${encodeURIComponent(segments[2] ?? "")}`;
    try {
      await service.updateFeedbackStatus(segments[2], form.get("status"), actor, ip);
      redirectWith(response, target, { ok: "反馈状态已更新" });
    } catch (error) {
      redirectWith(response, target, { error: errorMessage(error) });
    }
    return;
  }

  if (section === "plugin-marketplace") {
    if (segments[2] === "manifest") {
      if (!allow("plugin_marketplace.manage")) return;
      try {
        await service.savePluginMarketplaceManifest(form.get("manifest_json"), actor, ip);
        redirectWith(response, "/admin/plugin-marketplace", { ok: "市场目录已保存" });
      } catch (error) {
        redirectWith(response, "/admin/plugin-marketplace", { error: errorMessage(error) });
      }
      return;
    }
    if (segments[2] === "plugin-save") {
      if (!allow("plugin_marketplace.manage")) return;
      try {
        await service.upsertPluginMarketplaceEntry(
          {
            name: form.get("name"),
            version: form.get("version"),
            displayName: form.get("display_name"),
            category: form.get("category"),
            description: form.get("description"),
            author: form.get("author"),
            homepage: form.get("homepage"),
            icon: form.get("icon"),
            sourceUrl: form.get("source_url"),
            sha256: form.get("sha256"),
            examplePrompts: form.get("example_prompts"),
          },
          actor,
          ip,
        );
        redirectWith(response, "/admin/plugin-marketplace", {
          ok: "插件条目已保存到草稿",
        });
      } catch (error) {
        redirectWith(response, "/admin/plugin-marketplace", { error: errorMessage(error) });
      }
      return;
    }
    if (segments[2] === "plugin-delete") {
      if (!allow("plugin_marketplace.manage")) return;
      try {
        await service.deletePluginMarketplaceEntry(form.get("name"), actor, ip);
        redirectWith(response, "/admin/plugin-marketplace", {
          ok: "插件已从草稿目录移除",
        });
      } catch (error) {
        redirectWith(response, "/admin/plugin-marketplace", { error: errorMessage(error) });
      }
      return;
    }
    if (segments[2] === "publish") {
      if (!allow("plugin_marketplace.manage")) return;
      try {
        const overview = await service.publishPluginMarketplaceDraft(actor, ip);
        redirectWith(response, "/admin/plugin-marketplace", {
          ok: `已发布目录 r${overview.revision}`,
        });
      } catch (error) {
        redirectWith(response, "/admin/plugin-marketplace", { error: errorMessage(error) });
      }
      return;
    }
    if (segments[2] === "discard") {
      if (!allow("plugin_marketplace.manage")) return;
      try {
        await service.discardPluginMarketplaceDraft(actor, ip);
        redirectWith(response, "/admin/plugin-marketplace", { ok: "草稿已丢弃" });
      } catch (error) {
        redirectWith(response, "/admin/plugin-marketplace", { error: errorMessage(error) });
      }
      return;
    }
    if (segments[2] === "asset-delete") {
      if (!allow("plugin_marketplace.manage")) return;
      try {
        await service.deletePluginMarketplaceAsset(form.get("path"), actor, ip);
        redirectWith(response, "/admin/plugin-marketplace", { ok: "资源已删除" });
      } catch (error) {
        redirectWith(response, "/admin/plugin-marketplace", { error: errorMessage(error) });
      }
      return;
    }
    if (segments[2] === "package-delete") {
      if (!allow("plugin_marketplace.manage")) return;
      try {
        await service.deletePluginPackage(form.get("id"), actor, ip);
        redirectWith(response, "/admin/plugin-marketplace", { ok: "插件包已删除" });
      } catch (error) {
        redirectWith(response, "/admin/plugin-marketplace", { error: errorMessage(error) });
      }
      return;
    }
  }

  if (section === "client-packages" && segments[2] === "config") {
    if (!allow("client_packages.manage")) return;
    try {
      await service.setClientUpdateConfig(
        {
          latestVersion: form.get("latestVersion"),
          packageKey: form.get("packageKey"),
          downloadUrl: form.get("downloadUrl"),
          platformPackageKeys: Object.fromEntries(
            CLIENT_UPDATE_PLATFORM_SUFFIXES.map((suffix) => [
              suffix,
              form.get(`packageKey_${suffix}`),
            ]),
          ),
          platformDownloadUrls: Object.fromEntries(
            CLIENT_UPDATE_PLATFORM_SUFFIXES.map((suffix) => [
              suffix,
              form.get(`downloadUrl_${suffix}`),
            ]),
          ),
          releaseName: form.get("releaseName"),
          releaseNotes: form.get("releaseNotes"),
          releaseDate: form.get("releaseDate"),
          autoUpdatePackageKeys: Object.fromEntries(
            CLIENT_UPDATE_PLATFORM_SUFFIXES.map((suffix) => [
              suffix,
              form.get(`autoUpdatePackageKey_${suffix}`),
            ]),
          ),
        },
        actor,
        ip,
      );
      redirectWith(response, "/admin/client-packages", { ok: "客户端更新配置已保存" });
    } catch (error) {
      redirectWith(response, "/admin/client-packages", { error: errorMessage(error) });
    }
    return;
  }

  if (section === "client-packages" && segments[2] === "package-delete") {
    if (!allow("client_packages.manage")) return;
    try {
      await service.deleteClientPackage(form.get("objectKey"), actor, ip);
      redirectWith(response, "/admin/client-packages", { ok: "安装包已删除" });
    } catch (error) {
      redirectWith(response, "/admin/client-packages", { error: errorMessage(error) });
    }
    return;
  }

  if (section === "settings" && segments[2] === "links") {
    if (!allow("gateway.manage")) return;
    try {
      await service.setDeploymentLinks(
        {
          docsUrl: form.get("docsUrl"),
          communityUrl: form.get("communityUrl"),
          feedbackUrl: form.get("feedbackUrl"),
          termsUrl: form.get("termsUrl"),
          privacyUrl: form.get("privacyUrl"),
        },
        actor,
        ip,
      );
      redirectWith(response, "/admin/settings", { ok: "部署链接已保存" });
    } catch (error) {
      redirectWith(response, "/admin/settings", { error: errorMessage(error) });
    }
    return;
  }

  if (section === "settings" && segments[2] === "notifications") {
    if (!allow("gateway.manage")) return;
    try {
      await service.setFeedbackNotification({ webhookUrl: form.get("webhook_url") }, actor, ip);
      redirectWith(response, "/admin/settings", { ok: "反馈通知已保存" });
    } catch (error) {
      redirectWith(response, "/admin/settings", { error: errorMessage(error) });
    }
    return;
  }

  if (section === "settings" && segments[2] === "clients") {
    if (!allow("gateway.manage")) return;
    try {
      await service.setClientPresence(
        { activeMinutes: form.get("active_minutes"), idleMinutes: form.get("idle_minutes") },
        actor,
        ip,
      );
      redirectWith(response, "/admin/settings", { ok: "客户端在线判定已保存" });
    } catch (error) {
      redirectWith(response, "/admin/settings", { error: errorMessage(error) });
    }
    return;
  }

  if (section === "settings" && segments[2] === "retention") {
    if (!allow("gateway.manage")) return;
    try {
      await service.setRetention({ audit: form.get("audit"), usage: form.get("usage") }, actor, ip);
      redirectWith(response, "/admin/settings", { ok: "保留策略已保存" });
    } catch (error) {
      redirectWith(response, "/admin/settings", { error: errorMessage(error) });
    }
    return;
  }

  sendErrorPage(response, 404, "操作不存在", "请从管理页面重新操作。");
}
