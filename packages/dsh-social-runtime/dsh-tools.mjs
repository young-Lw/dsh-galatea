// DSH 0.2 exposes a single-call API. 0.3 scopes a registry and batches
// tool calls. Pick a protocol before dispatch, never retry a side effect.
export function toolSchemas(tools, agent) {
  if (typeof tools.schemas === 'function') return tools.schemas(agent);
  return tools.getAll(agent).map(({name, description, parameters}) => ({name, description, parameters}));
}

export async function executeTool(tools, input) {
  if (typeof tools.schemas === 'function') return tools.execute(input);
  const {agent, signal, callId, name} = input;
  const batch = await tools.execute({agent, signal, calls: [
    {type: 'tool-call', id: callId, name, arguments: JSON.stringify(input.arguments)}
  ]});
  const row = batch.results?.[0];
  if (batch.results?.length !== 1 || row.callId !== callId || !row.result) {
    throw new Error('DSH_TOOL_RESULT_MISMATCH');
  }
  return {...row.result, additionalContexts: batch.additionalContexts, concludesTurn: batch.concluded};
}
