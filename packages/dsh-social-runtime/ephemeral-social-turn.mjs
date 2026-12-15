import {toolSchemas, executeTool} from './dsh-tools.mjs';
export const ACTIVITY_MODEL_REQUEST_LIMIT = 4;
const MAX_TOOL_CALLS = 8;
const MAX_CALLS_IN_STEP = 16;
const MAX_ARGUMENT_CHARS = 8192;
const USAGE_FIELDS = ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens'];

function cleanUsage(usage) {
  return Object.fromEntries(USAGE_FIELDS.filter(key => Number.isSafeInteger(usage?.[key]) && usage[key] >= 0)
    .map(key => [key, usage[key]]));
}

function parseArgs(value) {
  if (typeof value !== 'string' || value.length > MAX_ARGUMENT_CHARS) return null;
  try {
    const decoded = value ? JSON.parse(value) : {};
    return decoded && typeof decoded === 'object' && !Array.isArray(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

function refused(reason) {
  return { isError: true, content: [{ type: 'text', text: reason }] };
}

export async function hostTransport(ctx) {
  const { BlockAssembler, createToolResultMessage } = await import('@deepseek-ai/dsh-llm');
  return {
    toolResult: createToolResultMessage,
    async step(request) {
      const assembler = new BlockAssembler();
      for await (const chunk of ctx.llm.stream(request)) {
        request.signal.throwIfAborted();
        assembler.push(chunk);
      }
      const status = assembler.finish.kind;
      if (status !== 'stop' && status !== 'tool-calls') return { finish: status, usage: assembler.usage };
      const assistant = assembler.message({ provider: request.provider, model: request.model });
      return { finish: status, blocks: assistant.content, assistant, usage: assembler.usage };
    },
  };
}

// The existing agent supplies tool scope and authorization. No message in this
// request series is submitted to the agent's session or written by this runner.
export async function runEphemeralSocialTurn(ctx, {
  agent, route, system, content, signal: externalSignal, allowedTools, canContinue,
  prepareToolCall, onUsage, step, maxRequests = ACTIVITY_MODEL_REQUEST_LIMIT,
}) {
  if (!agent?.session || typeof prepareToolCall !== 'function') throw Error('EPHEMERAL_TURN_NOT_READY');
  if (!Number.isInteger(maxRequests) || maxRequests < 1 || maxRequests > ACTIVITY_MODEL_REQUEST_LIMIT) {
    throw Error('EPHEMERAL_TURN_REQUEST_LIMIT');
  }
  const signal = AbortSignal.any([AbortSignal.timeout(60000), ...(externalSignal ? [externalSignal] : [])]);
  function checkCurrent() {
    signal.throwIfAborted();
    if (canContinue && !canContinue()) throw Error('EPHEMERAL_TURN_REVOKED');
  }
  checkCurrent();
  const transport = step ? {
    step, toolResult: ({ callId, content, isError }) => ({ role: 'tool', toolCallId: callId, content, isError }),
  } : await hostTransport(ctx);
  const permitted = new Set(allowedTools);
  const schemas = toolSchemas(ctx.tools, agent).filter(schema => permitted.has(schema.name));
  const registered = new Set(schemas.map(schema => schema.name));
  const messages = [{ role: 'user', content }];
  const seen = new Set();
  const usage = {};
  let requests = 0, toolCalls = 0, deniedToolCalls = 0, requestsWithUsage = 0;
  const stats = () => ({ requests, toolCalls, deniedToolCalls, requestsWithUsage, usage: { ...usage } });
  const report = requestUsage => {
    try { onUsage?.({ ...stats(), ...(requestUsage ? { requestUsage } : {}) }); } catch { /* observability */ }
  };
  for (let index = 0; index < maxRequests; index++) {
    checkCurrent();
    const tools = index + 1 < maxRequests && toolCalls < MAX_TOOL_CALLS ? schemas : [];
    // Pick only provider options, omitting sessionId and AgentLoop markers.
    const { provider, model, reasoningEffort, maxTokens } = route;
    requests++;
    report();
    const response = await transport.step({ provider, model, reasoningEffort, maxTokens,
      system, messages: messages.slice(), tools, signal });
    const requestUsage = cleanUsage(response?.usage);
    if (Object.keys(requestUsage).length) {
      requestsWithUsage++;
      for (const [key, value] of Object.entries(requestUsage)) usage[key] = (usage[key] ?? 0) + value;
      report(requestUsage);
    }
    checkCurrent();
    if (!['stop', 'tool-calls'].includes(response?.finish) || !Array.isArray(response.blocks)) {
      throw Error('EPHEMERAL_MODEL_FAILED');
    }
    const text = response.blocks.filter(block => block.type === 'text').map(block => block.text ?? '').join('');
    const calls = response.blocks.filter(block => block.type === 'tool-call');
    if (!calls.length) {
      if (response.finish !== 'stop') throw Error('EPHEMERAL_TOOL_RESPONSE_INVALID');
      return { text, ...stats() };
    }
    if (!tools.length || calls.length > MAX_CALLS_IN_STEP || calls.some(call =>
      typeof call.id !== 'string' || !/^[a-zA-Z0-9_.:-]{1,200}$/u.test(call.id) || seen.has(call.id) ||
      typeof call.arguments !== 'string' || call.arguments.length > MAX_ARGUMENT_CHARS
    ) || new Set(calls.map(call => call.id)).size !== calls.length) throw Error('EPHEMERAL_TOOL_RESPONSE_INVALID');
    messages.push(response.assistant ?? { role: 'assistant', content: response.blocks });
    const deferred = [];
    let concluded = false;
    for (const call of calls) {
      checkCurrent();
      seen.add(call.id);
      const argumentsInput = parseArgs(call.arguments);
      let result;
      if (!registered.has(call.name) || toolCalls >= MAX_TOOL_CALLS || !argumentsInput) {
        result = refused('此工具调用不可用或超出本轮额度。请按现有证据回答。');
      } else {
        const argumentsReady = prepareToolCall({ name: call.name, arguments: argumentsInput, callId: call.id, agent });
        if (!argumentsReady || typeof argumentsReady !== 'object' || Array.isArray(argumentsReady)) {
          result = refused('当前消息没有独立依据授权这项工具输入。可按已有材料回答或请对方补充。');
        } else {
          toolCalls++;
          report();
          checkCurrent();
          try {
            result = await executeTool(ctx.tools, { callId: call.id, name: call.name,
              arguments: argumentsReady, agent, signal });
          } catch {
            result = refused('工具暂时执行失败。请依实际结果回答。');
          }
          checkCurrent();
          if (!Array.isArray(result?.content)) result = refused('工具没有返回可用结果。');
          messages.push(transport.toolResult({ callId: call.id, content: result.content, isError: result.isError === true }));
          concluded ||= result.concludesTurn === true && result.isError !== true;
          for (const context of result.additionalContexts ?? []) deferred.push({ role: 'user', content: context.content });
          continue;
        }
      }
      deniedToolCalls++;
      report();
      messages.push(transport.toolResult({ callId: call.id, ...result }));
    }
    if (concluded) return { text: '', ...stats() };
    messages.push(...deferred);
  }
  throw Error('EPHEMERAL_TURN_REQUEST_LIMIT');
}
