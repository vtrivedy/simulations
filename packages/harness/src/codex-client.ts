import { spawn } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export const DEFAULT_LUNA_MODEL = "gpt-6-luna";

export type ReasoningEffort = "low" | "medium" | "high" | "xhigh" | "max";

export interface CodexUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
}

export interface CodexCallResult<T> {
  ok: boolean;
  value: T | null;
  rawText: string;
  model: string;
  reasoningEffort: ReasoningEffort;
  latencyMs: number;
  attempts: number;
  /** Exact stdin of a successful retry, including the previous attempt's error. */
  acceptedPrompt?: string;
  usage: CodexUsage;
  error?: string;
}

export interface CodexClientOptions {
  model?: string;
  reasoningEffort?: ReasoningEffort;
  codexBin?: string;
  authFilePath?: string;
  timeoutMs?: number;
  maxRetries?: number;
  extraArgs?: string[];
  /** Optional custom invoker for deterministic unit testing without spawning codex. */
  customRunner?: CodexProcessRunner;
}

export interface CodexRunRequest {
  codexBin: string;
  args: string[];
  stdinText: string;
  cwd: string;
  env: Record<string, string | undefined>;
  timeoutMs: number;
  outputPath: string;
}

export interface CodexRunResponse {
  exitCode: number;
  stdout: string;
  stderr: string;
  outputText: string;
  timedOut: boolean;
}

export type CodexProcessRunner = (req: CodexRunRequest) => Promise<CodexRunResponse>;

export interface JsonValidationResult<T> {
  ok: boolean;
  value?: T;
  error?: string;
}

export type JsonValidator<T> = (parsed: unknown) => JsonValidationResult<T>;

function defaultProcessRunner(req: CodexRunRequest): Promise<CodexRunResponse> {
  return new Promise((resolve) => {
    const child = spawn(req.codexBin, req.args, {
      cwd: req.cwd,
      env: req.env,
      stdio: ["pipe", "pipe", "pipe"],
    });

    child.stdin.on("error", () => {
      // Ignore EPIPE if process exits early
    });
    child.stdin.end(req.stdinText, "utf-8");

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let timedOut = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => {
        if (!settled) child.kill("SIGKILL");
      }, 3000).unref();
    }, req.timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode: 127,
        stdout: Buffer.concat(stdoutChunks).toString("utf-8"),
        stderr: `${Buffer.concat(stderrChunks).toString("utf-8")}\n${err.message}`.trim(),
        outputText: "",
        timedOut,
      });
    });

    child.on("close", async (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      let outputText = "";
      try {
        outputText = await readFile(req.outputPath, "utf-8");
      } catch {
        outputText = "";
      }
      resolve({
        exitCode: code ?? (timedOut ? 124 : 1),
        stdout: Buffer.concat(stdoutChunks).toString("utf-8"),
        stderr: Buffer.concat(stderrChunks).toString("utf-8"),
        outputText,
        timedOut,
      });
    });
  });
}

function emptyUsage(): CodexUsage {
  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
  };
}

function addUsage(acc: CodexUsage, next: CodexUsage): CodexUsage {
  return {
    inputTokens: acc.inputTokens + next.inputTokens,
    cachedInputTokens: acc.cachedInputTokens + next.cachedInputTokens,
    outputTokens: acc.outputTokens + next.outputTokens,
    reasoningOutputTokens: acc.reasoningOutputTokens + next.reasoningOutputTokens,
  };
}

export function parseCodexEvents(stdout: string): {
  usage: CodexUsage;
  lastAgentMessage: string;
  errors: string[];
} {
  let usage = emptyUsage();
  let lastAgentMessage = "";
  const errors: string[] = [];

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.startsWith("{")) continue;
    try {
      const ev = JSON.parse(line) as Record<string, unknown>;
      if (ev.type === "turn.completed" && ev.usage && typeof ev.usage === "object") {
        const u = ev.usage as Record<string, unknown>;
        usage = addUsage(usage, {
          inputTokens: Number(u.input_tokens ?? 0) || 0,
          cachedInputTokens: Number(u.cached_input_tokens ?? 0) || 0,
          outputTokens: Number(u.output_tokens ?? 0) || 0,
          reasoningOutputTokens: Number(u.reasoning_output_tokens ?? 0) || 0,
        });
      } else if (ev.type === "item.completed" && ev.item && typeof ev.item === "object") {
        const item = ev.item as Record<string, unknown>;
        if (item.type === "agent_message" && typeof item.text === "string") {
          lastAgentMessage = item.text;
        }
      } else if (ev.type === "error" || ev.type === "turn.failed") {
        const msg =
          typeof ev.message === "string"
            ? ev.message
            : ev.error
              ? JSON.stringify(ev.error)
              : JSON.stringify(ev);
        errors.push(msg);
      }
    } catch {
      // Ignore non-JSON log lines
    }
  }

  return { usage, lastAgentMessage, errors };
}

/**
 * Extracts a JSON object from raw model text, handling accidental markdown code fences.
 */
export function extractJsonCandidate(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) return trimmed;
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    return fenceMatch[1].trim();
  }
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

export class CodexJsonClient {
  readonly model: string;
  readonly reasoningEffort: ReasoningEffort;
  readonly codexBin: string;
  readonly authFilePath: string;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly extraArgs: string[];
  private readonly runner: CodexProcessRunner;

