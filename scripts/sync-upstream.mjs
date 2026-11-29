#!/usr/bin/env node
/**
 * 把本地 main 镜像到 ZCode 官方 main，并推送到 Zcode-Plus fork。
 *
 * 分支模型：
 *   - main        -> 始终与 zai-org/ZCode 的 main 一致，只允许快进
 *   - release/<x> -> 私有化提交与发行版本
 *
 * 默认约定：
 *   - upstream: upstream -> zai-org/ZCode
 *   - push:     origin   -> oulongping/Zcode-Plus（fork）
 *
 * 示例：
 *   pnpm sync:upstream
 *   pnpm sync:upstream --no-push
 *   pnpm sync:upstream --remote ghfast
 */
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";

const MIRROR_BRANCH = "main";
const DEFAULTS = {
  remote: process.env.ZCODE_UPSTREAM_REMOTE || "upstream",
  pushRemote: process.env.ZCODE_PLUS_REMOTE || "origin",
};

function printHelp() {
  console.log(`镜像 ZCode 上游 main

用法：
  pnpm sync:upstream [选项]

选项：
  --remote <name>       上游 remote，默认 ${DEFAULTS.remote}
  --push-remote <name>  推送 remote，默认 ${DEFAULTS.pushRemote}
  --no-push             只 fetch + 更新本地 main，不推送
  --dry-run             只打印将要执行的命令
  -h, --help            显示帮助

流程：
  1. 检查工作区与 remote
  2. fetch 上游 main 与标签
  3. 把本地 main 快进到上游（只允许快进）
  4. 推送到 fork 的 main（可通过 --no-push 跳过）

私有化提交放在 release/<版本> 分支；main 更新后，在 release 分支执行 git merge main。
`);
}

