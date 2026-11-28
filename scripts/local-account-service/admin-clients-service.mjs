/**
 * 管理端「客户端」业务：在线列表、设备移除/封禁与在线判定设置。
 * 从 admin-service 拆出，避免后者继续膨胀；审计写入由调用方注入。
 */
function requireText(value, label, maxLength) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new Error(`缺少${label}`);
  if (text.length > maxLength) throw new Error(`${label}不能超过 ${maxLength} 个字符`);
  return text;
}

export function createAdminClientOperations({ clientStore, audit }) {
  return {
    async getClients(filters = {}) {
      const pageSize = Math.min(Math.max(Math.trunc(Number(filters.pageSize)) || 20, 1), 100);
      const page = Math.max(Math.trunc(Number(filters.page)) || 1, 1);
      if (!clientStore) {
        return {
          devices: [],
          total: 0,
          page,
          pageSize,
          summary: { total: 0, active: 0, idle: 0, offline: 0, blocked: 0, newToday: 0 },
          activeMinutes: 5,
          idleMinutes: 30,
        };
      }
      const windows = await clientStore.getPresenceWindows();
      const status = ["active", "idle", "offline", "blocked"].includes(filters.status)
        ? filters.status
        : "";
      const scope = {
        ...windows,
        status,
        accountId: typeof filters.accountId === "string" ? filters.accountId.trim() : "",
        search: typeof filters.search === "string" ? filters.search.trim().slice(0, 100) : "",
        limit: pageSize,
        offset: (page - 1) * pageSize,
      };
      const [devices, total, summary] = await Promise.all([
        clientStore.listDevices(scope),
        clientStore.countDevices(scope),
        clientStore.getSummary(windows),
      ]);
      return { devices, total, page, pageSize, summary, ...windows };
    },

    async removeClient({ deviceId, accountId }, actor, ip) {
      if (!clientStore) throw new Error("客户端在线存储不可用");
      const id = requireText(deviceId, "设备 ID", 200);
      const account = requireText(accountId, "账号 ID", 100);
      const removed = await clientStore.removeDevice({ deviceId: id, accountId: account });
      if (!removed) throw new Error("设备记录不存在或已被移除");
      await audit(actor?.id ?? null, "client.remove", {
        targetType: "client_device",
        targetId: id,
        detail: { accountId: account },
        ip,
      });
      return { removed };
    },

    async blockClient({ deviceId, reason }, actor, ip) {
      if (!clientStore) throw new Error("客户端在线存储不可用");
      const id = requireText(deviceId, "设备 ID", 200);
      const detail = typeof reason === "string" ? reason.trim().slice(0, 200) : "";
      await clientStore.blockDevice({
        deviceId: id,
        reason: detail || null,
        blockedBy: actor?.id ?? null,
      });
      await audit(actor?.id ?? null, "client.block", {
        targetType: "client_device",
        targetId: id,
        detail: { reason: detail || null },
        ip,
      });
      return { deviceId: id, blocked: true };
    },

    async unblockClient({ deviceId }, actor, ip) {
      if (!clientStore) throw new Error("客户端在线存储不可用");
      const id = requireText(deviceId, "设备 ID", 200);
      await clientStore.unblockDevice(id);
      await audit(actor?.id ?? null, "client.unblock", {
        targetType: "client_device",
        targetId: id,
        ip,
      });
      return { deviceId: id, blocked: false };
    },

    async getClientPresence() {
      if (!clientStore) return { activeMinutes: 5, idleMinutes: 30 };
      return clientStore.getPresenceWindows();
    },

    async setClientPresence({ activeMinutes: activeInput, idleMinutes: idleInput }, actor, ip) {
      if (!clientStore) throw new Error("客户端在线存储不可用");
      const activeMinutes = Number(activeInput);
      const idleMinutes = Number(idleInput);
      if (!Number.isInteger(activeMinutes) || activeMinutes < 1 || activeMinutes > 1440) {
        throw new Error("活跃窗口必须是 1-1440 分钟的整数");
      }
      if (!Number.isInteger(idleMinutes) || idleMinutes < 1 || idleMinutes > 10080) {
        throw new Error("空闲窗口必须是 1-10080 分钟的整数");
      }
      if (idleMinutes < activeMinutes) {
        throw new Error("空闲窗口不能小于活跃窗口");
      }
      const saved = await clientStore.setPresenceWindows({ activeMinutes, idleMinutes });
      await audit(actor?.id ?? null, "settings.client_presence.update", { detail: saved, ip });
      return saved;
    },
  };
}
