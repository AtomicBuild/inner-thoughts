import { describe, it, expect } from 'vitest';
import { redact, redactJson, isExcludedRepository } from './index.js';

describe('redact', () => {
  it('masks known key formats', () => {
    const r = redact(
      [
        'aws AKIAIOSFODNN7EXAMPLE',
        'gh ghp_abcdefghijklmnopqrstuvwxyz0123456789ABCD',
        'ant sk-ant-api03-abcdefghijklmnopqrstuvwxyz',
        'slack xoxb-123456789012-abcdefghij',
        'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
      ].join('\n'),
    );
    expect(r.text).not.toMatch(/AKIA|ghp_|sk-ant|xoxb|eyJ/);
    expect(r.hits['aws-access-key']).toBe(1);
    expect(r.hits['jwt']).toBe(1);
  });

  it('masks assignments to secret-like names but keeps the name', () => {
    const r = redact('DATABASE_PASSWORD=hunter2hunter2\nSTRIPE_SECRET: "abc123def456"');
    expect(r.text).toContain('DATABASE_PASSWORD=[REDACTED:assignment]');
    expect(r.text).toContain('STRIPE_SECRET: "[REDACTED:assignment]');
  });

  it('masks credentials in URLs', () => {
    expect(redact('postgres://user:s3cret@localhost:5432/db').text).toBe(
      'postgres://[REDACTED:url-credentials]@localhost:5432/db',
    );
  });

  it('keeps hashes, uuids and normal prose', () => {
    const text =
      'commit 3f2a9c1e8b7d6a5f4e3d2c1b0a9f8e7d6c5b4a39 session 1b4ebdf5-92a6-4ed8-8470-025f63d288e7 ' +
      'the quick brown fox jumps over the lazy dog many times today';
    const r = redact(text);
    expect(r.text).toBe(text);
    expect(r.total).toBe(0);
  });

  it('keeps identifiers assigned to secret-like names and long slugs', () => {
    const text = 'slack_token=config.bot_oauth_token\naccess_token = refresh_token_if_needed(credential_id)\n' +
      'https://linear.app/org/issue/THI-328/two-sqlalchemy-sessions-in-one-process-force-session-to-b';
    expect(redact(text).total).toBe(0);
  });

  it('masks long high-entropy mixed tokens', () => {
    const r = redact('token Qm9vazIzNDU2Nzg5MGFiY2RlZkdISUpLTE1OT1BRUlNU9zX2y');
    expect(r.hits['high-entropy']).toBe(1);
  });
});

describe('redact: shapes found in transcripts', () => {
  it.each([
    ['short password', 'password: hunter2'],
    ['bare secret key', 'secret: abc123def456ghi'],
    ['password without digits', 'DB_PASSWORD=correcthorsebatterystaple'],
    ['bearer header', 'Authorization: Bearer abcdef1234567890abcdef1234'],
    ['gitlab token', 'glpat-' + 'x1Y2z3A4b5C6d7E8f9G0'],
    ['stripe webhook secret', 'whsec_' + 'abc123def456ghi789jkl'],
  ])('masks a %s', (_name, text) => {
    expect(redact(text).total).toBeGreaterThan(0);
  });

  it('keeps the header name of a bearer token', () => {
    expect(redact('Authorization: Bearer abcdef1234567890abcdef1234').text).toBe('Authorization: Bearer [REDACTED:bearer]');
  });

  it('keeps type names and references next to password keys', () => {
    expect(redact('password: string\npassword = config.db.password\nPASSWORD=${DB_PASSWORD}').total).toBe(0);
  });
});

describe('redactJson', () => {
  it('masks quoted secrets inside JSON strings and keeps the JSON valid', () => {
    const input = JSON.stringify({ command: 'export API_TOKEN="abc123def456ghi789" && curl x', content: 'STRIPE_SECRET="whsec_abc123def456ghi789jkl"' });
    const r = redactJson(input);
    expect(r.total).toBe(2);
    const out = JSON.parse(r.text);
    expect(out.command).toBe('export API_TOKEN="[REDACTED:assignment]" && curl x');
    expect(out.content).not.toContain('whsec_');
  });

  it('returns the input unchanged when nothing matches, and redacts non-JSON as text', () => {
    const input = '{"file_path": "/a/b.ts"}';
    expect(redactJson(input).text).toBe(input);
    expect(redactJson('API_TOKEN=abc123def456ghi789').total).toBe(1);
  });
});

describe('isExcludedRepository', () => {
  it('matches exact and nested paths', () => {
    expect(isExcludedRepository('/a/secret', ['/a/secret'])).toBe(true);
    expect(isExcludedRepository('/a/secret/sub', ['/a/secret/'])).toBe(true);
    expect(isExcludedRepository('/a/secretive', ['/a/secret'])).toBe(false);
    expect(isExcludedRepository(null, ['/a'])).toBe(false);
  });
});
