import OpenAI from "openai";
import { SERV_BASE_URL } from "./client.ts";

/**
 * SERV Graph Sharding: a graph is called like a model, with its gr_ id as the
 * model name and the run input as JSON in `instructions`. When an agent step
 * asks for one of our tools, the run pauses; we do the work and send the result
 * back, and the run carries on from the paused step.
 */

export interface GraphTool {
  name: string;
  description: string;
  /** JSON Schema of the arguments (strict: every property required, nullable where optional). */
  parameters: Record<string, unknown>;
  handler: (args: Record<string, unknown>) => Promise<unknown>;
}

export interface ToolCallRecord {
  name: string;
  args: Record<string, unknown>;
  result: unknown;
  ms: number;
}

export interface GraphRun<T> {
  graphId: string;
  /** The run id the console's Runs panel shows (x-openserv-request-id). */
  runId: string | null;
  output: T | null;
  text: string;
  toolCalls: ToolCallRecord[];
  ms: number;
  usage: { inputTokens: number; outputTokens: number };
}

export type GraphClient = OpenAI;

export function graphClient(apiKey: string, opts: { fetch?: typeof fetch; timeoutMs?: number } = {}): OpenAI {
  // A run makes several model calls in a row and may wait for our tools, so it takes longer than one completion.
  return new OpenAI({ apiKey, baseURL: SERV_BASE_URL, fetch: opts.fetch, timeout: opts.timeoutMs ?? 280_000, maxRetries: 0 });
}

type Item = { type?: string; name?: string; call_id?: string; arguments?: string };
type Resp = { id: string; output?: Item[]; output_text?: string; usage?: { input_tokens?: number; output_tokens?: number } };

/** A run may pause for tools at most 10 times. */
const MAX_PAUSES = 10;

export async function runGraph<T>(client: OpenAI, graphId: string, input: unknown, tools: GraphTool[] = []): Promise<GraphRun<T>> {
  const t0 = Date.now();
  const defs = tools.map((t) => ({ type: "function" as const, name: t.name, description: t.description, parameters: t.parameters, strict: true }));
  const byName = new Map(tools.map((t) => [t.name, t]));
  const calls: ToolCallRecord[] = [];
  const usage = { inputTokens: 0, outputTokens: 0 };
  const add = (r: Resp) => {
    usage.inputTokens += r.usage?.input_tokens ?? 0;
    usage.outputTokens += r.usage?.output_tokens ?? 0;
  };

  const first = await client.responses
    .create({ model: graphId, instructions: JSON.stringify(input), ...(defs.length ? { tools: defs } : {}) } as never)
    .withResponse();
  const runId = first.response.headers.get("x-openserv-request-id");
  let r = first.data as unknown as Resp;
  add(r);

  for (let pause = 0; ; pause++) {
    const asked = (r.output ?? []).filter((o) => o.type === "function_call");
    if (!asked.length) break;
    if (pause >= MAX_PAUSES) throw new Error(`graph ${graphId} asked for tools more than ${MAX_PAUSES} times`);
    const outputs = [];
    for (const call of asked) {
      const tool = byName.get(String(call.name));
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(call.arguments ?? "{}") as Record<string, unknown>;
      } catch {
        /* a malformed call gets an error result below */
      }
      const s = Date.now();
      const result = tool ? await tool.handler(args).catch((e: unknown) => ({ error: String((e as Error).message ?? e) })) : { error: `unknown tool ${call.name}` };
      calls.push({ name: String(call.name), args, result, ms: Date.now() - s });
      outputs.push({ type: "function_call_output", call_id: call.call_id, output: JSON.stringify(result) });
    }
    r = (await client.responses.create({ model: graphId, previous_response_id: r.id, input: outputs, ...(defs.length ? { tools: defs } : {}) } as never)) as unknown as Resp;
    add(r);
  }

  const text = r.output_text ?? "";
  let output: T | null = null;
  try {
    output = JSON.parse(text) as T;
  } catch {
    output = null;
  }
  return { graphId, runId, output, text, toolCalls: calls, ms: Date.now() - t0, usage };
}
