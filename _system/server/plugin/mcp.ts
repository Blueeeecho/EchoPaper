export const PLUGIN_VERSION = '0.3.0';
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_MESSAGE_BYTES = 6 * 1024 * 1024;
const MAX_ACTIVE_CALLS = 4;
const MAX_LEGACY_BATCH = 32;

type Tool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, boolean>;
};
type RequestId = string | number;
type Reply = {
  jsonrpc: '2.0';
  id?: RequestId;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
};
type DispatchResult = Reply | undefined | Promise<Reply | undefined>;

const oversizedFrame = Symbol('oversized frame');
const invalidFrame = Symbol('invalid frame');

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isRequestId(value: unknown): value is RequestId {
  return typeof value === 'string' || (typeof value === 'number' && Number.isSafeInteger(value));
}

async function* readMessages(): AsyncGenerator<unknown> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = Buffer.allocUnsafe(4096);
  let length = 0;
  let oversized = false;

  function readFrame(): unknown {
    if (oversized) return oversizedFrame;
    try {
      return JSON.parse(decoder.decode(buffer.subarray(0, length)));
    } catch {
      return invalidFrame;
    }
  }

  for await (const raw of process.stdin as AsyncIterable<Buffer>) {
    let offset = 0;
    while (offset < raw.length) {
      const newline = raw.indexOf(0x0a, offset);
      const end = newline === -1 ? raw.length : newline;
      const nextLength = length + end - offset;
      if (nextLength > MAX_MESSAGE_BYTES) oversized = true;
      if (!oversized) {
        if (nextLength > buffer.length) {
          const larger = Buffer.allocUnsafe(Math.min(MAX_MESSAGE_BYTES, Math.max(buffer.length * 2, nextLength)));
          buffer.copy(larger, 0, 0, length);
          buffer = larger;
        }
        raw.copy(buffer, length, offset, end);
        length = nextLength;
      }
      if (newline === -1) break;
      yield readFrame();
      length = 0;
      oversized = false;
      offset = newline + 1;
    }
  }
  if (length > 0 || oversized) yield readFrame();
}

