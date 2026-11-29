/** 管理端客户端安装包 API：列表、上传与删除，对象落在 MinIO client-packages/。 */
import { readAdminJson, readAdminRaw, sendAdminJson } from "./admin-http-utils.mjs";
import { buildClientPackageUrl } from "./client-packages.mjs";
import { CLIENT_PACKAGE_MAX_BYTES } from "./admin-client-packages-service.mjs";

export async function handleAdminClientPackagesApi({
  request,
  response,
  method,
  segments,
  context,
  auth,
  requirePermission,
}) {
  if (segments[0] !== "client-packages") {
    return false;
  }

  const service = context.adminService;
  const origin = typeof context.publicOrigin === "function" ? context.publicOrigin() : "";
  const withUrl = (item) => ({ ...item, url: buildClientPackageUrl(origin, item.objectKey) });

  if (segments.length === 2 && segments[1] === "config") {
    if (method === "GET") {
      if (!requirePermission("client_packages.read")) return true;
      sendAdminJson(response, 200, {
        ok: true,
        data: { config: await service.getClientUpdateConfig() },
      });
      return true;
    }
    if (method === "PUT") {
      if (!requirePermission("client_packages.manage")) return true;
      const body = await readAdminJson(request);
      const config = await service.setClientUpdateConfig(
        body,
        auth.session.account,
        auth.session.ip,
      );
      sendAdminJson(response, 200, { ok: true, data: { config } });
      return true;
    }
  }

  if (segments.length === 1 && method === "GET") {
    if (!requirePermission("client_packages.read")) return true;
    sendAdminJson(response, 200, {
      ok: true,
      data: { packages: (await service.listClientPackages()).map(withUrl) },
    });
    return true;
  }

  if (segments.length === 1 && method === "PUT") {
    if (!requirePermission("client_packages.manage")) return true;
    const content = await readAdminRaw(request, { maxBytes: CLIENT_PACKAGE_MAX_BYTES });
    const packageRecord = await service.saveClientPackage(
      {
        objectKey: decodeURIComponent(String(request.headers["x-object-key"] ?? "")),
        fileName: decodeURIComponent(String(request.headers["x-file-name"] ?? "")),
        contentType: String(request.headers["content-type"] ?? "application/octet-stream"),
        content,
      },
      auth.session.account,
      auth.session.ip,
    );
    sendAdminJson(response, 201, { ok: true, data: { package: withUrl(packageRecord) } });
    return true;
  }

  if (segments.length === 2 && method === "DELETE") {
    if (!requirePermission("client_packages.manage")) return true;
    const result = await service.deleteClientPackage(
      decodeURIComponent(segments[1] ?? ""),
      auth.session.account,
      auth.session.ip,
    );
    sendAdminJson(response, 200, { ok: true, data: result });
    return true;
  }

  return false;
}
