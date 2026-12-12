import type { ScopedProjectRef } from "@t3tools/contracts";

import { scopedResources } from "./model";

const FEED_MAX_BYTES = 1024 * 1024;

export function sameOriginUrl(path: string, origin: string) {
  if (!path.startsWith("/") || path.startsWith("//") || /[\\\u0000-\u0020\u007f]/.test(path)) {
    return null;
  }
  const url = URL.parse(path, origin);
  return url?.origin === origin && url.hash === "" ? url : null;
}

export function spaceFeedUrl(
  path: string,
  origin: string,
  { environmentId, projectId }: ScopedProjectRef,
  repository?: string,
  copies: readonly ScopedProjectRef[] = [],
) {
  const url = sameOriginUrl(path, origin);
  if (url === null) return null;
  url.searchParams.set("environmentId", environmentId);
  url.searchParams.set("projectId", projectId);
  // A project has a different ID on each machine, but one repository.
  if (repository) url.searchParams.set("repository", repository);
  if (copies.length)
    url.searchParams.set(
      "copies",
      JSON.stringify(copies.map(({ environmentId, projectId }) => ({ environmentId, projectId }))),
    );
  return url.href;
}

export async function fetchSpaceResponse(url: string, signal: AbortSignal, timeout: number) {
  return fetch(url, {
    cache: "no-store",
    credentials: "same-origin",
    redirect: "error",
    mode: "cors",
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
  });
}

export async function readSpaceBody(response: Response, maxBytes: number, type = "") {
  if (!response.ok || response.status === 206 || response.body === null) return null;
  if (Number(response.headers.get("content-length")) > maxBytes) {
    void response.body.cancel().catch(() => {});
    return null;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  try {
    let length = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) return new Blob(chunks, { type });
      length += value.byteLength;
      if (length > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
}

export async function loadSpaceResources(
  url: string,
  project: ScopedProjectRef,
  signal: AbortSignal,
) {
  try {
    const response = await fetchSpaceResponse(url, signal, 8_000);
    const type = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (type !== "application/json") {
      await response.body?.cancel();
      return null;
    }
    const body = await readSpaceBody(response, FEED_MAX_BYTES);
    return body === null ? null : scopedResources(project, JSON.parse(await body.text()));
  } catch {
    return null;
  }
}
