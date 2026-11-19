import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

// Desktop apps and already-running servers may not inherit newly installed
// shell PATH entries. Prefer PATH, then check the provider's standalone location.
export function resolveCli(command: string, env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  const executable = process.platform === 'win32' ? `${command}.exe` : command;
  const directories = (env.PATH ?? '').split(path.delimiter).filter(Boolean);
  if (command === 'codex' && env.CODEX_INSTALL_DIR) directories.push(env.CODEX_INSTALL_DIR);
  directories.push(path.join(home, '.local', 'bin'));
  if (command === 'codex' && process.platform === 'win32' && env.LOCALAPPDATA) {
    directories.push(path.join(env.LOCALAPPDATA, 'Programs', 'OpenAI', 'Codex', 'bin'));
  }
  for (const directory of directories) {
    const candidate = path.resolve(directory, executable);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch { /* try the next installation location */ }
  }
  return command; // spawn reports the existing actionable installation error
}
