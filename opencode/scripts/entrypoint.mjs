import fs from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Whether the module at `moduleUrl` is the script being run, also through a
 * symlink. OpenCode imports some of these scripts inside its own process, and a
 * script piped to `node -` imports others: there `process.argv[1]` may name no
 * real file, which is simply "not the entry point".
 */
export function isEntrypoint(moduleUrl) {
  try {
    return fs.realpathSync(fileURLToPath(moduleUrl)) === fs.realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}
