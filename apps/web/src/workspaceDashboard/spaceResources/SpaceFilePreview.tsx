/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { filePreviewDelimiter, parseDelimitedPreview } from "@t3tools/shared/delimitedPreview";
import { lazy, Suspense, useEffect, useState } from "react";

import { useAssetUrlState } from "~/assets/assetUrls";
import { AudioPreview } from "~/components/files/AudioPreview";

import { feedOrigin } from "../feedOrigin";
import { describeFile, SPACE_PREVIEW_TEXT_LIMIT, type SpaceFile } from "./model";
import { readSpaceBody } from "./resourceFetch";
import { loadSpacePreview, staticHtmlPreview } from "./preview";

const BrowserDocumentFrame = lazy(() =>
  import("~/components/files/BrowserDocumentFrame").then((module) => ({
    default: module.BrowserDocumentFrame,
  })),
);

type DisplayPreview =
  | { readonly kind: "text" | "table" | "html"; readonly text: string }
  | { readonly kind: "image" | "video" | "audio" | "pdf"; readonly url: string };

function PreviewLoading() {
  return (
    <p role="status" className="p-4 text-sm text-muted-foreground">
      Loading preview…
    </p>
  );
}

export function SpaceCsvTable({
  file,
  text,
  compact = false,
}: {
  readonly file: SpaceFile;
  readonly text: string;
  readonly compact?: boolean;
}) {
  const delimiter = filePreviewDelimiter(file) ?? ",";
  const { rows, truncated } = parseDelimitedPreview(text, delimiter, {
    maxRows: compact ? 5 : 51,
    maxColumns: compact ? 4 : 20,
    maxCellLength: compact ? 26 : 512,
  });
  const [head, ...body] = rows;
  if (!head) return compact ? null : <p className="p-4 text-sm">This table is empty.</p>;
  return (
    <>
      <div className="max-h-72 overflow-auto px-1">
        <table aria-label={file.name} className="w-full text-left font-mono text-xs">
          <thead>
            <tr>
              {/* CSV coordinates identify cells even when their display values repeat. */}
              {head.map((cell, index) => (
                // oxlint-disable-next-line react/no-array-index-key -- CSV column coordinates are stable for this immutable preview.
                <th key={index} scope="col" className="border-b border-border p-2">
                  {cell}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.map((row, index) => (
              // oxlint-disable-next-line react/no-array-index-key -- A CSV row number stays fixed for this read-only preview.
              <tr key={index}>
                {Array.from({ length: Math.max(head.length, row.length) }, (_, column) => (
                  <td key={column} className="border-b border-border/60 p-2 align-top">
                    {row[column] ?? ""}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {truncated && !compact ? (
        <p className="p-2 text-xs text-muted-foreground">Table preview is limited.</p>
      ) : null}
    </>
  );
}

type Content = Awaited<ReturnType<typeof loadSpacePreview>>;

async function loadAssetPreview(
  file: SpaceFile,
  url: string,
  signal: AbortSignal,
  maxBytes = 24 * 1024 * 1024,
): Promise<Content> {
  const { kind } = describeFile(file);
  if (kind === "unsupported") return null;
  const text = kind === "text" || kind === "table" || kind === "html";
  const limit = text ? Math.min(maxBytes, SPACE_PREVIEW_TEXT_LIMIT) : maxBytes;
  if (file.sizeBytes !== undefined && file.sizeBytes > limit) return null;
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
    redirect: "error",
    credentials: "omit",
  });
  const blob = await readSpaceBody(response, limit, file.mimeType);
  if (!blob || blob.size === 0) return null;
  return text ? { kind, text: await blob.text() } : { kind, blob };
}

function AssetPreview({
  file,
  asset,
  thumbnail,
}: {
  readonly file: SpaceFile;
  readonly asset: NonNullable<SpaceFile["asset"]>;
  readonly thumbnail: boolean;
}) {
  const result = useAssetUrlState(asset.environmentId, asset.resource);
  if (result._tag === "Success") {
    return <LoadedPreview file={file} url={result.url} thumbnail={thumbnail} />;
  }
  if (thumbnail) return null;
  return result._tag === "Failure" ? (
    <p role="status" className="p-4 text-sm">
      Preview unavailable.
    </p>
  ) : (
    <PreviewLoading />
  );
}

export function SpaceFilePreview({
  file,
  thumbnail = false,
}: {
  readonly file: SpaceFile;
  readonly thumbnail?: boolean;
}) {
  return file.asset ? (
    <AssetPreview file={file} asset={file.asset} thumbnail={thumbnail} />
  ) : (
    <LoadedPreview file={file} thumbnail={thumbnail} />
  );
}

function LoadedPreview({
  file,
  url,
  thumbnail,
}: {
  readonly file: SpaceFile;
  readonly url?: string;
  readonly thumbnail: boolean;
}) {
  const [loaded, setLoaded] = useState<{
    readonly file: SpaceFile;
    readonly preview: DisplayPreview | null;
  }>();
  const result = loaded?.file === file ? loaded.preview : undefined;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Load the opened file and release its object URL when the preview closes.
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    const maxBytes = thumbnail ? 512 * 1024 : undefined;
    const load = url
      ? loadAssetPreview(file, url, controller.signal, maxBytes).catch(() => null)
      : feedOrigin().then((origin) =>
          origin === null && file.preview?.type !== "text"
            ? null
            : loadSpacePreview(file, origin ?? window.location.origin, controller.signal, maxBytes),
        );
    void load.then((preview) => {
      if (controller.signal.aborted) return;
      if (preview === null || "text" in preview) {
        setLoaded({ file, preview });
      } else {
        objectUrl = URL.createObjectURL(preview.blob);
        setLoaded({ file, preview: { kind: preview.kind, url: objectUrl } });
      }
    });
    return () => {
      controller.abort();
      if (objectUrl !== undefined) URL.revokeObjectURL(objectUrl);
    };
  }, [file, thumbnail, url]);

  function unavailable() {
    setLoaded({ file, preview: null });
  }

  if (thumbnail && !result) return null;
  if (result === undefined) return <PreviewLoading />;
  if (result === null) {
    return (
      <p role="status" className="p-4 text-sm text-muted-foreground">
        Preview unavailable.
      </p>
    );
  }
  switch (result.kind) {
    case "text":
      return (
        <pre className="max-h-96 overflow-auto p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere">
          {result.text}
        </pre>
      );
    case "table":
      return <SpaceCsvTable file={file} text={result.text} />;
    case "html":
      return (
        <iframe
          title={file.name}
          tabIndex={thumbnail ? -1 : undefined}
          sandbox=""
          referrerPolicy="no-referrer"
          srcDoc={staticHtmlPreview(result.text)}
          className={thumbnail ? "block size-full border-0 bg-card" : "block h-80 w-full border-0"}
        />
      );
    case "image":
      return (
        <img
          src={result.url}
          alt={thumbnail ? "" : file.name}
          onError={unavailable}
          className={
            thumbnail
              ? "block size-full bg-card object-contain"
              : "mx-auto max-h-96 max-w-full object-contain"
          }
        />
      );
    case "audio":
      return <AudioPreview src={result.url} name={file.name} onError={unavailable} />;
    case "video":
      return (
        <video
          aria-label={file.name}
          src={result.url}
          className="mx-auto max-h-96 max-w-full"
          controls
          playsInline
          preload="metadata"
          onError={unavailable}
        />
      );
    case "pdf":
      return (
        <div className="flex h-96 min-h-0 flex-col">
          <Suspense fallback={<PreviewLoading />}>
            <BrowserDocumentFrame src={result.url} title={file.name} pdf />
          </Suspense>
        </div>
      );
  }
}
