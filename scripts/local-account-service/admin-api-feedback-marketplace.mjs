/** 管理端反馈与内部插件市场的 JSON API。 */
import { readAdminJson, readAdminRaw, sendAdminError, sendAdminJson } from "./admin-http-utils.mjs";
import { buildPluginPackageUrl } from "./plugin-packages.mjs";

function readAssetPath(segments) {
  return segments
    .slice(2)
    .map((segment) => decodeURIComponent(segment))
    .join("/");
}

export async function handleAdminFeedbackMarketplaceApi({
  request,
  response,
  url,
  method,
  segments,
  context,
  auth,
  requirePermission,
}) {
  const service = context.adminService;
  const actor = auth.session.account;
  const ip = auth.session.ip;

  if (segments[0] === "feedback") {
    if (segments.length === 1 && method === "GET") {
      if (!requirePermission("feedback.read")) return true;
      const data = await service.listFeedback({
        status: url.searchParams.get("status") ?? "",
        kind: url.searchParams.get("kind") ?? "",
        search: url.searchParams.get("search") ?? "",
        page: url.searchParams.get("page"),
        pageSize: url.searchParams.get("page_size"),
      });
      sendAdminJson(response, 200, { ok: true, data });
      return true;
    }
    if (segments.length === 2 && method === "GET") {
      if (!requirePermission("feedback.read")) return true;
      const item = await service.getFeedbackDetail(segments[1]);
      if (!item) {
        sendAdminError(response, 404, "反馈不存在", "not_found");
        return true;
      }
      sendAdminJson(response, 200, { ok: true, data: { feedback: item } });
      return true;
    }
    if (segments.length === 3 && segments[2] === "status" && method === "POST") {
      if (!requirePermission("feedback.manage")) return true;
      const body = await readAdminJson(request);
      const feedback = await service.updateFeedbackStatus(segments[1], body.status, actor, ip);
      sendAdminJson(response, 200, { ok: true, data: { feedback } });
      return true;
    }
  }

  if (segments[0] === "plugin-marketplace") {
    if (segments.length === 1 && method === "GET") {
      if (!requirePermission("plugin_marketplace.read")) return true;
      sendAdminJson(response, 200, {
        ok: true,
        data: await service.getPluginMarketplaceOverview(),
      });
      return true;
    }
    if (segments.length === 2 && segments[1] === "manifest" && method === "PUT") {
      if (!requirePermission("plugin_marketplace.manage")) return true;
      const body = await readAdminJson(request);
      const text =
        typeof body.manifest === "string"
          ? body.manifest
          : body.manifest && typeof body.manifest === "object"
            ? JSON.stringify(body.manifest)
            : "";
      const overview = await service.savePluginMarketplaceManifest(text, actor, ip);
      sendAdminJson(response, 200, { ok: true, data: overview });
      return true;
    }
    if (segments.length === 2 && segments[1] === "draft" && method === "PUT") {
      if (!requirePermission("plugin_marketplace.manage")) return true;
      const body = await readAdminJson(request);
      const text =
        typeof body.manifest === "string"
          ? body.manifest
          : body.manifest && typeof body.manifest === "object"
            ? JSON.stringify(body.manifest)
            : "";
      const overview = await service.savePluginMarketplaceDraftManifest(text, actor, ip);
      sendAdminJson(response, 200, { ok: true, data: overview });
      return true;
    }
    if (segments.length === 2 && segments[1] === "plugins" && method === "POST") {
      if (!requirePermission("plugin_marketplace.manage")) return true;
      const body = await readAdminJson(request);
      const overview = await service.upsertPluginMarketplaceEntry(body, actor, ip);
      sendAdminJson(response, 200, { ok: true, data: overview });
      return true;
    }
    if (segments.length === 3 && segments[1] === "plugins" && method === "DELETE") {
      if (!requirePermission("plugin_marketplace.manage")) return true;
      const overview = await service.deletePluginMarketplaceEntry(
        decodeURIComponent(segments[2]),
        actor,
        ip,
      );
      sendAdminJson(response, 200, { ok: true, data: overview });
      return true;
    }
    if (segments.length === 2 && segments[1] === "publish" && method === "POST") {
      if (!requirePermission("plugin_marketplace.manage")) return true;
      const overview = await service.publishPluginMarketplaceDraft(actor, ip);
      sendAdminJson(response, 200, { ok: true, data: overview });
      return true;
    }
    if (segments.length === 2 && segments[1] === "discard" && method === "POST") {
      if (!requirePermission("plugin_marketplace.manage")) return true;
      const overview = await service.discardPluginMarketplaceDraft(actor, ip);
      sendAdminJson(response, 200, { ok: true, data: overview });
      return true;
    }
    if (segments.length === 2 && segments[1] === "import" && method === "POST") {
      if (!requirePermission("plugin_marketplace.manage")) return true;
      const origin = typeof context.publicOrigin === "function" ? context.publicOrigin() : "";
      const content = await readAdminRaw(request, { maxBytes: 50 * 1024 * 1024 });
      const objectKey = decodeURIComponent(String(request.headers["x-object-key"] ?? ""));
      const fileName = decodeURIComponent(String(request.headers["x-file-name"] ?? ""));
      const category = decodeURIComponent(String(request.headers["x-plugin-category"] ?? ""));
      const result = await service.importPluginPackage(
        {
          objectKey,
          fileName,
          category,
          contentType: String(request.headers["content-type"] ?? "application/zip"),
          content,
          origin,
        },
        actor,
        ip,
      );
      sendAdminJson(response, 201, {
        ok: true,
        data: {
          ...result,
          package: {
            ...result.package,
            url: buildPluginPackageUrl(origin, result.package.objectKey),
          },
        },
      });
      return true;
    }
    if (segments[1] === "packages") {
      const origin = typeof context.publicOrigin === "function" ? context.publicOrigin() : "";
      if (segments.length === 2 && method === "GET") {
        if (!requirePermission("plugin_marketplace.read")) return true;
        const packages = (await service.listPluginPackages()).map((item) => ({
          ...item,
          url: buildPluginPackageUrl(origin, item.objectKey),
        }));
        sendAdminJson(response, 200, { ok: true, data: { packages } });
        return true;
      }
      if (!requirePermission("plugin_marketplace.manage")) return true;
      if (segments.length === 2 && method === "PUT") {
        const content = await readAdminRaw(request, { maxBytes: 50 * 1024 * 1024 });
        const objectKey = decodeURIComponent(String(request.headers["x-object-key"] ?? ""));
        const fileName = decodeURIComponent(String(request.headers["x-file-name"] ?? ""));
        const packageRecord = await service.savePluginPackage(
          {
            objectKey,
            fileName,
            contentType: String(request.headers["content-type"] ?? "application/zip"),
            content,
          },
          actor,
          ip,
        );
        sendAdminJson(response, 201, {
          ok: true,
          data: {
            package: {
              ...packageRecord,
              url: buildPluginPackageUrl(origin, packageRecord.objectKey),
            },
          },
        });
        return true;
      }
      if (segments.length === 4 && segments[3] === "validate" && method === "POST") {
        const packageRecord = await service.validatePluginPackageById(segments[2], actor, ip);
        sendAdminJson(response, 200, {
          ok: true,
          data: {
            package: {
              ...packageRecord,
              url: buildPluginPackageUrl(origin, packageRecord.objectKey),
            },
          },
        });
        return true;
      }
      if (segments.length === 3 && method === "DELETE") {
        const result = await service.deletePluginPackage(segments[2], actor, ip);
        sendAdminJson(response, 200, { ok: true, data: result });
        return true;
      }
    }
    if (segments[1] === "assets" && segments.length >= 3) {
      if (!requirePermission("plugin_marketplace.manage")) return true;
      const assetPath = readAssetPath(segments);
      if (method === "PUT") {
        const content = await readAdminRaw(request);
        const asset = await service.savePluginMarketplaceAsset(
          { path: assetPath, content },
          actor,
          ip,
        );
        sendAdminJson(response, 201, { ok: true, data: { asset } });
        return true;
      }
      if (method === "DELETE") {
        const result = await service.deletePluginMarketplaceAsset(assetPath, actor, ip);
        sendAdminJson(response, 200, { ok: true, data: result });
        return true;
      }
    }
  }

  return false;
}
