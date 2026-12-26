import type { AgentEvent } from '@ari/contracts/agent-event'
import { StreamContent } from './content-split'
import { parseDsmlToolCalls } from './dsml'
import {
  describeFailure,
  faultMessage,
  guardStream,
  MAX_ERROR_BODY_CHARS,
  withIdleDeadline,
  withRetry,
  type StreamFetch,
} from './http-retry'

/**
 * OpenAI-compatible chat-completions streaming client. Works with any
 * `/v1/chat/completions` endpoint (OpenAI, routers, local gateways).
 * Transport is injected so tests replay recorded SSE fixtures.
 */

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  /** Staged images attached to a user turn; sent as multimodal content parts. */
  images?: ChatImage[]
  toolCallId?: string
  /** Assistant tool calls to echo back in multi-turn tool flows. */
  toolCalls?: { id: string; name: string; argsJson: string }[]
}

/** One staged image as base64 bytes for a multimodal request part. */
export interface ChatImage {
  dataBase64: string
  mimeType: string
}

/**
 * Renders a message's content for the OpenAI-compat wire format: plain text
 * when imageless, multimodal parts otherwise. Images bypass the text-only
 * history helpers elsewhere, which keep reading `content` alone.
 */
export function openaiMessageContent(
  message: Pick<ChatMessage, 'content' | 'images'>,
): string | { type: string; text?: string; image_url?: { url: string } }[] {
  if (!message.images || message.images.length === 0) return message.content
  const parts: { type: string; text?: string; image_url?: { url: string } }[] = []
  if (message.content.length > 0) parts.push({ type: 'text', text: message.content })
  for (const image of message.images) {
    parts.push({
      type: 'image_url',
      image_url: { url: `data:${image.mimeType};base64,${image.dataBase64}` },
    })
  }
  return parts
}

/**
 * OpenAI's `tool` role carries text only, so images a tool returned are moved
 * into the one turn that can carry them: a user message after the result.
 * Those messages wait for the end of a run of tool results, because the
 * results of parallel tool calls must directly follow their assistant turn.
 * Everything else is left exactly as it was.
 */
export function splitToolImages(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = []
  let deferred: ChatMessage[] = []
  for (const message of messages) {
    if (message.role !== 'tool') {
      out.push(...deferred, message)
      deferred = []
    } else if (message.images && message.images.length > 0) {
      out.push({ ...message, images: undefined })
      deferred.push({
        role: 'user',
        content: message.toolCallId
          ? `Image returned by tool call ${message.toolCallId}.`
          : 'Image returned by a tool call above.',
        images: message.images,
      })
    } else {
      out.push(message)
    }
  }
  return [...out, ...deferred]
}

/** One function advertised to an OpenAI-compat endpoint. */
export interface ChatTool {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export interface ChatRequest {
  baseUrl: string
  apiKey: string | null
  model: string
  messages: ChatMessage[]
  /** Function schemas. Absent or empty means the request advertises none. */
  tools?: ChatTool[]
  headers?: Record<string, string>
  signal?: AbortSignal
  /** OpenAI / xAI reasoning depth; omitted when the session left the default. */
  reasoningEffort?: string | null
}

/**
 * Transport seam. Resolves once the response headers are in: `body` streams
 * SSE payload lines on success, and a failed attempt carries the endpoint's
 * own error text instead.
 */
export type SseFetch = StreamFetch

/** One attempt, no retrying — {@link defaultSseFetch} wraps it in backoff. */
const sseFetchOnce: SseFetch = async (url, init) => {
  const response = await fetch(url, init)
  const retryAfter = response.headers.get('retry-after')
  if (!response.body || response.status >= 400) {
    // Reading the body both surfaces the endpoint's explanation and releases
    // the socket, which discarding an unconsumed stream would leak.
    const errorBody = await response.text().catch(() => '')
    return {
      body: null,
      status: response.status,
      statusText: response.statusText,
      errorBody: errorBody.slice(0, MAX_ERROR_BODY_CHARS),
      retryAfter,
    }
  }
  return {
    body: withIdleDeadline(readSseLines(response.body)),
    status: response.status,
    statusText: response.statusText,
    retryAfter,
  }
}

export const defaultSseFetch: SseFetch = withRetry(sseFetchOnce)

/** Converts a byte stream into SSE `data:` payload lines. */
async function* readSseLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let index = buffer.indexOf('\n')
    while (index !== -1) {
      const line = buffer.slice(0, index).replace(/\r$/, '')
      buffer = buffer.slice(index + 1)
      if (line.startsWith('data:')) yield line.slice(5).trim()
      index = buffer.indexOf('\n')
    }
  }
}

interface StreamChunk {
  choices?: {
    delta?: {
      content?: string
      reasoning_content?: string
      /** OpenRouter and some reasoner proxies use `reasoning` instead. */
      reasoning?: string
      tool_calls?: {
        index: number
        id?: string
        function?: { name?: string; arguments?: string }
      }[]
    }
  }[]
  usage?: { prompt_tokens?: number; completion_tokens?: number }
}

/**
 * Streams one chat completion, yielding normalized AgentEvents. Tool-call
 * argument deltas are accumulated per index and emitted as a single
 * tool-started when the call completes.
 */
