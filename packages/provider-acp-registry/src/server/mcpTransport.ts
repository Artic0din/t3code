import { isCommandCodeConfig } from "@t3tools/shared/commandCode";
import type { AcpRegistrySettings } from "../settings.ts";

/**
 * Agents that take T3's MCP endpoint over ACP HTTP: Command Code cannot start the stdio
 * bridge on Windows, where it spawns MCP commands through cmd.exe and the unquoted T3
 * executable path splits at the space.
 */
export function prefersHttpMcpTransport(settings: AcpRegistrySettings): boolean {
  return isCommandCodeConfig(settings);
}
