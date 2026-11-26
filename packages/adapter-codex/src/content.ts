import { asObject, nonEmptyString } from './jsonl.js';

const TEXT_BLOCKS = ['text', 'input_text', 'output_text'];
const IMAGE_BLOCKS = ['image', 'input_image', 'image_url', 'localImage'];

// Plain text of a message body: a string, or content blocks joined by newline.
// Images become "[image]"; reasoning blocks and image data are never included.
export function blockText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return value == null ? '' : JSON.stringify(value);
  return value
    .map((entry) => {
      const block = asObject(entry);
      if (TEXT_BLOCKS.includes(String(block.type))) return nonEmptyString(block.text) ?? '';
      if (IMAGE_BLOCKS.includes(String(block.type))) return '[image]';
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

// Messages Codex injects as "user" turns: AGENTS.md, environment and
// permission context, notifications. They are kept but marked isMeta.
const SETUP_TAGS = [
  'environment_context',
  'user_instructions',
  'permissions instructions',
  'external_codex_apps_open_page',
  'turn_aborted',
  'subagent_notification',
  'collaboration_mode',
  'INSTRUCTIONS',
];
const SETUP_MESSAGE = new RegExp(`^\\s*(# AGENTS\\.md instructions|<(?:${SETUP_TAGS.join('|')})\\b)`, 'i');

export function isSetupMessage(content: string): boolean {
  return SETUP_MESSAGE.test(content);
}
