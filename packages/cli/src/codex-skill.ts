import * as fs from 'node:fs';
import * as path from 'node:path';

// Explicit project installation only. Preserve customized skills and symlinks.
export function installCodexSkill(source: string, repository: string): string {
  const destination = path.join(path.resolve(repository), '.agents', 'skills', 'inner-thoughts', 'SKILL.md');
  const contents = fs.readFileSync(path.join(source, 'SKILL.md'), 'utf8');
  try {
    fs.lstatSync(destination);
    if (fs.readFileSync(destination, 'utf8') === contents) return destination;
    throw new Error(`Existing skill differs: ${destination}. Review and update it manually; nothing was overwritten.`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, contents, { flag: 'wx' });
  return destination;
}
