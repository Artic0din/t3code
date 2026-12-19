export const COMMAND_CODE_DISPLAY_NAME = "Command Code";

// AcpRegistrySupport.validateLocalExecutable refuses .cmd/.bat on Windows, so only native
// executables are launchable.
const COMMAND_CODE_EXECUTABLES = /^(?:cmdc|command-code|commandcode)(?:\.exe)?$/iu;
const COMMAND_CODE_ENTRY_POINTS = [
  /(?:^|[\\/])node_modules[\\/]command-code[\\/]/iu,
  /(?:^|[\\/])command-code[\\/]dist[\\/](?:index|cli)\.mjs$/iu,
];

export function isCommandCodeConfig(settings: unknown): boolean {
  if (
    !settings ||
    typeof settings !== "object" ||
    !("source" in settings) ||
    settings.source !== "local" ||
    !("commandPath" in settings) ||
    typeof settings.commandPath !== "string"
  )
    return false;
  const executable = settings.commandPath.split(/[\\/]/u).pop() ?? "";
  return (
    COMMAND_CODE_EXECUTABLES.test(executable) ||
    ("commandArgs" in settings &&
      Array.isArray(settings.commandArgs) &&
      settings.commandArgs.some(
        (argument: unknown) =>
          typeof argument === "string" &&
          COMMAND_CODE_ENTRY_POINTS.some((pattern) => pattern.test(argument)),
      ))
  );
}
