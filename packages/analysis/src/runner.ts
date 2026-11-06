// LLM runners. Two options, both chosen by config:
//  - claude-cli: `claude -p` with structured output. Uses the developer's own
//    Claude Code login, so no API key is needed.
//  - anthropic-api: Messages API with ANTHROPIC_API_KEY.
// Both receive already-redacted text; redaction is enforced again here so no
// code path can send raw content.
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { redact } from '@inner-thoughts/redaction';

export interface LlmRequest {
  system: string;
  user: string;
  schema: unknown;
  model: string;
}

export interface LlmResponse {
  json: unknown;
  model: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number | null;
}

export interface LlmRunner {
  kind: string;
  complete(req: LlmRequest): Promise<LlmResponse>;
}

export interface RunnerConfig {
  runner: 'claude-cli' | 'anthropic-api';
  logDir?: string; // every outbound payload is written here (PRD: "what was sent")
}

function logOutbound(dir: string | undefined, req: LlmRequest): void {
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${req.model}.txt`);
  fs.writeFileSync(file, `--- SYSTEM ---\n${req.system}\n\n--- USER ---\n${req.user}\n`);
}

function sanitize(req: LlmRequest): LlmRequest {
  return { ...req, system: redact(req.system).text, user: redact(req.user).text };
}

class ClaudeCliRunner implements LlmRunner {
  kind = 'claude-cli';
  constructor(private logDir?: string) {}

  complete(raw: LlmRequest): Promise<LlmResponse> {
    const req = sanitize(raw);
    logOutbound(this.logDir, req);
    const args = [
      '-p',
      '--output-format', 'json',
      '--model', req.model,
      '--no-session-persistence',
      '--tools', '',
      '--system-prompt', req.system,
      '--json-schema', JSON.stringify(req.schema),
    ];
    return new Promise((resolve, reject) => {
      const child = spawn('claude', args, { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' } });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (err += d));
      child.on('error', reject);
      child.on('close', (code) => {
        if (code !== 0) return reject(new Error(`claude -p exited ${code}: ${err.slice(0, 500)}`));
        try {
          const res = JSON.parse(out) as {
            is_error: boolean;
            result: string;
            total_cost_usd?: number;
            usage?: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
            modelUsage?: Record<string, unknown>;
          };
          if (res.is_error) return reject(new Error(`claude -p error: ${res.result}`));
          const u = res.usage;
          resolve({
            json: JSON.parse(res.result),
            model: Object.keys(res.modelUsage ?? {})[0] ?? req.model,
            tokensIn: (u?.input_tokens ?? 0) + (u?.cache_read_input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0),
            tokensOut: u?.output_tokens ?? 0,
            costUsd: res.total_cost_usd ?? null,
          });
        } catch (e) {
          reject(new Error(`claude -p returned unparseable output: ${(e as Error).message}\n${out.slice(0, 300)}`));
        }
      });
      child.stdin.end(req.user);
    });
  }
}

class AnthropicApiRunner implements LlmRunner {
  kind = 'anthropic-api';
  constructor(private apiKey: string, private logDir?: string) {}

  async complete(raw: LlmRequest): Promise<LlmResponse> {
    const req = sanitize(raw);
    logOutbound(this.logDir, req);
    const body = {
      model: req.model,
      max_tokens: 4096,
      system: req.system,
      messages: [{ role: 'user', content: req.user }],
      tools: [{ name: 'emit', description: 'Emit the structured result.', input_schema: req.schema }],
      tool_choice: { type: 'tool', name: 'emit' },
    };
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': this.apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error(`Anthropic API ${r.status}: ${(await r.text()).slice(0, 300)}`);
    const data = (await r.json()) as { content: Array<{ type: string; input?: unknown }>; usage: { input_tokens: number; output_tokens: number }; model: string };
    const tool = data.content.find((c) => c.type === 'tool_use');
    if (!tool) throw new Error('Anthropic API returned no tool_use block');
    return { json: tool.input, model: data.model, tokensIn: data.usage.input_tokens, tokensOut: data.usage.output_tokens, costUsd: null };
  }
}

export function createRunner(cfg: RunnerConfig): LlmRunner {
  if (cfg.runner === 'anthropic-api') {
    const key = process.env.ANTHROPIC_API_KEY;
    if (!key) throw new Error('runner anthropic-api needs ANTHROPIC_API_KEY');
    return new AnthropicApiRunner(key, cfg.logDir);
  }
  return new ClaudeCliRunner(cfg.logDir);
}
