/** 新反馈通知：支持飞书/企业微信机器人，也兼容通用 JSON Webhook。 */
const KIND_LABELS = { bug: "问题反馈", feature: "产品建议", other: "其他" };

function readHttpUrl(value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return "";
  try {
    const url = new URL(text);
    return url.protocol === "https:" || url.protocol === "http:" ? text : "";
  } catch {
    return "";
  }
}

export function resolveFeedbackWebhook({ env = process.env, settings } = {}) {
  return readHttpUrl(settings?.webhookUrl) || readHttpUrl(env.LOCAL_ACCOUNT_FEEDBACK_WEBHOOK_URL);
}

function buildText(feedback, attachments) {
  const content =
    feedback.content.length > 500 ? `${feedback.content.slice(0, 500)}…` : feedback.content;
  const lines = [
    `【ZCode 新反馈】${KIND_LABELS[feedback.kind] ?? feedback.kind} #${feedback.id}`,
    feedback.title ? `标题：${feedback.title}` : "",
    `内容：${content}`,
    feedback.contact ? `联系方式：${feedback.contact}` : "",
    feedback.locale ? `语言：${feedback.locale}` : "",
    attachments.length > 0 ? `附件：${attachments.map((item) => item.fileName).join("、")}` : "",
    `时间：${feedback.createdAt}`,
  ];
  return lines.filter(Boolean).join("\n");
}

function buildRequestBody(webhookUrl, text, feedback, attachments) {
  const host = new URL(webhookUrl).hostname;
  if (host.endsWith("feishu.cn") || host.endsWith("larksuite.com")) {
    return { msg_type: "text", content: { text } };
  }
  if (host === "qyapi.weixin.qq.com") {
    return { msgtype: "text", text: { content: text } };
  }
  return {
    text,
    feedback: {
      id: feedback.id,
      kind: feedback.kind,
      title: feedback.title,
      content: feedback.content,
      contact: feedback.contact,
      locale: feedback.locale,
      pageUrl: feedback.pageUrl,
      appVersion: feedback.appVersion,
      platform: feedback.platform,
      createdAt: feedback.createdAt,
    },
    attachments: attachments.map((item) => ({
      fileName: item.fileName,
      contentType: item.contentType,
      size: item.size,
    })),
  };
}

/** 失败只记录 warn，不阻断反馈入库。 */
export async function notifyFeedback({
  webhookUrl,
  feedback,
  attachments = [],
  fetchImpl = fetch,
}) {
  if (!webhookUrl) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  timer.unref?.();
  try {
    const response = await fetchImpl(webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(
        buildRequestBody(webhookUrl, buildText(feedback, attachments), feedback, attachments),
      ),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return true;
  } catch (error) {
    console.warn("[local-account] feedback notification failed", {
      feedbackId: feedback.id,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  } finally {
    clearTimeout(timer);
  }
}