function errorReply(code: number, message: string, id?: RequestId): Reply {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function resultReply(id: RequestId, result: Record<string, unknown>): Reply {
  return { jsonrpc: '2.0', id, result };
}

function toolResult(value: unknown, structured: boolean): Record<string, unknown> {
  const text = JSON.stringify(value ?? null);
  const data: unknown = JSON.parse(text);
  return {
    content: [{ type: 'text', text: typeof data === 'string' ? data : text }],
    ...(structured ? { structuredContent: isRecord(data) ? data : { value: data } } : {}),
  };
}

function toolError(error: unknown, structured: boolean): Record<string, unknown> {
  const message = isRecord(error) && typeof error.message === 'string' ? error.message : 'EchoPaper tool failed';
  const data: Record<string, unknown> = { message };
  if (isRecord(error) && typeof error.statusCode === 'number') data.statusCode = error.statusCode;
  return {
    content: [{ type: 'text', text: message }],
    isError: true,
    ...(structured ? { structuredContent: data } : {}),
  };
}

async function writeMessage(message: Reply | Reply[]): Promise<void> {
  let line = JSON.stringify(message);
  if (Buffer.byteLength(line) > MAX_MESSAGE_BYTES) {
    const error = errorReply(-32003, 'Response exceeds the 6 MiB MCP limit', Array.isArray(message) ? undefined : message.id);
    line = JSON.stringify(error);
    if (Buffer.byteLength(line) > MAX_MESSAGE_BYTES) line = JSON.stringify(errorReply(-32003, error.error!.message));
  }
  await new Promise<void>((resolve, reject) => {
    process.stdout.write(`${line}\n`, error => error ? reject(error) : resolve());
  });
}

export async function serveMcp(tools: Tool[], invoke: (name: string, args: unknown) => Promise<unknown>): Promise<void> {
  const toolNames = new Set(tools.map(tool => tool.name));
  const active = new Map<RequestId, { cancelled: boolean }>();
  const pending = new Set<Promise<void>>();
  let protocol: string | undefined;
  let initialized = false;
  let outputError: NodeJS.ErrnoException | undefined;

  function onOutputError(error: NodeJS.ErrnoException) {
    outputError ??= error;
    process.stdin.destroy();
  }

  function dispatch(message: unknown): DispatchResult {
    if (!isRecord(message) || message.jsonrpc !== '2.0') return errorReply(-32600, 'Invalid request');
    const { id, method, params } = message;
    if (typeof method !== 'string') {
      if ('result' in message || 'error' in message) return;
      return errorReply(-32600, 'Invalid request', isRequestId(id) ? id : undefined);
    }
    if (id === undefined) {
      if (method === 'notifications/initialized' && protocol) initialized = true;
      if (method === 'notifications/cancelled' && isRecord(params) && isRequestId(params.requestId)) {
        const call = active.get(params.requestId);
        if (call) call.cancelled = true;
      }
      return;
    }
    if (!isRequestId(id)) return errorReply(-32600, 'Invalid request ID');
    if (active.has(id)) return errorReply(-32600, 'Request ID is already in use', id);
    if (params !== undefined && !isRecord(params)) return errorReply(-32602, 'Parameters must be a JSON object', id);

    if (method === 'ping') return resultReply(id, {});
    if (method === 'initialize') {
      if (protocol) return errorReply(-32600, 'Already initialized', id);
      if (typeof params?.protocolVersion !== 'string' || !isRecord(params.capabilities) ||
          !isRecord(params.clientInfo) || typeof params.clientInfo.name !== 'string' || typeof params.clientInfo.version !== 'string') {
        return errorReply(-32602, 'Expected protocolVersion, capabilities, and clientInfo', id);
      }
      protocol = PROTOCOL_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOL_VERSIONS[0];
      return resultReply(id, { protocolVersion: protocol, capabilities: { tools: {} }, serverInfo: { name: 'echopaper', version: PLUGIN_VERSION } });
    }
    if (!initialized) return errorReply(-32002, 'Initialize the MCP session first', id);
    if (method === 'tools/list') return resultReply(id, { tools });
    if (method !== 'tools/call') return errorReply(-32601, 'Method not found', id);

    const name = params?.name;
    const args = params?.arguments;
    if (typeof name !== 'string' || !toolNames.has(name)) return errorReply(-32602, 'Unknown EchoPaper tool', id);
    if (args !== undefined && !isRecord(args)) return errorReply(-32602, 'Tool arguments must be a JSON object', id);
    if (active.size >= MAX_ACTIVE_CALLS || pending.size >= MAX_ACTIVE_CALLS) {
      return errorReply(-32001, 'EchoPaper is busy; retry after a tool finishes', id);
    }

    const call = { cancelled: false };
    const structured = protocol === '2025-11-25' || protocol === '2025-06-18';
    active.set(id, call);
    return Promise.resolve().then(async () => {
      if (call.cancelled) return;
      let result;
      try {
        const value = await invoke(name, args ?? {});
        if (call.cancelled) return;
        result = toolResult(value, structured);
      } catch (error) {
        if (call.cancelled) return;
        result = toolError(error, structured);
      }
      return resultReply(id, result);
    }).finally(() => active.delete(id));
  }

  function sendLater(result: Promise<Reply | Reply[] | undefined>) {
    const job = result.then(reply => reply && writeMessage(reply)).then(() => undefined)
      .catch(onOutputError).finally(() => pending.delete(job));
    pending.add(job);
  }

  process.stdout.on('error', onOutputError);
  try {
    for await (const message of readMessages()) {
      if (message === invalidFrame) {
        await writeMessage(errorReply(-32700, 'Invalid JSON message'));
      } else if (message === oversizedFrame) {
        await writeMessage(errorReply(-32003, 'Request exceeds the 6 MiB MCP limit'));
      } else if (Array.isArray(message)) {
        if (protocol !== '2025-03-26' || message.length === 0 || message.length > MAX_LEGACY_BATCH) {
          await writeMessage(errorReply(-32600, 'Unsupported JSON-RPC batch'));
          continue;
        }
        const responses = message.map(dispatch);
        if (responses.some(reply => reply instanceof Promise)) {
          sendLater(Promise.all(responses).then(all => {
            const replies = all.filter(reply => reply !== undefined);
            return replies.length ? replies : undefined;
          }));
        } else {
          const replies = responses.filter((reply): reply is Reply => reply !== undefined && !(reply instanceof Promise));
          if (replies.length) await writeMessage(replies);
        }
      } else {
        const reply = dispatch(message);
        if (reply instanceof Promise) sendLater(reply);
        else if (reply) await writeMessage(reply);
      }
    }
  } catch (error) {
    if (!outputError && (error as NodeJS.ErrnoException).code !== 'EPIPE') throw error;
  } finally {
    await Promise.all(pending);
    process.stdout.off('error', onOutputError);
  }
  if (outputError && outputError.code !== 'EPIPE') throw outputError;
}
