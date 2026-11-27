import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const HUB_FILE_RE = /^hub_(\d+)\.json$/;

/** 未填写的插件变量会以 `${X}` 字面量传入，视为未配置。 */
export function readEnvValue(name) {
  const value = String(process.env[name] || '').trim();
  return value && !value.includes('${') ? value : '';
}

export function getDaemonDir() {
  return process.env.AGY_DAEMON_DIR || path.join(os.homedir(), '.gemini', 'antigravity', 'daemon');
}

function normalizeAddress(raw) {
  return String(raw || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM 表示进程存在但属于其他用户，同样视为存活。
    return err?.code === 'EPERM';
  }
}

/** Antigravity 启动 Language Server 时会在 daemon 目录写入 hub_<httpPort>.json。 */
async function readHubCredentials(dir, fileName) {
  const filePath = path.join(dir, fileName);
  try {
    const [raw, stat] = await Promise.all([fs.readFile(filePath, 'utf8'), fs.stat(filePath)]);
    const data = JSON.parse(raw);
    const httpPort = Number(data?.httpPort) || Number(HUB_FILE_RE.exec(fileName)?.[1]) || 0;
    const csrfToken = String(data?.csrfToken || '').trim();
    const pid = Number(data?.pid);
    if (!httpPort || !csrfToken || !isProcessAlive(pid)) return null;
    return {
      address: `127.0.0.1:${httpPort}`,
      csrfToken,
      pid,
      source: 'daemon',
      updatedAt: stat.mtimeMs,
    };
  } catch {
    return null;
  }
}

/**
 * 解析可用的 Language Server 凭据。
 *
 * 优先读取存活 daemon 的 `hub_<port>.json`（含 httpPort / csrfToken / pid，Antigravity
 * 重启后自动更新）；环境变量只作为发现失败时的兜底，避免填写的旧端口 / 旧 token 失效。
 */
export async function discoverLsCredentials() {
  const candidates = [];
  const dir = getDaemonDir();

  let entries = [];
  try {
    entries = await fs.readdir(dir);
  } catch {
    entries = [];
  }

  const hubs = (await Promise.all(
    entries
      .filter((name) => HUB_FILE_RE.test(name))
      .map((name) => readHubCredentials(dir, name)),
  ))
    .filter(Boolean)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  candidates.push(...hubs);

  const envAddress = normalizeAddress(readEnvValue('ANTIGRAVITY_LS_ADDRESS'));
  const envToken = readEnvValue('ANTIGRAVITY_CSRF_TOKEN');
  if (envAddress && envToken && !candidates.some((item) => item.address === envAddress && item.csrfToken === envToken)) {
    candidates.push({ address: envAddress, csrfToken: envToken, source: 'env', updatedAt: 0 });
  }
  return candidates;
}
