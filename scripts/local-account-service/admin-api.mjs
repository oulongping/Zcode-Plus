/** 管理端 JSON API。 */
import { AccountNotFoundError } from "./errors.mjs";
import {
  ADMIN_SESSION_TTL_MS,
  buildClearSessionCookie,
  buildSessionCookie,
} from "./admin-auth.mjs";
import { hasPermission } from "./admin-store.mjs";
import { readAdminJson, sendAdminError, sendAdminJson, usageToCsv } from "./admin-http-utils.mjs";
import { handleAdminFeedbackMarketplaceApi } from "./admin-api-feedback-marketplace.mjs";
import { handleAdminClientPackagesApi } from "./admin-api-client-packages.mjs";
import { sendHtml } from "./http-utils.mjs";

function publicAdmin(auth) {
  return {
    id: auth.session.accountId,
    username: auth.session.account?.username ?? "",
    displayName: auth.session.account?.displayName ?? "",
    roles: auth.access.roles,
    permissions: auth.access.permissions,
    csrfToken: auth.session.csrfToken,
  };
}

function isSecure(request, context) {
  return context.secureCookies ?? Boolean(request.socket.encrypted);
}

function pickFilters(url) {
  const params = url.searchParams;
  return {
    from: params.get("from") ?? undefined,
    to: params.get("to") ?? undefined,
    accountId: params.get("account_id") ?? undefined,
    providerId: params.get("provider_id") ?? undefined,
    modelId: params.get("model_id") ?? undefined,
    source: params.get("source") ?? undefined,
  };
}

function methodNotAllowed(response) {
  sendAdminError(response, 405, "方法不允许", "method_not_allowed");
}

