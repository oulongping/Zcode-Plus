#!/usr/bin/env node
/**
 * 同步 ZCode 上游更新到本地 main，并推送到 Zcode-Plus fork。
 *
 * 默认约定（GitHub fork 模式）：
 *   - upstream: upstream -> zai-org/ZCode
 *   - push:     origin   -> oulongping/Zcode-Plus（fork）
 *
 * 示例：
 *   pnpm sync:upstream
 *   pnpm sync:upstream --no-push
 *   pnpm sync:upstream --remote ghfast
 *   pnpm sync:upstream --branch main
 */
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";

const DEFAULTS = {
  remote: process.env.ZCODE_UPSTREAM_REMOTE || "upstream",
  pushRemote: process.env.ZCODE_PLUS_REMOTE || "origin",
  branch: process.env.ZCODE_UPSTREAM_BRANCH || "main",
};

function printHelp() {
  console.log(`同步 ZCode 上游更新

用法：
  pnpm sync:upstream [选项]

选项：
  --remote <name>       上游 remote，默认 ${DEFAULTS.remote}
  --push-remote <name>  推送 remote，默认 ${DEFAULTS.pushRemote}
  --branch <name>       本地同步分支，默认 ${DEFAULTS.branch}
  --upstream-branch <name> 上游分支，默认与 --branch 相同
  --no-push             只 fetch + merge，不推送
  --dry-run             只打印将要执行的命令
  -h, --help            显示帮助

流程：
  1. 检查当前分支和工作区是否干净
  2. fetch 上游分支与标签
  3. merge 上游分支到本地
  4. 推送到 fork 仓库（可通过 --no-push 跳过）

遇到合并冲突会停止；解决后执行 git add / git commit，再重新运行本脚本。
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
      branch: { type: "string", default: DEFAULTS.branch },
      "upstream-branch": { type: "string" },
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
  const branch = values.branch;
  const upstreamBranch = values["upstream-branch"] || branch;
  const dryRun = values["dry-run"];
  const shouldPush = !values["no-push"];

  const root = gitText(["rev-parse", "--show-toplevel"], { allowFailure: true });
  if (!root) fail("当前目录不在 Git 仓库中。");

  const currentBranch = gitText(["symbolic-ref", "--short", "-q", "HEAD"], {
    allowFailure: true,
  });
  if (!currentBranch) fail("当前处于 detached HEAD，请先切换到目标分支。");
  if (currentBranch !== branch) {
    fail(`当前分支是 ${currentBranch}，脚本只同步 ${branch}。请先执行 git switch ${branch}。`);
  }

  const dirty = gitText(["status", "--porcelain=v1", "--untracked-files=no"]);
  if (dirty) {
    fail(`工作区有未提交改动，请先提交或暂存：\n${dirty}`);
  }

  if (!remoteExists(upstreamRemote)) {
    fail(`找不到上游 remote ${upstreamRemote}。可用 remote：\n${gitText(["remote"])}`);
  }
  if (shouldPush && !remoteExists(pushRemote)) {
    fail(`找不到推送 remote ${pushRemote}。可用 remote：\n${gitText(["remote"])}`);
  }

  const upstreamRef = `${upstreamRemote}/${upstreamBranch}`;
  const pushRef = `${pushRemote}/${branch}`;
  const commands = [];

  const shallow = gitText(["rev-parse", "--is-shallow-repository"]) === "true";
  if (shallow) commands.push(["fetch", "--unshallow", upstreamRemote]);
  commands.push(["fetch", upstreamRemote, upstreamBranch, "--tags"]);
  if (shouldPush) commands.push(["push", pushRemote, `HEAD:${branch}`]);

  if (dryRun) {
    console.log("[sync-upstream] 将执行：");
    for (const command of commands) console.log(`  git ${command.join(" ")}`);
    console.log(`  git merge --no-edit ${upstreamRef}`);
    return;
  }

  if (shallow) {
    console.log(`[sync-upstream] 仓库是 shallow clone，先补齐 ${upstreamRemote} 历史...`);
    git(["fetch", "--unshallow", upstreamRemote]);
  }

  console.log(`[sync-upstream] fetch ${upstreamRef}...`);
  git(["fetch", upstreamRemote, upstreamBranch, "--tags"]);

  const behind = Number(gitText(["rev-list", "--count", `HEAD..${upstreamRef}`]));
  if (behind === 0) {
    console.log(`[sync-upstream] ${upstreamRef} 没有新提交，无需合并。`);
  } else {
    console.log(`[sync-upstream] 发现 ${behind} 个上游提交，开始合并 ${upstreamRef}...`);
    const merge = git(["merge", "--no-edit", upstreamRef], { allowFailure: true });
    if (merge.status !== 0) {
      const conflicts = gitText(["diff", "--name-only", "--diff-filter=U"]);
      console.error("\n[sync-upstream] 合并存在冲突，请先手动解决：");
      if (conflicts) console.error(conflicts);
      console.error(
        "\n解决后执行：\n  git add <文件>\n  git commit\n  然后再运行 pnpm sync:upstream",
      );
      process.exit(1);
    }
  }

  if (!shouldPush) {
    console.log("[sync-upstream] 已跳过推送（--no-push）。");
    return;
  }

  // pre-push 使用上次推送点作为 affected 测试基线；fork 尚未建立该分支时退回上游分支。
  const prePushBase = gitText(["rev-parse", "--verify", "--quiet", `${pushRef}^{commit}`], {
    allowFailure: true,
  })
    ? pushRef
    : upstreamRef;
  console.log(`[sync-upstream] 推送 ${currentBranch} 到 ${pushRemote}（基线 ${prePushBase}）...`);
  const push = git(["push", pushRemote, `HEAD:${branch}`], {
    allowFailure: true,
    env: { ZCODE_PRE_PUSH_BASE: process.env.ZCODE_PRE_PUSH_BASE || prePushBase },
  });
  if (push.status !== 0) {
    fail(
      `推送失败。合并结果已保存在本地 ${currentBranch}，可修复后重新执行 git push ${pushRemote} ${branch}。`,
    );
  }
  console.log(`[sync-upstream] 完成：${upstreamRef} 已合并并推送到 ${pushRef}。`);
}

try {
  main();
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
