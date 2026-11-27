/** 本地账号服务的自签名证书与 listener 生命周期工具。 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

function isCommandAvailable(command) {
  const result = spawnSync(command, ["-version"], {
    stdio: "ignore",
    shell: process.platform === "win32",
  });
  return result.status === 0;
}

export function ensureLocalCertificate(certDir, options = {}) {
  const certPath = resolve(certDir, "cert.pem");
  const keyPath = resolve(certDir, "key.pem");
  if (existsSync(certPath) && existsSync(keyPath)) {
    return {
      cert: readFileSync(certPath, "utf8"),
      key: readFileSync(keyPath, "utf8"),
      certPath,
      keyPath,
      created: false,
    };
  }

  mkdirSync(certDir, { recursive: true });

  if (options.preferMkcert !== false && isCommandAvailable("mkcert")) {
    try {
      execFileSync(
        "mkcert",
        ["-cert-file", certPath, "-key-file", keyPath, "localhost", "127.0.0.1"],
        { stdio: "ignore" },
      );
      return {
        cert: readFileSync(certPath, "utf8"),
        key: readFileSync(keyPath, "utf8"),
        certPath,
        keyPath,
        created: true,
        trusted: true,
      };
    } catch {
      // mkcert 失败时继续尝试 OpenSSL，避免把证书问题变成启动阻塞。
    }
  }

  try {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-sha256",
        "-days",
        "825",
        "-nodes",
        "-keyout",
        keyPath,
        "-out",
        certPath,
        "-subj",
        "/CN=localhost",
        "-addext",
        "subjectAltName=DNS:localhost,IP:127.0.0.1",
      ],
      { stdio: "ignore" },
    );
  } catch {
    throw new Error(
      "无法生成自签名证书：请安装 OpenSSL 或 mkcert 后重试，或删除 .local-account 目录重新启动。",
    );
  }

  return {
    cert: readFileSync(certPath, "utf8"),
    key: readFileSync(keyPath, "utf8"),
    certPath,
    keyPath,
    created: true,
    trusted: false,
  };
}

export function listen(server, port, host) {
  return new Promise((resolveListen, rejectListen) => {
    const onError = (error) => {
      server.off("listening", onListening);
      rejectListen(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolveListen();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

export function closeServer(server) {
  return new Promise((resolveClose) => {
    server.close(() => resolveClose());
    server.closeAllConnections?.();
  });
}

export function formatHostForOrigin(host) {
  return host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
}