function git(args, { allowFailure = false, capture = false, env } = {}) {
  const result = spawnSync("git", args, {
    cwd: process.cwd(),
    env: { ...process.env, ...env },
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && !allowFailure) {
    const detail = capture ? (result.stderr || result.stdout || "").trim() : "";
    throw new Error(`git ${args.join(" ")} 失败${detail ? `：${detail}` : ""}`);
  }
  return result;
}

function gitText(args, options = {}) {
  return (git(args, { ...options, capture: true }).stdout || "").trim();
}

function remoteExists(name) {
  return git(["remote", "get-url", name], { allowFailure: true, capture: true }).status === 0;
}

function fail(message) {
  console.error(`\n[sync-upstream] ${message}`);
  process.exit(1);
}

function main() {
  const { values } = parseArgs({
    options: {
      remote: { type: "string", default: DEFAULTS.remote },
      "push-remote": { type: "string", default: DEFAULTS.pushRemote },
      "no-push": { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    printHelp();
    return;
  }

  const upstreamRemote = values.remote;
  const pushRemote = values["push-remote"];
  const dryRun = values["dry-run"];
  const shouldPush = !values["no-push"];

  const root = gitText(["rev-parse", "--show-toplevel"], { allowFailure: true });
  if (!root) fail("当前目录不在 Git 仓库中。");

  const currentBranch = gitText(["symbolic-ref", "--short", "-q", "HEAD"], {
    allowFailure: true,
  });
  if (!currentBranch) fail("当前处于 detached HEAD，请先切换到 main 或 release 分支。");

  const dirty = gitText(["status", "--porcelain=v1", "--untracked-files=all"]);
  if (dirty) {
    fail(`工作区有未提交改动，请先提交或暂存：\n${dirty}`);
  }

  if (!remoteExists(upstreamRemote)) {
    fail(`找不到上游 remote ${upstreamRemote}。可用 remote：\n${gitText(["remote"])}`);
  }
  if (shouldPush && !remoteExists(pushRemote)) {
    fail(`找不到推送 remote ${pushRemote}。可用 remote：\n${gitText(["remote"])}`);
  }

  const upstreamRef = `${upstreamRemote}/${MIRROR_BRANCH}`;
  const pushRef = `${pushRemote}/${MIRROR_BRANCH}`;
  const shallow = gitText(["rev-parse", "--is-shallow-repository"]) === "true";

  if (dryRun) {
    console.log("[sync-upstream] 将执行：");
    if (shallow) console.log(`  git fetch --unshallow ${upstreamRemote}`);
    console.log(`  git fetch ${upstreamRemote} ${MIRROR_BRANCH} --tags`);
    console.log(
      currentBranch === MIRROR_BRANCH
        ? `  git merge --ff-only ${upstreamRef}`
        : `  git fetch ${upstreamRemote} ${MIRROR_BRANCH}:${MIRROR_BRANCH}`,
    );
    if (shouldPush) console.log(`  git push ${pushRemote} ${MIRROR_BRANCH}:${MIRROR_BRANCH}`);
    return;
  }

  if (shallow) {
    console.log(`[sync-upstream] 仓库是 shallow clone，先补齐 ${upstreamRemote} 历史...`);
    git(["fetch", "--unshallow", upstreamRemote]);
  }

  console.log(`[sync-upstream] fetch ${upstreamRef}...`);
  git(["fetch", upstreamRemote, MIRROR_BRANCH, "--tags"]);

  if (
    !gitText(["rev-parse", "--verify", "--quiet", `${MIRROR_BRANCH}^{commit}`], {
      allowFailure: true,
    })
  ) {
    fail(`本地没有 ${MIRROR_BRANCH} 分支。`);
  }

  const localMain = gitText(["rev-parse", MIRROR_BRANCH]);
  const upstreamMain = gitText(["rev-parse", upstreamRef]);
  if (localMain === upstreamMain) {
    console.log(
      `[sync-upstream] ${MIRROR_BRANCH} 已与 ${upstreamRef} 一致（${upstreamMain.slice(0, 8)}）。`,
    );
  } else {
    const fastForward = git(["merge-base", "--is-ancestor", MIRROR_BRANCH, upstreamRef], {
      allowFailure: true,
    });
    if (fastForward.status !== 0) {
      fail(
        `本地 ${MIRROR_BRANCH} 包含 ${upstreamRef} 之外的提交，镜像分支只允许快进。\n` +
          `请把私有化提交放到 release/<版本> 分支；确认 ${MIRROR_BRANCH} 上的提交已被 release 分支包含后，执行：\n` +
          `  git switch release/<版本>\n  git branch -f ${MIRROR_BRANCH} ${upstreamRef}`,
      );
    }
    if (currentBranch === MIRROR_BRANCH) {
      git(["merge", "--ff-only", upstreamRef]);
    } else {
      // 当前不在 main 时通过 refspec 快进本地 main，避免切换分支影响 release 工作区。
      git(["fetch", upstreamRemote, `${MIRROR_BRANCH}:${MIRROR_BRANCH}`]);
    }
    console.log(`[sync-upstream] ${MIRROR_BRANCH} 已快进到 ${upstreamMain.slice(0, 8)}。`);
  }

  if (!shouldPush) {
    console.log("[sync-upstream] 已跳过推送（--no-push）。");
    return;
  }

  // pre-push 使用上次推送点作为 affected 测试基线；fork 尚未建立 main 时退回上游。
  const prePushBase = gitText(["rev-parse", "--verify", "--quiet", `${pushRef}^{commit}`], {
    allowFailure: true,
  })
    ? pushRef
    : upstreamRef;
  console.log(`[sync-upstream] 推送 ${MIRROR_BRANCH} 到 ${pushRemote}（基线 ${prePushBase}）...`);
  const push = git(["push", pushRemote, `${MIRROR_BRANCH}:${MIRROR_BRANCH}`], {
    allowFailure: true,
    env: { ZCODE_PRE_PUSH_BASE: process.env.ZCODE_PRE_PUSH_BASE || prePushBase },
  });
  if (push.status !== 0) {
    fail(
      `推送失败。本地 ${MIRROR_BRANCH} 已更新，可修复后重新执行 git push ${pushRemote} ${MIRROR_BRANCH}。`,
    );
  }
  console.log(
    `[sync-upstream] 完成：${MIRROR_BRANCH} 已推送到 ${pushRef}。更新私有化分支请在 release/<版本> 上执行 git merge ${MIRROR_BRANCH}。`,
  );
}

try {
  main();
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
