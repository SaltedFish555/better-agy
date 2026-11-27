import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { discoverLsCredentials } from './ls-credentials.mjs';

const LS_SERVICE = 'exa.language_server_pb.LanguageServerService';
const CONV_SERVICE = 'product.v1.ConversationService';
const MAX_STEP_INDEX = 2147483647;
const MAX_STEP_RETRIES = 6;

export const FORK_TARGETS = {
  current: 'FORK_TARGET_CURRENT_WORKSPACE',
  worktree: 'FORK_TARGET_NEW_WORKTREE',
  new: 'FORK_TARGET_NEW_WORKSPACE',
};

export class LsCallError extends Error {
  constructor(method, status, code, message) {
    super(`${method} 失败 (HTTP ${status}${code ? `, ${code}` : ''}): ${message}`);
    this.method = method;
    this.status = status;
    this.code = code;
    this.rawMessage = message;
  }

  /** 路由不存在（旧版本未注册该 RPC），可回退到旧实现。 */
  get isUnimplemented() {
    return this.code === 'unimplemented' || (this.status === 404 && !this.code);
  }
}

/** 连接失败、凭据过期：可以换下一个候选凭据重试，也允许回退为委托 Agent 执行。 */
function isEndpointError(err) {
  if (err instanceof LsCallError) {
    return err.status === 0 || err.status === 401 || err.status === 403 || err.code === 'not_found';
  }
  return /fetch failed|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|timeout|aborted/i.test(
    `${err?.message || ''} ${err?.cause?.code || ''}`,
  );
}

/** 凭据缺失 / 过期（Antigravity 重启后端口与 token 变化）导致的失败，可回退为委托 Agent 执行。 */
export function isCredentialError(err) {
  if (err instanceof LsCallError) return err.status === 0 || err.status === 401 || err.status === 403;
  const text = `${err?.message || ''} ${err?.cause?.code || ''}`;
  return /fetch failed|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|timeout|aborted|未发现可用.*凭据/i.test(text);
}

async function postOnce({ address, csrfToken }, route, body, timeoutMs) {
  const method = route.split('/').pop();
  let res;
  try {
    res = await fetch(`http://${address}/${route}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': csrfToken,
      },
      body: JSON.stringify(body || {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new LsCallError(method, 0, '', `连接 ${address} 失败：${err?.message || String(err)}`);
  }

  const text = await res.text().catch(() => '');
  let data = null;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = null;
  }
  if (!res.ok) {
    throw new LsCallError(method, res.status, data?.code || '', String(data?.message || text).slice(0, 400));
  }
  return data || {};
}

/** 调用 Language Server：凭据自动发现，过期或连不上时依次尝试下一个候选。 */
export async function lsPost(route, body, timeoutMs = 20000) {
  const candidates = await discoverLsCredentials();
  if (!candidates.length) {
    throw new Error('未发现可用的 Language Server 凭据（无存活 daemon 描述文件，也未配置 ANTIGRAVITY_LS_ADDRESS / ANTIGRAVITY_CSRF_TOKEN）');
  }

  let lastError = null;
  for (const candidate of candidates) {
    try {
      return await postOnce(candidate, route, body, timeoutMs);
    } catch (err) {
      lastError = err;
      if (!isEndpointError(err)) throw err;
    }
  }
  throw lastError;
}

function callFork(body) {
  return lsPost(`${LS_SERVICE}/ForkConversation`, body, 30000);
}

/** 用越界下标探测轨迹总步数：服务端在参数校验阶段拒绝，不会创建会话。 */
export async function probeTrajectoryLength(cascadeId) {
  try {
    await callFork({
      sourceCascadeId: cascadeId,
      forkAtStepIndex: MAX_STEP_INDEX,
      targetForkWorkspace: FORK_TARGETS.current,
    });
  } catch (err) {
    const m = /trajectory has (\d+) steps/.exec(err?.rawMessage || '');
    if (m) return Number(m[1]);
    if (err instanceof LsCallError && (err.isUnimplemented || err.code === 'not_found')) throw err;
  }
  return null;
}

/**
 * 计算分叉 step：必须是“下一条用户消息之前的那一步”。
 * transcript 不记录部分隐藏 step（如 SYSTEM_MESSAGE），所以不能直接用 endStep。
 */
export async function resolveForkStep(cascadeId, cutoff, nextTurn) {
  if (nextTurn) return { step: nextTurn.startStep - 1, limit: nextTurn.startStep - 1 };
  const total = await probeTrajectoryLength(cascadeId);
  if (Number.isInteger(total) && total > 0) return { step: total - 1, limit: total - 1 };
  return { step: cutoff.endStep, limit: Infinity };
}

export async function forkConversationNative({
  sourceCascadeId,
  forkAtStepIndex,
  stepLimit = Infinity,
  target = 'current',
  workspaceUris = [],
}) {
  const targetEnum = FORK_TARGETS[target];
  if (!targetEnum) throw new Error(`未知 --workspace 取值：${target}（可选 current / worktree / new）`);

  const uris = workspaceUris.length > 0 || target === 'current'
    ? workspaceUris
    : [pathToFileURL(process.cwd()).href];

  let step = forkAtStepIndex;
  for (let attempt = 0; ; attempt += 1) {
    const body = { sourceCascadeId, forkAtStepIndex: step, targetForkWorkspace: targetEnum };
    if (uris.length > 0) body.sourceWorkspaceUris = uris;
    try {
      const data = await callFork(body);
      if (!data?.newCascadeId) throw new Error('ForkConversation 未返回 newCascadeId');
      return data;
    } catch (err) {
      // 分叉点后紧跟隐藏的非用户 step 时，顺延到该 step 再试
      const m = /but step (\d+) is CORTEX_STEP_TYPE_(\w+)/.exec(err?.rawMessage || '');
      const nextStep = m ? Number(m[1]) : NaN;
      const canRetry = m && m[2] !== 'USER_INPUT' && nextStep > step && nextStep <= stepLimit
        && attempt < MAX_STEP_RETRIES;
      if (!canRetry) throw err;
      step = nextStep;
    }
  }
}

export function listConversations(body = {}) {
  return lsPost(`${CONV_SERVICE}/ListConversations`, body, 8000);
}

export function updateConversationAnnotations(conversationId, annotations) {
  return lsPost(`${CONV_SERVICE}/UpdateConversation`, { conversationId, annotations });
}

export function sendCascadeMessage(cascadeId, text) {
  return lsPost(`${LS_SERVICE}/SendUserCascadeMessage`, { cascadeId, items: [{ text }] });
}
