/**
 * Round 29, K3: the AI bridge the app gives you (bridge.mjs, with the command reference put in), and the lines that
 * add it to Claude Code or Claude Desktop.
 */
import source from './bridge.mjs?raw';
import { commandReference } from '../console/commands';

export const AI_BRIDGE_FILE = 'suspension-calculator-ai.mjs';
export const AI_SERVER_NAME = 'suspension-calculator';

/** The bridge's text, with this app's command reference in it. */
export function bridgeScript(reference = commandReference()): string {
  const at = '/*REFERENCE*/null';
  if (!source.includes(at)) throw new Error('The bridge has no place for the reference.');
  return source.replace(at, () => JSON.stringify(reference));
}

/** Where a downloaded file usually lands (a guess: the user puts where they saved it in the box). */
export const defaultBridgePath = (windows = /Win/i.test(globalThis.navigator?.platform ?? '')) =>
  windows ? `C:\\Users\\<you>\\Downloads\\${AI_BRIDGE_FILE}` : `~/Downloads/${AI_BRIDGE_FILE}`;

/** Claude Code: the line to run once. */
export const claudeCodeLine = (file: string) => `claude mcp add ${AI_SERVER_NAME} -- node "${file}"`;

/** Claude Desktop: what goes in its claude_desktop_config.json (Settings → Developer → Edit Config). */
export const claudeDesktopConfig = (file: string) =>
  JSON.stringify({ mcpServers: { [AI_SERVER_NAME]: { command: 'node', args: [file] } } }, null, 2);
