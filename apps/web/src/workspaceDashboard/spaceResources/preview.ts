import DOMPurify from "dompurify";

import { describeFile, SPACE_PREVIEW_TEXT_LIMIT, type SpaceFile } from "./model";
import { fetchSpaceResponse, readSpaceBody, sameOriginUrl } from "./resourceFetch";

const MEDIA_MAX_BYTES = 24 * 1024 * 1024;

type TextKind = "text" | "html" | "table";
type MediaKind = "image" | "audio" | "video" | "pdf";

type PreviewContent =
  | { readonly kind: TextKind; readonly text: string }
  | { readonly kind: MediaKind; readonly blob: Blob };

function isText(kind: TextKind | MediaKind): kind is TextKind {
  return kind === "text" || kind === "html" || kind === "table";
}

function isSvg(file: SpaceFile) {
  return (
    file.mimeType?.split(";", 1)[0]?.trim().toLowerCase() === "image/svg+xml" ||
    /\.svg$/i.test(file.name)
  );
}

function allowedMime(kind: TextKind | MediaKind, type: string, file: SpaceFile) {
  if (kind === "html") return type === "text/html";
  if (kind === "pdf") return type === "application/pdf";
  if (kind === "image") {
    return type === "image/svg+xml"
      ? isSvg(file)
      : /^image\/(png|jpeg|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)$/.test(type);
  }
  if (kind === "audio" || kind === "video") return type.startsWith(`${kind}/`);
  return (
    type.startsWith("text/") ||
    /^application\/(json|[\w.+-]+\+json|xml|[\w.+-]+\+xml|yaml|x-yaml|toml)$/.test(type) ||
    (kind === "table" && type === "application/vnd.ms-excel" && /\.csv$/i.test(file.name))
  );
}

export async function readFilePreview(
  file: SpaceFile,
  response: Response,
  maxBytes = MEDIA_MAX_BYTES,
): Promise<PreviewContent | null> {
  const { kind } = describeFile(file);
  const type = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (
    kind === "unsupported" ||
    !response.ok ||
    response.status === 206 ||
    !allowedMime(kind, type, file)
  ) {
    await response.body?.cancel();
    return null;
  }
  const limit = previewLimit(file, kind, maxBytes);
  const blob = await readSpaceBody(response, limit, type);
  if (blob === null || blob.size === 0) return null;
  return isText(kind) ? { kind, text: await blob.text() } : { kind, blob };
}

function previewLimit(file: SpaceFile, kind: TextKind | MediaKind, maxBytes: number) {
  return Math.min(
    maxBytes,
    isText(kind) || (kind === "image" && isSvg(file)) ? SPACE_PREVIEW_TEXT_LIMIT : MEDIA_MAX_BYTES,
  );
}

export async function loadSpacePreview(
  file: SpaceFile,
  origin: string | null,
  signal: AbortSignal,
  maxBytes = MEDIA_MAX_BYTES,
): Promise<PreviewContent | null> {
  const { kind } = describeFile(file);
  if (kind === "unsupported" || file.preview === undefined) return null;
  const limit = previewLimit(file, kind, maxBytes);
  if (file.preview.type === "text") {
    const blob = new Blob([file.preview.text]);
    if (blob.size > limit) return null;
    if (isText(kind)) return { kind, text: file.preview.text };
    if (kind === "image" && isSvg(file)) {
      return { kind, blob: blob.slice(0, blob.size, "image/svg+xml") };
    }
    return null;
  }

  const url = origin === null ? null : sameOriginUrl(file.preview.path, origin);
  if (url === null || (file.sizeBytes !== undefined && file.sizeBytes > limit)) return null;
  try {
    const response = await fetchSpaceResponse(url.href, signal, 12_000);
    return await readFilePreview(file, response, maxBytes);
  } catch {
    return null;
  }
}

export function staticHtmlPreview(source: string) {
  // Parse into an inert template so the original markup cannot load subresources.
  const template = document.createElement("template");
  template.innerHTML = source;
  const markup = DOMPurify.sanitize(template.content, {
    ALLOWED_TAGS: [
      "article",
      "aside",
      "blockquote",
      "br",
      "caption",
      "code",
      "dd",
      "del",
      "div",
      "dl",
      "dt",
      "em",
      "figcaption",
      "figure",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "hr",
      "li",
      "main",
      "mark",
      "ol",
      "p",
      "pre",
      "section",
      "small",
      "span",
      "strong",
      "sub",
      "sup",
      "table",
      "tbody",
      "td",
      "th",
      "thead",
      "tr",
      "u",
      "ul",
    ],
    ALLOWED_ATTR: ["colspan", "rowspan", "scope", "dir", "lang", "style"],
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
  });
  return `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<style>:root{color-scheme:light dark}body{font:14px system-ui;margin:16px;overflow-wrap:anywhere} pre{white-space:pre-wrap}</style>
${markup}`;
}