export async function* streamChatCompletion(
  request: ChatRequest,
  sseFetch: SseFetch = defaultSseFetch,
): AsyncGenerator<AgentEvent, void, undefined> {
  const url = `${request.baseUrl.replace(/\/$/, '')}/chat/completions`
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...request.headers,
  }
  if (request.apiKey) headers['authorization'] = `Bearer ${request.apiKey}`

  let response
  try {
    response = await sseFetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: request.model,
        messages: splitToolImages(request.messages).map((m) => ({
          role: m.role,
          content: openaiMessageContent(m),
          ...(m.toolCallId ? { tool_call_id: m.toolCallId } : {}),
          ...(m.toolCalls
            ? {
                tool_calls: m.toolCalls.map((t) => ({
                  id: t.id,
                  type: 'function',
                  function: { name: t.name, arguments: t.argsJson },
                })),
              }
            : {}),
        })),
        stream: true,
        stream_options: { include_usage: true },
        ...(request.reasoningEffort
          ? {
              reasoning_effort: request.reasoningEffort,
              reasoning: { effort: request.reasoningEffort },
            }
          : {}),
        ...(request.tools && request.tools.length > 0
          ? {
              tools: request.tools.map((tool) => ({
                type: 'function',
                function: {
                  name: tool.name,
                  description: tool.description,
                  parameters: tool.parameters,
                },
              })),
              tool_choice: 'auto',
            }
          : {}),
      }),
      signal: request.signal,
    })
  } catch (e) {
    yield { type: 'error', message: `endpoint unreachable: ${String(e)}`, rawJson: null }
    yield { type: 'done' }
    return
  }

  if (!response.body || response.status >= 400) {
    yield {
      type: 'error',
      message: describeFailure(response),
      rawJson: response.errorBody ?? null,
    }
    yield { type: 'done' }
    return
  }

  const pendingTools = new Map<number, { id: string; name: string; args: StreamedArgs }>()
  let inputTokens = 0
  let outputTokens = 0
  let sawNativeTool = false
  let streamFault: unknown = null
  const content = new StreamContent()

  for await (const raw of guardStream(response.body, (error) => (streamFault = error))) {
    const data = raw.startsWith('data:') ? raw.slice(5).trim() : raw.trim()
    if (data.length === 0) continue
    if (data === '[DONE]') break
    let chunk: StreamChunk
    try {
      chunk = JSON.parse(data) as StreamChunk
    } catch {
      continue
    }
    const choice = chunk.choices?.[0]
    const delta = choice?.delta
    if (delta?.content) {
      for (const event of content.push(delta.content)) yield event
    }
    const reasoning = delta?.reasoning_content ?? delta?.reasoning
    if (reasoning) yield { type: 'thinking-delta', text: reasoning }
    for (const call of delta?.tool_calls ?? []) {
      const entry = pendingTools.get(call.index) ?? { id: '', name: '', args: new StreamedArgs() }
      if (call.id) entry.id = call.id
      if (call.function?.name) entry.name = call.function.name
      if (call.function?.arguments) entry.args.push(call.function.arguments)
      pendingTools.set(call.index, entry)
      // Emit as soon as the name is known and args look complete-ish; the
      // agent loop re-parses strictly anyway.
      if (entry.name && entry.args.complete()) {
        pendingTools.delete(call.index)
        sawNativeTool = true
        yield {
          type: 'tool-started',
          callId: entry.id || `call_${call.index}`,
          name: entry.name,
          argsJson: entry.args.text,
        }
      }
    }
    if (chunk.usage) {
      inputTokens = chunk.usage.prompt_tokens ?? inputTokens
      outputTokens = chunk.usage.completion_tokens ?? outputTokens
    }
  }

  // A stream that broke mid-flight has emitted whatever arrived; the round
  // still failed, so no half-parsed tool call is flushed from it.
  if (streamFault !== null) {
    if (request.signal?.aborted !== true) {
      yield {
        type: 'error',
        message: `endpoint stream interrupted: ${faultMessage(streamFault)}`,
        rawJson: null,
      }
    }
    yield { type: 'done' }
    return
  }

  // Flush any tools whose argument stream never looked complete.
  for (const [index, entry] of pendingTools) {
    sawNativeTool = true
    yield {
      type: 'tool-started',
      callId: entry.id || `call_${index}`,
      name: entry.name,
      argsJson: entry.args.text,
    }
  }

  const leftover = content.end()
  for (const event of leftover.events) yield event
  if (!sawNativeTool && leftover.dsml !== null) {
    const recovered = parseDsmlToolCalls(leftover.dsml)
    for (const [i, call] of recovered.entries()) {
      yield {
        type: 'tool-started',
        callId: `dsml_${i}`,
        name: call.name,
        argsJson: JSON.stringify(call.args),
      }
    }
  }

  yield { type: 'usage', inputTokens, outputTokens, costUsd: null }
  yield { type: 'done' }
}

/**
 * The arguments of one tool call as they stream in. Parsing the whole text at
 * every delta costs time in the square of its length, seconds for a call that
 * writes a large file. So each delta is read once, and the text is parsed only
 * when its brackets and quotes have closed.
 */
class StreamedArgs {
  text = ''
  #depth = 0
  #inString = false
  #escaped = false
  /** A top-level object, array or string has ended. */
  #closed = false
  #broken = false

  push(delta: string): void {
    this.text += delta
    for (let i = 0; i < delta.length; i++) {
      const char = delta[i]
      if (this.#inString) {
        if (this.#escaped) this.#escaped = false
        else if (char === '\\') this.#escaped = true
        else if (char === '"') this.#inString = false
      } else if (char === '"') this.#inString = true
      else if (char === '{' || char === '[') this.#depth++
      else if (char === '}' || char === ']') this.#depth--
      else continue
      if (this.#depth <= 0 && !this.#inString) this.#closed = true
    }
  }

  /** True once the text is one whole JSON value. */
  complete(): boolean {
    if (this.#broken || this.#inString || this.#depth > 0) return false
    try {
      JSON.parse(this.text)
      return true
    } catch {
      // A value that has ended and does not parse stays wrong, whatever follows.
      this.#broken = this.#closed
      return false
    }
  }
}
