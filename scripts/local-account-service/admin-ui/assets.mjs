/** 管理端静态资源：CSS、客户端脚本与主题初始化。直接读取同目录文件，避免构建步骤。 */
import { readFileSync } from "node:fs";

const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
const client = readFileSync(new URL("./client.js", import.meta.url), "utf8");
const theme = readFileSync(new URL("./theme.js", import.meta.url), "utf8");

export const ADMIN_ASSETS = Object.freeze({
  "/admin/assets/admin.css": { contentType: "text/css; charset=utf-8", content: styles },
  "/admin/assets/admin.js": { contentType: "text/javascript; charset=utf-8", content: client },
  "/admin/assets/theme.js": { contentType: "text/javascript; charset=utf-8", content: theme },
});
