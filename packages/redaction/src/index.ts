// Secret redaction. Runs before anything is persisted and again before any
// content leaves the machine. Conservative on purpose: a missed hash is cheaper
// than a leaked key, but we do not want to mangle UUIDs and git SHAs.

export interface RedactionRule {
  name: string;
  pattern: RegExp;
}

export const RULES: RedactionRule[] = [
  { name: 'private-key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { name: 'aws-access-key', pattern: /\b(AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: 'github-token', pattern: /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{22,}\b/g },
  { name: 'anthropic-key', pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { name: 'openai-key', pattern: /\bsk-(proj-)?[A-Za-z0-9_-]{20,}\b/g },
  { name: 'slack-token', pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { name: 'google-api-key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: 'stripe-key', pattern: /\b(sk|pk|rk)_(live|test)_[A-Za-z0-9]{16,}\b/g },
  { name: 'jwt', pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  { name: 'url-credentials', pattern: /(?<=:\/\/)[^\s/:@]+:[^\s/@]+(?=@)/g },
  // KEY=value / key: "value" where the key name suggests a secret
  {
    name: 'assignment',
    // The value must look like a literal (has a digit, 12+ chars), not an identifier such as config.bot_token
    pattern: /\b([A-Za-z_][A-Za-z0-9_]*(?:secret|token|password|passwd|api[_-]?key|private[_-]?key|access[_-]?key)[A-Za-z0-9_]*)(\s*[:=]\s*["']?)((?=[^\s"',;()]*\d)[^\s"',;()]{12,})/gi,
  },
];

const HEX_OR_UUID = /^[0-9a-f-]+$/i;

function shannonEntropy(s: string): number {
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const c of counts.values()) {
    const p = c / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

// Long random-looking tokens that no rule above names. Skips hex/UUID/SHA and
// anything without both letters and digits, so hashes and words survive.
function redactHighEntropy(text: string, hits: Record<string, number>): string {
  // No '-' or '/' in the class: URL paths and slugs are long but not secrets.
  return text.replace(/\b[A-Za-z0-9_+=]{40,}\b/g, (tok) => {
    if (HEX_OR_UUID.test(tok)) return tok;
    if (!/[A-Za-z]/.test(tok) || !/[0-9]/.test(tok)) return tok;
    if (!/[a-z]/.test(tok) || !/[A-Z]/.test(tok)) return tok;
    if (shannonEntropy(tok) < 4.5) return tok;
    hits['high-entropy'] = (hits['high-entropy'] ?? 0) + 1;
    return '[REDACTED:high-entropy]';
  });
}

export interface RedactionResult {
  text: string;
  hits: Record<string, number>;
  total: number;
}

export function redact(text: string): RedactionResult {
  const hits: Record<string, number> = {};
  let out = text;
  for (const rule of RULES) {
    out = out.replace(rule.pattern, (...m) => {
      hits[rule.name] = (hits[rule.name] ?? 0) + 1;
      if (rule.name === 'assignment') return `${m[1]}${m[2]}[REDACTED:${rule.name}]`;
      return `[REDACTED:${rule.name}]`;
    });
  }
  out = redactHighEntropy(out, hits);
  const total = Object.values(hits).reduce((a, b) => a + b, 0);
  return { text: out, hits, total };
}

export function isExcludedRepository(repository: string | null, excluded: string[]): boolean {
  if (!repository) return false;
  return excluded.some((e) => repository === e || repository.startsWith(e.replace(/\/$/, '') + '/'));
}
