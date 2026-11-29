/** 私有化部署的内置帮助页；部署方可用 LOCAL_ACCOUNT_HELP_* 覆盖为内部站点。 */
import { isHelpDocsPath, renderHelpDocsPage } from "./help-docs.mjs";
import { renderPage } from "./pages.mjs";

const HELP_PAGES = {
  "/help/docs": {
    title: "Zcode-Plus 使用文档",
    body: `<h1>使用文档</h1>
<p class="hint">本页由自建账号服务提供，可使用 LOCAL_ACCOUNT_HELP_DOCS_URL 指向内部文档站。</p>
<h2>登录与账号</h2>
<ul>
  <li>桌面端和 Web 端都使用企业账号登录，账号由内部管理员创建。</li>
  <li>登录凭据只发送到自建账号服务，不访问官方账号或营销域名。</li>
  <li>忘记密码请联系内部管理员重置，当前不提供自助找回。</li>
</ul>
<h2>工作区与会话</h2>
<ul>
  <li>打开本地目录后即可创建任务；会话历史保存在本机。</li>
  <li>模型服务由管理员通过自建网关下发，无需在客户端配置官方 Key。</li>
</ul>
<h2>插件</h2>
<ul>
  <li>设置 → 插件中可管理已安装插件。</li>
  <li>内部插件市场地址由部署方配置；未配置时只保留已安装插件管理。</li>
</ul>
<h2>反馈</h2>
<ul>
  <li>帮助菜单中的反馈入口会打开内部反馈表单。</li>
  <li>反馈内容和联系方式只写入内部数据库，由管理员处理。</li>
</ul>`,
  },
  "/help/community": {
    title: "Zcode-Plus 内部社区",
    body: `<h1>内部社区</h1>
<p class="hint">本页为默认占位页；部署方可用 LOCAL_ACCOUNT_HELP_COMMUNITY_URL 指向内部社区或工单系统。</p>
<p>遇到使用问题时，可以通过以下方式联系内部支持：</p>
<ul>
  <li>在内部即时通讯群中反馈，并附上客户端版本和操作步骤。</li>
  <li>通过帮助菜单的反馈入口提交问题，便于跟踪处理状态。</li>
  <li>账号、额度或模型配置问题请联系内部管理员。</li>
</ul>`,
  },
  "/help/terms": {
    title: "Zcode-Plus 使用条款",
    body: `<h1>使用条款</h1>
<p class="hint">本页为默认占位页；正式条款由部署方维护，可用 LOCAL_ACCOUNT_HELP_TERMS_URL 替换。</p>
<p>使用本客户端即表示同意所在组织的信息系统使用规范。客户端只连接自建控制面，不向官方服务上传账号、会话或遥测数据。</p>
<ul>
  <li>账号仅限本人使用，不得转借。</li>
  <li>不得利用客户端访问未授权的模型或内部资源。</li>
  <li>反馈内容应遵守组织的信息安全要求，不要提交密钥或敏感数据。</li>
</ul>`,
  },
  "/help/privacy": {
    title: "Zcode-Plus 隐私说明",
    body: `<h1>隐私说明</h1>
<p class="hint">本页为默认占位页；正式说明由部署方维护，可用 LOCAL_ACCOUNT_HELP_PRIVACY_URL 替换。</p>
<p>私有化部署的数据保留在内部环境：</p>
<ul>
  <li>账号密码以 scrypt 哈希保存在自建 PostgreSQL。</li>
  <li>客户端在线状态、用量和反馈写入自建账号服务数据库。</li>
  <li>客户端不会向官方域名发送遥测、营销或反馈数据。</li>
  <li>数据保留时长和清理策略由部署方的管理后台配置。</li>
</ul>`,
  },
};

export const HELP_PAGE_PATHS = new Set(Object.keys(HELP_PAGES));

/** /help/docs 及其子路径由官方文档快照提供；其余帮助页仍走静态内容。 */
export function isHelpPagePath(pathname) {
  return HELP_PAGE_PATHS.has(pathname) || isHelpDocsPath(pathname);
}

/** 未知路径返回 null，由调用方统一 404；快照缺失时 /help/docs 回退到占位页。 */
export function renderHelpPage(pathname) {
  if (isHelpDocsPath(pathname)) {
    const html = renderHelpDocsPage(pathname);
    if (html) return html;
    if (pathname !== "/help/docs") return null;
  }
  const page = HELP_PAGES[pathname];
  return page ? renderPage(page.title, page.body, { wide: true }) : null;
}
