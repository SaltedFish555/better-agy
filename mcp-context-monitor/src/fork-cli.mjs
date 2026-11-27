import process from 'node:process';
import { buildForkPrompt, parseConversationTurns, selectForkTurn } from './fork-builder.mjs';
import { lsPost } from './fork-native.mjs';
import { createNativeFork } from './fork-service.mjs';

function parseArgs(argv) {
  const args = {
    list: false,
    create: false,
    legacy: false,
    conversationId: process.env.ANTIGRAVITY_CONVERSATION_ID || '',
    turn: undefined,
    instruction: '',
    model: '',
    title: '',
    workspace: 'current',
    workspaceUris: [],
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--list') args.list = true;
    else if (token === '--create') args.create = true;
    else if (token === '--legacy') args.legacy = true;
    else if (token === '--conversation-id') args.conversationId = argv[++i] || '';
    else if (token === '--turn') args.turn = Number(argv[++i]);
    else if (token === '--instruction') args.instruction = argv[++i] || '';
    else if (token === '--model') args.model = argv[++i] || '';
    else if (token === '--title') args.title = argv[++i] || '';
    else if (token === '--workspace') args.workspace = argv[++i] || 'current';
    else if (token === '--workspace-uri') args.workspaceUris.push(argv[++i] || '');
  }
  args.workspaceUris = args.workspaceUris.filter(Boolean);
  return args;
}

/** 旧实现：CreateConversation + 拼接历史 prompt（仅在原生接口不可用或 --legacy 时使用）。 */
async function createLegacyFork(args) {
  const payload = await buildForkPrompt({
    conversationId: args.conversationId,
    upToTurn: args.turn,
    instruction: args.instruction,
  });
  const body = {
    title: args.title || payload.forkTitle,
    tags: ['fork'],
    prompt: [{ text: payload.prompt }],
  };
  if (process.env.ANTIGRAVITY_PROJECT_ID) body.projectId = process.env.ANTIGRAVITY_PROJECT_ID;
  const model = args.model || payload.model;
  if (model) body.model = model;

  const data = await lsPost('product.v1.ConversationService/CreateConversation', body, 15000);
  const conv = data?.conversation;
  if (!conv?.id) throw new Error('CreateConversation 未返回新会话 ID');
  return {
    mode: 'legacy',
    newConversationId: conv.id,
    title: conv.annotations?.title || body.title,
    sourceConversationId: payload.conversationId,
    sourceTitle: payload.sourceTitle,
    upToTurn: payload.upToTurn,
    totalTurns: payload.totalTurns,
    promptChars: payload.promptChars,
    approxTokens: payload.approxTokens,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.list) {
    const parsed = await parseConversationTurns(args.conversationId);
    console.log(JSON.stringify({
      conversationId: parsed.conversationId,
      title: parsed.title,
      totalTurns: parsed.totalTurns,
      turns: parsed.turns.map((t) => ({
        turn: t.turn,
        startStep: t.startStep,
        endStep: t.endStep,
        createdAt: t.createdAt,
        contextTokens: t.contextTokens,
        userPreview: t.userPreview,
        assistantPreview: t.assistantPreview,
      })),
    }, null, 2));
    return;
  }

  if (!args.create) {
    const parsed = await parseConversationTurns(args.conversationId);
    const { targetTurn, cutoff, nextTurn, forkTitle } = selectForkTurn(parsed, args.turn);
    console.log(JSON.stringify({
      conversationId: parsed.conversationId,
      forkTitle,
      upToTurn: targetTurn,
      totalTurns: parsed.totalTurns,
      expectedForkStep: nextTurn ? nextTurn.startStep - 1 : cutoff.endStep,
    }, null, 2));
    return;
  }

  let result;
  if (args.legacy) {
    result = await createLegacyFork(args);
  } else {
    try {
      result = await createNativeFork(args);
    } catch (err) {
      if (!err?.isUnimplemented) throw err;
      result = await createLegacyFork(args);
      result.warnings = [`原生 ForkConversation 不可用，已回退旧实现：${err.message}`];
    }
  }
  console.log(JSON.stringify(result, null, 2));
}

main().catch((err) => {
  console.error(err?.message || String(err));
  process.exit(1);
});
