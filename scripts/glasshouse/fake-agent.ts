#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off -- A standalone ACP process; it loads no app code.
// A free ACP agent whose prompts are its script. It records every message and answer it is sent
// in the file named by its first argument, so a check can prove what really reached the agent.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeReadline from "node:readline";

/** What a prompt makes the agent do, in this order. Any other prompt gets a one-line reply. */
export const PROMPTS = {
  command: "Ask to run a command",
  file: "Ask to edit a file",
  question: "Ask a question",
  change: "Change a file",
  work: "keep working",
  brief: "take a moment",
  fail: "Fail this turn",
} as const;
export const COMMAND = "pnpm run reminders:test -- --device simulator";
export const FILE = "src/reminders/schedule.ts";
export const QUESTION = "How should the release notes be grouped?";
export const CHOICES = ["By feature", "By date", "By platform"] as const;
export const CHANGED_FILE = "CHANGES.md";

export interface AgentLogEntry {
  readonly type: "prompt" | "answer";
  /** The user's text, without what T3 adds around it. */
  readonly prompt: string;
  /** The content types of the message, such as `text` and `image`. */
  readonly kinds: ReadonlyArray<string>;
  /** The result the agent was sent, for an answer. */
  readonly value?: unknown;
}

interface Message {
  readonly id?: string | number;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
  readonly result?: unknown;
}

const MODEL = "scripted";

function runAgent(logPath: string) {
  const sessions = new Map<string, { readonly cwd: string; cancel?: (() => void) | undefined }>();
  const requests = new Map<string, (result: unknown) => void>();
  let nextRequest = 1;
  const send = (message: object) =>
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const record = (entry: AgentLogEntry) =>
    NodeFS.appendFileSync(logPath, `${JSON.stringify(entry)}\n`);

  async function prompt(
    sessionId: string,
    content: ReadonlyArray<{ readonly type: string; readonly text?: string }>,
  ) {
    const parts = content.map((part) => part.text ?? "");
    const kinds = content.map((part) => part.type);
    const session = sessions.get(sessionId);
    if (!session) throw new Error("Unknown session");
    const { cwd } = session;
    const all = parts.join("\n");
    // T3 wraps the first message in its own instructions and tags what the user wrote.
    const text = (/<user_request>([\s\S]*?)<\/user_request>/.exec(all)?.[1] ?? all)
      .replace(/<([a-z][\w-]*)>[\s\S]*?<\/\1>/g, "")
      .trim();
    record({ type: "prompt", prompt: text, kinds });
    const update = (value: object) =>
      send({ method: "session/update", params: { sessionId, update: value } });
    const say = (value: string) =>
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: value } });
    const cancelled = Promise.withResolvers<"cancelled">();
    session.cancel = () => cancelled.resolve("cancelled");
    const ask = async (method: string, params: object) => {
      const id = `agent-${nextRequest++}`;
      const answered = new Promise<unknown>((resolve) => requests.set(id, resolve));
      send({ id, method, params: { sessionId, ...params } });
      const answer = await Promise.race([answered, cancelled.promise]);
      requests.delete(id);
      if (answer !== "cancelled") record({ type: "answer", prompt: text, kinds, value: answer });
      return answer;
    };
    const permission = (title: string, kind: "execute" | "edit", detail: string) => {
      const toolCall = {
        toolCallId: NodeCrypto.randomUUID(),
        title,
        kind,
        status: "pending",
        rawInput: kind === "execute" ? { command: detail } : { path: detail },
        ...(kind === "edit" ? { locations: [{ path: detail }] } : {}),
        content: [{ type: "content", content: { type: "text", text: detail } }],
      };
      update({ sessionUpdate: "tool_call", ...toolCall });
      return ask("session/request_permission", {
        toolCall,
        options: [
          { optionId: "allow-once", name: "Approve", kind: "allow_once" },
          { optionId: "allow-always", name: "Always allow", kind: "allow_always" },
          { optionId: "reject-once", name: "Decline", kind: "reject_once" },
        ],
      });
    };
    const is = (name: keyof typeof PROMPTS) => text.includes(PROMPTS[name]);

    if (is("command")) await permission(COMMAND, "execute", COMMAND);
    if (is("file")) await permission(`Edit ${FILE}`, "edit", FILE);
    if (is("question")) {
      await ask("elicitation/create", {
        mode: "form",
        message: QUESTION,
        requestedSchema: {
          type: "object",
          properties: {
            grouping: { type: "string", title: "Grouping", description: QUESTION, enum: CHOICES },
            grouping_other: { type: "string", title: "Other" },
          },
        },
      });
    }
    if (is("change")) NodeFS.writeFileSync(`${cwd}/${CHANGED_FILE}`, "# Changes\n\nOne line.\n");
    if (is("brief")) {
      say("Nearly done.");
      await Promise.race([new Promise((resolve) => setTimeout(resolve, 5_000)), cancelled.promise]);
    }
    if (is("fail")) throw new Error("The scripted turn failed.");
    if (is("work")) {
      say("Still running the long job.");
      await cancelled.promise;
    } else {
      say(`Done: ${text.split("\n", 1)[0]}`);
    }
    session.cancel = undefined;
    return { stopReason: "end_turn" };
  }

  async function handle({ method, params = {} }: Message): Promise<unknown> {
    const sessionId = String(params.sessionId);
    switch (method) {
      case "initialize":
        return {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { image: true, audio: false, embeddedContext: true },
          },
          authMethods: [],
          agentInfo: { name: "glasshouse-fake-agent", version: "1" },
        };
      case "session/new":
      case "session/load": {
        const id = method === "session/load" ? sessionId : NodeCrypto.randomUUID();
        sessions.set(id, { cwd: typeof params.cwd === "string" ? params.cwd : process.cwd() });
        return {
          ...(method === "session/new" ? { sessionId: id } : {}),
          models: {
            currentModelId: MODEL,
            availableModels: [{ modelId: MODEL, name: "Scripted" }],
          },
        };
      }
      case "session/prompt": {
        const parts = Array.isArray(params.prompt) ? params.prompt : [];
        return prompt(sessionId, parts);
      }
      case "session/close":
        sessions.delete(sessionId);
        return {};
      case "session/set_model":
      case "session/set_mode":
      case "authenticate":
        return {};
      default:
        throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
    }
  }

  NodeReadline.createInterface({ input: process.stdin }).on("line", (line) => {
    if (!line.trim()) return;
    const message = JSON.parse(line) as Message;
    if (message.method === undefined) {
      requests.get(String(message.id))?.(message.result);
      return;
    }
    if (message.id === undefined) {
      if (message.method === "session/cancel") {
        sessions.get(String(message.params?.sessionId))?.cancel?.();
      }
      return;
    }
    const { id } = message;
    handle(message).then(
      (result) => send({ id, result }),
      (error: Error & { code?: number }) =>
        send({ id, error: { code: error.code ?? -32603, message: error.message } }),
    );
  });
}

if (import.meta.main) runAgent(process.argv[2] ?? "/dev/null");
