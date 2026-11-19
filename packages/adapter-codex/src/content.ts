import { object, string } from './jsonl.js';

export function text(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return value == null ? '' : JSON.stringify(value);
  return value.map((entry) => {
    const block = object(entry);
    if (['text', 'input_text', 'output_text'].includes(String(block.type))) return string(block.text) ?? '';
    if (['image', 'input_image', 'image_url', 'localImage'].includes(String(block.type))) return '[image]';
    return ''; // Never include reasoning blocks or image data.
  }).filter(Boolean).join('\n');
}

export function isMeta(content: string): boolean {
  return /^\s*(# AGENTS\.md instructions|<(?:environment_context|user_instructions|permissions instructions|external_codex_apps_open_page|turn_aborted|subagent_notification|collaboration_mode|INSTRUCTIONS)\b)/i.test(content);
}
