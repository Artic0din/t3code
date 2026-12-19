import {
  isProviderAvailable,
  type ModelSelection,
  type OrchestratorMcpQuotaIntent,
  type ProjectId,
  type ProviderOptionDescriptor,
  type ProviderOptionSelection,
  type RuntimeMode,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import { selectQuotaTarget, quotaModel, type QuotaObservation } from "@t3tools/shared/usageLimits";
import { linkedEvidence, modelFamily } from "../peer/quotaRouting.ts";
import { providerOptionDescriptors, withoutAgentModePicks } from "../mcp/delegatedTaskModes.ts";

export function independentReviewer(
  driver: string | undefined,
  parentModel: string,
  other: string,
  model: string,
) {
  return (
    !!driver &&
    driver !== other &&
    !!modelFamily(parentModel) &&
    !!modelFamily(model) &&
    modelFamily(parentModel) !== modelFamily(model)
  );
}
export function quotaCandidate(provider: ServerProvider, selection: ModelSelection) {
  const model = advertisedModel(provider, selection.model);
  return (
    model !== undefined &&
    providerConstraints(provider, true).length === 0 &&
    invalidOptionSelections(selection.options ?? [], model.capabilities?.optionDescriptors)
      .length === 0
  );
}

export const advertisedModel = (provider: ServerProvider, model: string) =>
  provider.models.find((candidate) => candidate.slug === model) ??
  provider.models.find((candidate) =>
    candidate.aliases?.some((alias) => alias.toLowerCase() === model.toLowerCase()),
  );

/** A folder's own provider config can add models that only its workspace snapshot lists. */
export const withWorkspaceModels = (
  providers: ReadonlyArray<ServerProvider>,
  cwd: string | undefined,
): ReadonlyArray<ServerProvider> =>
  cwd === undefined
    ? providers
    : providers.map((provider) => {
        const models = provider.workspaceSnapshots?.find(
          (snapshot) => snapshot.cwd === cwd,
        )?.models;
        return models === undefined ? provider : { ...provider, models };
      });

export function providerConstraints(
  provider: ServerProvider | undefined,
  supportsOrchestrationV2: boolean,
): ReadonlyArray<string> {
  const constraints: Array<string> = [];
  if (!supportsOrchestrationV2) {
    constraints.push("No V2 provider adapter is registered.");
  }
  if (provider === undefined) return constraints;
  if (!isProviderAvailable(provider)) {
    constraints.push(provider.unavailableReason ?? "Provider driver is unavailable.");
  }
  if (!provider.enabled) {
    constraints.push("Provider instance is disabled.");
    // Disabled snapshots contain placeholders for installation, health, and auth.
    return constraints;
  }
  if (!provider.installed) constraints.push("Provider executable is not installed.");
  if (provider.status === "error" || provider.status === "disabled") {
    constraints.push(provider.message ?? `Provider status is ${provider.status}.`);
  }
  if (provider.auth.status === "unauthenticated") {
    constraints.push("Provider is not authenticated.");
  }
  return constraints;
}

/** Skip checks without descriptors; reject duplicate IDs because consumers disagree on precedence. */
export function invalidOptionSelections(
  selections: ReadonlyArray<ProviderOptionSelection>,
  descriptors: ReadonlyArray<ProviderOptionDescriptor> | undefined,
): ReadonlyArray<string> {
  const problems: Array<string> = [];
  const seen = new Set<string>();
  for (const selection of selections) {
    if (seen.has(selection.id)) {
      problems.push(`Option ${selection.id} was specified more than once.`);
      continue;
    }
    seen.add(selection.id);
    if (descriptors === undefined) continue;
    const descriptor = descriptors.find((candidate) => candidate.id === selection.id);
    if (descriptor === undefined) {
      const known = descriptors.map((candidate) => candidate.id).join(", ");
      problems.push(`Unknown option ${selection.id}; supported options: ${known || "none"}.`);
      continue;
    }
    if (descriptor.type === "boolean" && typeof selection.value !== "boolean") {
      problems.push(`Option ${selection.id} expects a boolean value.`);
      continue;
    }
    if (
      descriptor.type === "select" &&
      !descriptor.options.some((choice) => choice.id === selection.value)
    ) {
      const choices = descriptor.options.map((choice) => choice.id).join(", ");
      problems.push(`Option ${selection.id} must be one of: ${choices}.`);
    }
  }
  return problems;
}

export function selectLaunchQuota(input: {
  readonly selection: ModelSelection;
  readonly implicit: boolean;
  readonly providers: readonly ServerProvider[];
  readonly settings: ServerSettings;
  readonly projectId: ProjectId;
  readonly now: number;
  readonly observed: QuotaObservation | undefined;
  readonly runtimeMode?: RuntimeMode;
  readonly legacy?: boolean;
  readonly peer?: { readonly intent: OrchestratorMcpQuotaIntent; readonly threadId: string };
}) {
  const { settings, peer, legacy, runtimeMode } = input;
  const intent = peer?.intent;
  const implicit = intent ? !intent.instance && !intent.driver && !intent.model : input.implicit;
  const fallback = settings.fallbackModelSelection;
  const configured =
    implicit &&
    !legacy &&
    fallback &&
    (!intent || (intent.configured && modelSelectionsEqual(fallback, intent.configured)))
      ? fallback
      : null;
  const alternatives = intent?.role
    ? settings.delegateRoleAlternatives[intent.role]?.filter((alt) =>
        intent.alternatives.some((pick) => modelSelectionsEqual(alt, pick)),
      )
    : undefined;
  return selectQuotaTarget({
    ...input,
    observed: peer
      ? linkedEvidence(peer.intent.exclusions, peer.threadId, input.observed)
      : input.observed,
    configured,
    alternatives,
    equivalent: !legacy && settings.fallbackToAvailableAccounts && (intent?.equivalent ?? true),
    eligible: (provider, selection) => {
      if (!quotaCandidate(provider, selection)) return false;
      if (runtimeMode) {
        if (
          provider.supportedRuntimeModes?.length &&
          !provider.supportedRuntimeModes.includes(runtimeMode)
        )
          return false;
        if (
          runtimeMode !== "full-access" &&
          selection.options &&
          withoutAgentModePicks(selection.options, providerOptionDescriptors(provider))?.length !==
            selection.options.length
        )
          return false;
      }
      return (
        !intent ||
        (!intent.independent && intent.role !== "review") ||
        independentReviewer(
          intent.parentDriver,
          intent.parentFamily,
          provider.driver,
          quotaModel(provider, selection.model),
        )
      );
    },
  });
}