  constructor(options: CodexClientOptions = {}) {
    this.model = options.model ?? DEFAULT_LUNA_MODEL;
    this.reasoningEffort = options.reasoningEffort ?? "low";
    this.codexBin = options.codexBin ?? "codex";
    this.authFilePath =
      options.authFilePath ??
      (process.env.CODEX_HOME
        ? join(process.env.CODEX_HOME, "auth.json")
        : join(homedir(), ".codex", "auth.json"));
    this.timeoutMs = options.timeoutMs ?? 90_000;
    this.maxRetries = options.maxRetries ?? 2;
    this.extraArgs = options.extraArgs ?? [];
    this.runner = options.customRunner ?? defaultProcessRunner;
  }

  /**
   * Executes `codex exec` with an isolated per-call temp CODEX_HOME directory so multiple
   * parallel agents can invoke GPT-6-Luna concurrently without auth/SQLite lock contention.
   */
  async callStructured<T>(params: {
    prompt: string;
    jsonSchema: Record<string, unknown>;
    validate?: JsonValidator<T>;
  }): Promise<CodexCallResult<T>> {
    const startedAt = Date.now();
    let totalUsage = emptyUsage();
    let lastRaw = "";
    let lastError = "";
    const totalAttempts = 1 + this.maxRetries;

    for (let attempt = 1; attempt <= totalAttempts; attempt++) {
      const workDir = await mkdtemp(join(tmpdir(), "gw-codex-turn-"));
      try {
        const codexHome = join(workDir, "codex_home");
        await mkdir(codexHome, { recursive: true, mode: 0o700 });

        // Copy auth.json into isolated CODEX_HOME when available (skip in custom mock runs if absent)
        if (!this.runner || this.runner === defaultProcessRunner) {
          const targetAuth = join(codexHome, "auth.json");
          await copyFile(this.authFilePath, targetAuth);
          await chmod(targetAuth, 0o600);
        }

        const schemaPath = join(workDir, "schema.json");
        const outputPath = join(workDir, "output.json");
        await writeFile(schemaPath, JSON.stringify(params.jsonSchema), "utf-8");

        const effectivePrompt =
          attempt === 1
            ? params.prompt
            : `${params.prompt}\n\n[RETRY ${attempt}/${totalAttempts}] Your previous response was invalid (${lastError}). Return ONLY a single valid JSON object matching the exact output schema. Do NOT invoke any tools or shell commands.`;

        const args = [
          "exec",
          "-m",
          this.model,
          "-c",
          `model_reasoning_effort="${this.reasoningEffort}"`,
          "--ephemeral",
          "--skip-git-repo-check",
          "--ignore-user-config",
          "--ignore-rules",
          "-s",
          "read-only",
          "--output-schema",
          schemaPath,
          "-o",
          outputPath,
          "--json",
          ...this.extraArgs,
          "-",
        ];

        const cleanEnv: Record<string, string | undefined> = { ...process.env };
        delete cleanEnv.CODEX_AUTH_JSON_B64;
        cleanEnv.CODEX_HOME = codexHome;

        const res = await this.runner({
          codexBin: this.codexBin,
          args,
          stdinText: effectivePrompt,
          cwd: workDir,
          env: cleanEnv,
          timeoutMs: this.timeoutMs,
          outputPath,
        });

        const parsedEvents = parseCodexEvents(res.stdout);
        totalUsage = addUsage(totalUsage, parsedEvents.usage);

        const rawCandidate = (res.outputText || parsedEvents.lastAgentMessage || "").trim();
        lastRaw = rawCandidate;

        if (res.timedOut) {
          lastError = `codex exec timed out after ${this.timeoutMs}ms`;
          continue;
        }
        if (res.exitCode !== 0 && !rawCandidate) {
          const eventErr = parsedEvents.errors.join("; ");
          lastError =
            eventErr ||
            `codex exec exited with code ${res.exitCode}: ${res.stderr.slice(-300).trim()}`;
          continue;
        }

        const jsonStr = extractJsonCandidate(rawCandidate);
        if (!jsonStr) {
          lastError = "empty response from codex exec";
          continue;
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(jsonStr);
        } catch (err) {
          lastError = `JSON parse error: ${err instanceof Error ? err.message : String(err)}`;
          continue;
        }

        if (params.validate) {
          const check = params.validate(parsed);
          if (!check.ok) {
            lastError = `schema validation failed: ${check.error ?? "unknown error"}`;
            continue;
          }
          return {
            ok: true,
            value: check.value as T,
            rawText: rawCandidate,
            model: this.model,
            reasoningEffort: this.reasoningEffort,
            latencyMs: Date.now() - startedAt,
            attempts: attempt,
            ...(attempt > 1 ? { acceptedPrompt: effectivePrompt } : {}),
            usage: totalUsage,
          };
        }

        return {
          ok: true,
          value: parsed as T,
          rawText: rawCandidate,
          model: this.model,
          reasoningEffort: this.reasoningEffort,
          latencyMs: Date.now() - startedAt,
          attempts: attempt,
          ...(attempt > 1 ? { acceptedPrompt: effectivePrompt } : {}),
          usage: totalUsage,
        };
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      } finally {
        await rm(workDir, { recursive: true, force: true }).catch(() => {});
      }
    }

    return {
      ok: false,
      value: null,
      rawText: lastRaw,
      model: this.model,
      reasoningEffort: this.reasoningEffort,
      latencyMs: Date.now() - startedAt,
      attempts: totalAttempts,
      usage: totalUsage,
      error: lastError || "unknown codex exec failure",
    };
  }
}
