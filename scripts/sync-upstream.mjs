#!/usr/bin/env node
/**
 * 把官方 main 合并到本地 main，保留 Zcode-Plus README，并推送到 fork。
 *
 * 分支模型：
 *   - main        -> 官方代码 + Zcode-Plus README（除 README.md / README.en.md 外与官方一致）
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
const README_ONLY = new Set(["README.md", "README.en.md"]);
const DEFAULTS = {
  remote: process.env.ZCODE_UPSTREAM_REMOTE || "upstream",
  pushRemote: process.env.ZCODE_PLUS_REMOTE || "origin",
};

function printHelp() {
  console.log(`同步 ZCode 上游 main

用法：
  pnpm sync:upstream [选项]

选项：
  --remote <name>       上游 remote，默认 ${DEFAULTS.remote}
  --push-remote <name>  推送 remote，默认 ${DEFAULTS.pushRemote}
  --no-push             只 fetch + 合并本地 main，不推送
  --dry-run             只打印将要执行的命令
  -h, --help            显示帮助

流程：
  1. 检查工作区与 remote
  2. fetch 上游 main 与标签
  3. 不在 main 时临时切换到 main
  4. merge 上游 main 到本地 main，保留 Zcode-Plus README
  5. 校验除 README.md / README.en.md 外与上游无差异
  6. 推送到 fork 的 main，并切回原分支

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
  const switched = currentBranch !== MIRROR_BRANCH;

  if (dryRun) {
    console.log("[sync-upstream] 将执行：");
    if (shallow) console.log(`  git fetch --unshallow ${upstreamRemote}`);
    console.log(`  git fetch ${upstreamRemote} ${MIRROR_BRANCH} --tags`);
    if (switched) console.log(`  git switch ${MIRROR_BRANCH}`);
    console.log(`  git merge --no-edit ${upstreamRef}`);
    console.log("  校验差异仅含 README.md / README.en.md");
    if (shouldPush) console.log(`  git push ${pushRemote} ${MIRROR_BRANCH}:${MIRROR_BRANCH}`);
    if (switched) console.log(`  git switch ${currentBranch}`);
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

  const originalBranch = currentBranch;
  if (switched) {
    console.log(`[sync-upstream] 临时切换到 ${MIRROR_BRANCH} 执行合并...`);
    git(["switch", MIRROR_BRANCH]);
  }

  let keepOnMirror = false;
  try {
    console.log(`[sync-upstream] 合并 ${upstreamRef} 到 ${MIRROR_BRANCH}...`);
    const merge = git(["merge", "--no-edit", upstreamRef], { allowFailure: true });
    if (merge.status !== 0) {
      keepOnMirror = true;
      const conflicts = gitText(["diff", "--name-only", "--diff-filter=U"]);
      throw new Error(
        `合并 ${upstreamRef} 存在冲突${conflicts ? `：\n${conflicts}` : ""}\n` +
          `保留私有 README 时执行：\n` +
          `  git checkout --ours README.md README.en.md\n` +
          `  git add README.md README.en.md\n` +
          `  git commit\n` +
          `解决后重新运行 pnpm sync:upstream。`,
      );
    }

    const changed = gitText(["diff", "--name-only", `${upstreamRef}..${MIRROR_BRANCH}`])
      .split(/\r?\n/u)
      .filter(Boolean);
    const unexpected = changed.filter((file) => !README_ONLY.has(file));
    if (unexpected.length) {
      throw new Error(
        `${MIRROR_BRANCH} 与 ${upstreamRef} 的差异超出 README，无法推送到镜像分支：\n${unexpected.join("\n")}\n` +
          `私有化提交请放到 release/<版本> 分支；如确认要保留这些差异，请手动处理后再推送。`,
      );
    }
    console.log(
      `[sync-upstream] 差异校验通过：${changed.length ? changed.join("、") : "无差异"}。`,
    );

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
      throw new Error(
        `推送失败。本地 ${MIRROR_BRANCH} 已更新，可修复后重新执行 git push ${pushRemote} ${MIRROR_BRANCH}。`,
      );
    }
    console.log(
      `[sync-upstream] 完成：${MIRROR_BRANCH} 已推送到 ${pushRef}。更新私有化分支请在 release/<版本> 上执行 git merge ${MIRROR_BRANCH}。`,
    );
  } finally {
    if (switched && !keepOnMirror) {
      const back = git(["switch", originalBranch], { allowFailure: true });
      if (back.status === 0) console.log(`[sync-upstream] 已切回 ${originalBranch}。`);
    }
  }
}

try {
  main();
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
