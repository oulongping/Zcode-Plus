/** OAuth token 响应构造；从 server.mjs 拆出以控制入口文件长度。 */
import { sendJson } from "./http-utils.mjs";
import { TOKEN_TTL_SECONDS, issueLocalAccountTokens } from "./tokens.mjs";

export function sendTokenResponse(response, context, account) {
  const tokens = issueLocalAccountTokens(account, context.now());
  sendJson(response, 200, {
    code: 0,
    msg: "",
    data: {
      token: tokens.zcodeJwtToken,
      zai: { access_token: tokens.zaiAccessToken },
      bigmodel: {
        customer_id: tokens.bigmodelCustomerId,
        access_token: tokens.bigmodelAccessToken,
      },
      user: {
        user_id: account.userId,
        name: account.displayName,
        email: account.email || `${account.username}@local.invalid`,
        avatar: "",
      },
      expires_in: TOKEN_TTL_SECONDS,
    },
  });
}