export async function handleAdminApi({ request, response, url, auth, context }) {
  const method = request.method ?? "GET";
  const segments = url.pathname.split("/").filter(Boolean).slice(2);

  if (segments[0] === "auth" && segments[1] === "login" && method === "POST") {
    let body;
    try {
      body = await readAdminJson(request);
    } catch {
      sendAdminError(response, 400, "请求体不是合法 JSON", "invalid_body");
      return;
    }
    const result = await context.adminAuth.login(request, body.username, body.password);
    if (!result.ok) {
      sendAdminError(response, 401, result.error, "login_failed");
      return;
    }
    const headers = {
      "set-cookie": buildSessionCookie(result.token, {
        secure: isSecure(request, context),
        maxAgeSeconds: Math.floor(ADMIN_SESSION_TTL_MS / 1000),
      }),
    };
    sendAdminJson(
      response,
      200,
      {
        ok: true,
        data: {
          admin: {
            id: result.account.id,
            username: result.account.username,
            displayName: result.account.displayName,
            roles: result.access.roles,
            permissions: result.access.permissions,
          },
          csrfToken: result.session.csrfToken,
        },
      },
      headers,
    );
    return;
  }

  if (!auth) {
    sendAdminError(response, 401, "未登录或会话已过期", "unauthorized");
    return;
  }

  if (segments[0] === "auth" && segments[1] === "logout" && method === "POST") {
    if (!context.adminAuth.verifyCsrf(auth.session, request.headers["x-csrf-token"])) {
      sendAdminError(response, 403, "CSRF 校验失败", "csrf_failed");
      return;
    }
    await context.adminAuth.logout(request);
    sendAdminJson(
      response,
      200,
      { ok: true, data: { loggedOut: true } },
      {
        "set-cookie": buildClearSessionCookie({ secure: isSecure(request, context) }),
      },
    );
    return;
  }

  if (
    method !== "GET" &&
    !context.adminAuth.verifyCsrf(auth.session, request.headers["x-csrf-token"])
  ) {
    sendAdminError(response, 403, "CSRF 校验失败", "csrf_failed");
    return;
  }

  const requirePermission = (permission) => {
    if (!hasPermission(auth.access, permission)) {
      sendAdminError(response, 403, "没有权限", "forbidden");
      return false;
    }
    return true;
  };

  try {
    if (
      await handleAdminClientPackagesApi({
        request,
        response,
        method,
        segments,
        context,
        auth,
        requirePermission,
      })
    ) {
      return;
    }

    if (
      await handleAdminFeedbackMarketplaceApi({
        request,
        response,
        url,
        method,
        segments,
        context,
        auth,
        requirePermission,
      })
    ) {
      return;
    }

    if (segments[0] === "me" && method === "GET") {
      sendAdminJson(response, 200, { ok: true, data: publicAdmin(auth) });
      return;
    }
    if (segments[0] === "dashboard" && method === "GET") {
      if (!requirePermission("admin.dashboard.read")) return;
      sendAdminJson(response, 200, { ok: true, data: await context.adminService.getDashboard() });
      return;
    }
    if (segments[0] === "permissions" && method === "GET") {
      if (!requirePermission("role.read")) return;
      const { permissions } = await context.adminService.listRoles();
      sendAdminJson(response, 200, { ok: true, data: { permissions } });
      return;
    }

    if (segments[0] === "users") {
      if (segments.length === 1 && method === "GET") {
        if (!requirePermission("user.read")) return;
        const data = await context.adminService.listUsers({
          search: url.searchParams.get("search") ?? "",
          limit: url.searchParams.get("limit"),
          offset: url.searchParams.get("offset"),
        });
        sendAdminJson(response, 200, { ok: true, data });
        return;
      }
      if (segments.length === 1 && method === "POST") {
        if (!requirePermission("user.create")) return;
        const body = await readAdminJson(request);
        if (
          Array.isArray(body.roleIds) &&
          body.roleIds.length > 0 &&
          !requirePermission("user.role.assign")
        ) {
          return;
        }
        const user = await context.adminService.createUser(
          {
            username: body.username,
            displayName: body.displayName,
            email: body.email,
            password: body.password,
            roleIds: body.roleIds,
          },
          auth.session.account,
          auth.session.ip,
        );
        sendAdminJson(response, 201, { ok: true, data: { user } });
        return;
      }
      const userId = segments[1];
      if (segments.length === 2 && method === "GET") {
        if (!requirePermission("user.read")) return;
        const detail = await context.adminService.getUserDetail(userId);
        if (!detail) {
          sendAdminError(response, 404, "用户不存在", "not_found");
          return;
        }
        sendAdminJson(response, 200, { ok: true, data: detail });
        return;
      }
      if (segments.length === 2 && method === "PATCH") {
        if (!requirePermission("user.update")) return;
        const body = await readAdminJson(request);
        if (Array.isArray(body.roleIds) && !requirePermission("user.role.assign")) return;
        const user = await context.adminService.updateUser(
          userId,
          { displayName: body.displayName, email: body.email, roleIds: body.roleIds },
          auth.session.account,
          auth.session.ip,
        );
        sendAdminJson(response, 200, { ok: true, data: { user } });
        return;
      }
      const action = segments[2];
      if (segments.length === 3 && segments[2] === "quotas" && method === "PUT") {
        if (!requirePermission("gateway.manage")) return;
        const body = await readAdminJson(request);
        const quota = await context.adminService.setAccountQuota(
          userId,
          {
            rpmLimit: body.rpmLimit,
            dailyTokenLimit: body.dailyTokenLimit,
            periodTokenLimit: body.periodTokenLimit,
            creditLimit: body.creditLimit,
            period: body.period,
          },
          auth.session.account,
          auth.session.ip,
        );
        sendAdminJson(response, 200, { ok: true, data: { quota } });
        return;
      }
      if (segments.length === 3 && method === "POST") {
        const body = await readAdminJson(request);
        if (action === "reset-password") {
          if (!requirePermission("user.reset_password")) return;
          await context.adminService.resetUserPassword(
            userId,
            body.password,
            auth.session.account,
            auth.session.ip,
          );
          sendAdminJson(response, 200, { ok: true, data: { reset: true } });
          return;
        }
        if (action === "disable" || action === "enable") {
          if (!requirePermission("user.disable")) return;
          const user = await context.adminService.setUserDisabled(
            userId,
            action === "disable",
            auth.session.account,
            auth.session.ip,
          );
          sendAdminJson(response, 200, { ok: true, data: { user } });
          return;
        }
        if (action === "revoke-sessions" || action === "revoke-gateway-tokens") {
          if (!requirePermission("session.revoke")) return;
          if (action === "revoke-sessions") {
            await context.adminService.revokeUserSessions(
              userId,
              auth.session.account,
              auth.session.ip,
            );
            sendAdminJson(response, 200, { ok: true, data: { revoked: true } });
          } else {
            const count = await context.adminService.revokeUserGatewayTokens(
              userId,
              auth.session.account,
              auth.session.ip,
            );
            sendAdminJson(response, 200, { ok: true, data: { revoked: count } });
          }
          return;
        }
      }
      if (segments.length === 3 && action === "effective-model-config" && method === "GET") {
        if (!requirePermission("model_config.read")) return;
        const effective = await context.adminService.getUserEffectiveConfig(userId);
        if (!effective) {
          sendAdminError(response, 404, "用户不存在", "not_found");
          return;
        }
        sendAdminJson(response, 200, { ok: true, data: effective });
        return;
      }
    }

    if (segments[0] === "roles") {
      if (segments.length === 1 && method === "GET") {
        if (!requirePermission("role.read")) return;
        sendAdminJson(response, 200, { ok: true, data: await context.adminService.listRoles() });
        return;
      }
      if (segments.length === 1 && method === "POST") {
        if (!requirePermission("role.write")) return;
        const body = await readAdminJson(request);
        const role = await context.adminService.createRole(
          { roleKey: body.roleKey, name: body.name, description: body.description },
          auth.session.account,
          auth.session.ip,
        );
        sendAdminJson(response, 201, { ok: true, data: { role } });
        return;
      }
      const roleId = segments[1];
      if (segments.length === 2 && method === "PATCH") {
        if (!requirePermission("role.write")) return;
        const body = await readAdminJson(request);
        const role = await context.adminService.updateRole(
          roleId,
          { name: body.name, description: body.description },
          auth.session.account,
          auth.session.ip,
        );
        sendAdminJson(response, 200, { ok: true, data: { role } });
        return;
      }
      if (segments.length === 2 && method === "DELETE") {
        if (!requirePermission("role.write")) return;
        const deleted = await context.adminService.deleteRole(
          roleId,
          auth.session.account,
          auth.session.ip,
        );
        sendAdminJson(response, 200, { ok: true, data: { deleted } });
        return;
      }
      if (segments.length === 3 && segments[2] === "permissions" && method === "PUT") {
        if (!requirePermission("role.write")) return;
        const body = await readAdminJson(request);
        const role = await context.adminService.setRolePermissions(
          roleId,
          body.permissionKeys,
          auth.session.account,
          auth.session.ip,
        );
        sendAdminJson(response, 200, { ok: true, data: { role } });
        return;
      }
      if (segments.length === 3 && segments[2] === "quotas" && method === "PUT") {
        if (!requirePermission("gateway.manage")) return;
        const body = await readAdminJson(request);
        const role = await context.adminService.setRoleQuotas(
          roleId,
          { rpmLimit: body.rpmLimit, dailyTokenLimit: body.dailyTokenLimit },
          auth.session.account,
          auth.session.ip,
        );
        sendAdminJson(response, 200, { ok: true, data: { role } });
        return;
      }
    }

    if (segments[0] === "organizations") {
      if (segments.length === 1 && method === "GET") {
        if (!requirePermission("organization.read")) return;
        sendAdminJson(response, 200, {
          ok: true,
          data: { organizations: await context.adminService.listOrganizations() },
        });
        return;
      }
      if (segments.length === 1 && method === "POST") {
        if (!requirePermission("organization.write")) return;
        const body = await readAdminJson(request);
        const organization = await context.adminService.createOrganization(
          { name: body.name, description: body.description, parentId: body.parentId },
          auth.session.account,
          auth.session.ip,
        );
        sendAdminJson(response, 201, { ok: true, data: { organization } });
        return;
      }
      const organizationId = segments[1];
      if (segments.length === 2 && method === "GET") {
        if (!requirePermission("organization.read")) return;
        const organization = await context.adminService.getOrganizationDetail(organizationId);
        if (!organization) {
          sendAdminError(response, 404, "组织不存在", "not_found");
          return;
        }
        sendAdminJson(response, 200, { ok: true, data: { organization } });
        return;
      }
      if (segments.length === 2 && method === "PATCH") {
        if (!requirePermission("organization.write")) return;
        const body = await readAdminJson(request);
        const organization = await context.adminService.updateOrganization(
          organizationId,
          { name: body.name, description: body.description, parentId: body.parentId },
          auth.session.account,
          auth.session.ip,
        );
        sendAdminJson(response, 200, { ok: true, data: { organization } });
        return;
      }
      if (segments.length === 2 && method === "DELETE") {
        if (!requirePermission("organization.write")) return;
        const deleted = await context.adminService.deleteOrganization(
          organizationId,
          auth.session.account,
          auth.session.ip,
        );
        sendAdminJson(response, 200, { ok: true, data: { deleted } });
        return;
      }
      if (segments.length === 3 && segments[2] === "members" && method === "PUT") {
        if (!requirePermission("organization.write")) return;
        const body = await readAdminJson(request);
        const organization = await context.adminService.setOrganizationMembers(
          organizationId,
          body.members,
          auth.session.account,
          auth.session.ip,
        );
        sendAdminJson(response, 200, { ok: true, data: { organization } });
        return;
      }
      if (segments.length === 3 && segments[2] === "quotas" && method === "PUT") {
        if (!requirePermission("gateway.manage")) return;
        const body = await readAdminJson(request);
        const quota = await context.adminService.setOrganizationQuota(
          organizationId,
          {
            rpmLimit: body.rpmLimit,
            dailyTokenLimit: body.dailyTokenLimit,
            periodTokenLimit: body.periodTokenLimit,
            creditLimit: body.creditLimit,
            period: body.period,
          },
          auth.session.account,
          auth.session.ip,
        );
        sendAdminJson(response, 200, { ok: true, data: { quota } });
        return;
      }
    }

    if (segments[0] === "model-configs") {
      if (segments.length === 1 && method === "GET") {
        if (!requirePermission("model_config.read")) return;
        sendAdminJson(response, 200, {
          ok: true,
          data: { configs: await context.adminService.listModelConfigs() },
        });
        return;
      }
      if (segments.length === 1 && method === "POST") {
        if (!requirePermission("model_config.write")) return;
        const body = await readAdminJson(request);
        const config = await context.adminService.createModelConfig(
          { name: body.name, config: body.config },
          auth.session.account,
          auth.session.ip,
        );
        sendAdminJson(response, 201, { ok: true, data: { config } });
        return;
      }
      const configId = segments[1];
      if (segments.length === 2 && method === "GET") {
        if (!requirePermission("model_config.read")) return;
        const detail = await context.adminService.getModelConfigDetail(configId);
        if (!detail) {
          sendAdminError(response, 404, "模型配置不存在", "not_found");
          return;
        }
        sendAdminJson(response, 200, { ok: true, data: detail });
        return;
      }
      if (segments.length === 2 && method === "PATCH") {
        if (!requirePermission("model_config.write")) return;
        const body = await readAdminJson(request);
        const config = await context.adminService.updateModelConfig(
          configId,
          { name: body.name, config: body.config },
          auth.session.account,
          auth.session.ip,
        );
        sendAdminJson(response, 200, { ok: true, data: { config } });
        return;
      }
      if (segments.length === 3 && method === "POST") {
        const action = segments[2];
        if (action === "publish" || action === "archive" || action === "rollback") {
          if (!requirePermission("model_config.publish")) return;
          const body = await readAdminJson(request);
          if (action === "publish") {
            sendAdminJson(response, 200, {
              ok: true,
              data: {
                config: await context.adminService.publishModelConfig(
                  configId,
                  auth.session.account,
                  auth.session.ip,
                ),
              },
            });
          } else if (action === "archive") {
            await context.adminService.archiveModelConfig(
              configId,
              auth.session.account,
              auth.session.ip,
            );
            sendAdminJson(response, 200, { ok: true, data: { archived: true } });
          } else {
            sendAdminJson(response, 200, {
              ok: true,
              data: {
                config: await context.adminService.rollbackModelConfig(
                  configId,
                  body.revision,
                  auth.session.account,
                  auth.session.ip,
                ),
              },
            });
          }
          return;
        }
      }
      if (segments.length === 3 && segments[2] === "revisions" && method === "GET") {
        if (!requirePermission("model_config.read")) return;
        const detail = await context.adminService.getModelConfigDetail(configId);
        if (!detail) {
          sendAdminError(response, 404, "模型配置不存在", "not_found");
          return;
        }
        sendAdminJson(response, 200, { ok: true, data: { revisions: detail.revisions } });
        return;
      }
      if (segments.length === 3 && segments[2] === "assignments") {
        if (method === "GET") {
          if (!requirePermission("model_config.read")) return;
          const detail = await context.adminService.getModelConfigDetail(configId);
          if (!detail) {
            sendAdminError(response, 404, "模型配置不存在", "not_found");
            return;
          }
          sendAdminJson(response, 200, { ok: true, data: { assignments: detail.assignments } });
          return;
        }
        if (method === "POST") {
          if (!requirePermission("model_config.assign")) return;
          const body = await readAdminJson(request);
          const assignment = await context.adminService.createModelAssignment(
            configId,
            {
              targetType: body.targetType,
              targetId: body.targetId,
              priority: body.priority,
            },
            auth.session.account,
            auth.session.ip,
          );
          sendAdminJson(response, 201, { ok: true, data: { assignment } });
          return;
        }
      }
      if (segments.length === 4 && segments[2] === "secrets" && method === "PUT" && segments[3]) {
        if (!requirePermission("model_secret.write")) return;
        const body = await readAdminJson(request);
        const secret = await context.adminService.setModelProviderSecret(
          configId,
          segments[3],
          body.secret,
          auth.session.account,
          auth.session.ip,
        );
        sendAdminJson(response, 200, { ok: true, data: { secret } });
        return;
      }
    }

    if (
      segments[0] === "model-config-assignments" &&
      segments[2] === "revoke" &&
      method === "POST"
    ) {
      if (!requirePermission("model_config.assign")) return;
      const revoked = await context.adminService.revokeModelAssignment(
        segments[1],
        auth.session.account,
        auth.session.ip,
      );
      sendAdminJson(response, 200, { ok: true, data: { revoked } });
      return;
    }

    if (segments[0] === "usage" && method === "GET") {
      if (!requirePermission("usage.read_all")) return;
      const filters = pickFilters(url);
      if (segments[1] === "export") {
        const rows = await context.adminService.exportUsage(filters);
        const csv = usageToCsv(rows);
        sendHtml(response, 200, csv, {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="zcode-usage-${Date.now()}.csv"`,
        });
        return;
      }
      const report = await context.adminService.getUsageReport(filters);
      if (segments[1] === "summary") {
        sendAdminJson(response, 200, { ok: true, data: report.summary });
      } else if (segments[1] === "daily") {
        sendAdminJson(response, 200, { ok: true, data: { daily: report.daily } });
      } else if (segments[1] === "users") {
        sendAdminJson(response, 200, { ok: true, data: { users: report.users } });
      } else if (segments[1] === "models") {
        sendAdminJson(response, 200, { ok: true, data: { models: report.models } });
      } else {
        sendAdminJson(response, 200, { ok: true, data: report });
      }
      return;
    }

    if (segments[0] === "clients") {
      if (segments.length === 1 && method === "GET") {
        if (!requirePermission("client.read")) return;
        const data = await context.adminService.getClients({
          status: url.searchParams.get("status") ?? "",
          accountId: url.searchParams.get("account_id") ?? "",
          search: url.searchParams.get("search") ?? "",
          page: url.searchParams.get("page"),
          pageSize: url.searchParams.get("page_size"),
        });
        sendAdminJson(response, 200, { ok: true, data });
        return;
      }
      if (
        segments.length === 3 &&
        ["block", "unblock", "remove"].includes(segments[2]) &&
        method === "POST"
      ) {
        if (!requirePermission("client.manage")) return;
        const body = await readAdminJson(request);
        const deviceId = decodeURIComponent(segments[1] ?? "");
        const actor = auth.session.account;
        const ip = auth.session.ip;
        if (segments[2] === "block") {
          const result = await context.adminService.blockClient(
            { deviceId, reason: body.reason },
            actor,
            ip,
          );
          sendAdminJson(response, 200, { ok: true, data: result });
        } else if (segments[2] === "unblock") {
          const result = await context.adminService.unblockClient({ deviceId }, actor, ip);
          sendAdminJson(response, 200, { ok: true, data: result });
        } else {
          const result = await context.adminService.removeClient(
            { deviceId, accountId: body.accountId },
            actor,
            ip,
          );
          sendAdminJson(response, 200, { ok: true, data: result });
        }
        return;
      }
    }

    if (segments[0] === "audit" && method === "GET") {
      if (!requirePermission("audit.read")) return;
      const logs = await context.adminService.listAudit({
        limit: url.searchParams.get("limit"),
        offset: url.searchParams.get("offset"),
      });
      sendAdminJson(response, 200, { ok: true, data: { logs } });
      return;
    }

    if (segments[0] === "settings" && segments[1] === "links") {
      if (method === "GET") {
        if (!requirePermission("admin.dashboard.read")) return;
        sendAdminJson(response, 200, {
          ok: true,
          data: { deploymentLinks: await context.adminService.getDeploymentLinks() },
        });
        return;
      }
      if (method === "PUT") {
        if (!requirePermission("gateway.manage")) return;
        const body = await readAdminJson(request);
        const deploymentLinks = await context.adminService.setDeploymentLinks(
          {
            docsUrl: body.docsUrl,
            communityUrl: body.communityUrl,
            feedbackUrl: body.feedbackUrl,
            termsUrl: body.termsUrl,
            privacyUrl: body.privacyUrl,
          },
          auth.session.account,
          auth.session.ip,
        );
        sendAdminJson(response, 200, { ok: true, data: { deploymentLinks } });
        return;
      }
    }

    if (segments[0] === "settings" && segments[1] === "notifications") {
      if (method === "GET") {
        if (!requirePermission("admin.dashboard.read")) return;
        sendAdminJson(response, 200, {
          ok: true,
          data: { feedbackNotification: await context.adminService.getFeedbackNotification() },
        });
        return;
      }
      if (method === "PUT") {
        if (!requirePermission("gateway.manage")) return;
        const body = await readAdminJson(request);
        const feedbackNotification = await context.adminService.setFeedbackNotification(
          { webhookUrl: body.webhookUrl },
          auth.session.account,
          auth.session.ip,
        );
        sendAdminJson(response, 200, { ok: true, data: { feedbackNotification } });
        return;
      }
    }

    if (segments[0] === "settings" && segments[1] === "clients") {
      if (method === "GET") {
        if (!requirePermission("admin.dashboard.read")) return;
        sendAdminJson(response, 200, {
          ok: true,
          data: { clientPresence: await context.adminService.getClientPresence() },
        });
        return;
      }
      if (method === "PUT") {
        if (!requirePermission("gateway.manage")) return;
        const body = await readAdminJson(request);
        const clientPresence = await context.adminService.setClientPresence(
          { activeMinutes: body.activeMinutes, idleMinutes: body.idleMinutes },
          auth.session.account,
          auth.session.ip,
        );
        sendAdminJson(response, 200, { ok: true, data: { clientPresence } });
        return;
      }
    }

    if (segments[0] === "settings" && segments[1] === "retention") {
      if (method === "GET") {
        if (!requirePermission("admin.dashboard.read")) return;
        sendAdminJson(response, 200, {
          ok: true,
          data: { retention: await context.adminService.getRetention() },
        });
        return;
      }
      if (method === "PUT") {
        if (!requirePermission("gateway.manage")) return;
        const body = await readAdminJson(request);
        const retention = await context.adminService.setRetention(
          { audit: body.audit, usage: body.usage },
          auth.session.account,
          auth.session.ip,
        );
        sendAdminJson(response, 200, { ok: true, data: { retention } });
        return;
      }
    }

    if (
      [
        "users",
        "roles",
        "organizations",
        "model-configs",
        "clients",
        "feedback",
        "plugin-marketplace",
        "client-packages",
      ].includes(segments[0])
    ) {
      methodNotAllowed(response);
      return;
    }
    sendAdminError(response, 404, "接口不存在", "not_found");
  } catch (error) {
    if (error instanceof AccountNotFoundError || error?.code === "ACCOUNT_NOT_FOUND") {
      sendAdminError(response, 404, "用户不存在", "not_found");
      return;
    }
    if (error?.code === "23505") {
      sendAdminError(response, 409, "名称、标识或目标已存在", "conflict");
      return;
    }
    if (
      error?.code === "PLUGIN_PACKAGE_INVALID" ||
      error?.code === "PLUGIN_MARKETPLACE_CONFLICT" ||
      error?.code === "PLUGIN_MARKETPLACE_PUBLISH_INVALID"
    ) {
      sendAdminError(
        response,
        422,
        error instanceof Error ? error.message : String(error),
        error.code,
        error.details ?? null,
      );
      return;
    }
    sendAdminError(response, 400, error instanceof Error ? error.message : String(error));
  }
}
