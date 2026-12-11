/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import {
  ClapperboardIcon,
  CodeXmlIcon,
  FileIcon,
  FileTextIcon,
  ImageIcon,
  Music2Icon,
  Table2Icon,
  XIcon,
} from "lucide-react";
import { useId, useRef, useState, type MouseEventHandler } from "react";

import { Link } from "@tanstack/react-router";
import { useDiffPanelStore } from "~/diffPanelStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { buildThreadRouteParams } from "~/threadRoutes";
import { Button } from "~/components/ui/button";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { formatRelativeTimeLabel } from "~/timestampFormat";

import {
  describeFile,
  fileGroups,
  type FileFilter,
  type SpaceFile,
  type SpaceResourceState,
} from "./model";
import { SectionHeading } from "../WorkspaceRows";
import { SpaceCsvTable, SpaceFilePreview } from "./SpaceFilePreview";

const filters = {
  all: "All",
  pictures: "Pictures",
  video: "Video",
  audio: "Audio",
  docs: "Docs",
  html: "HTML",
  tables: "Tables",
  other: "Other",
} as const;

const icons = {
  pictures: ImageIcon,
  video: ClapperboardIcon,
  audio: Music2Icon,
  docs: FileTextIcon,
  html: CodeXmlIcon,
  tables: Table2Icon,
  other: FileIcon,
} as const;

const tileGrid =
  "grid grid-cols-[repeat(auto-fit,minmax(min(100%,10.5rem),1fr))] gap-x-3.5 gap-y-5 sm:grid-cols-2 lg:grid-cols-3";
const galleryPageSize = 24;
const changesPageSize = 12;
const card = "rounded-xl border border-border bg-card";

function FileTile({
  file,
  pinned,
  selected,
  previewId,
  onSelect,
}: {
  readonly file: SpaceFile;
  readonly pinned?: boolean;
  readonly selected: boolean;
  readonly previewId: string;
  readonly onSelect: MouseEventHandler<HTMLButtonElement>;
}) {
  const locale = useFormattingLocale();
  const { category, kind } = describeFile(file);
  const Icon = icons[category];
  const [inView, setInView] = useState(false);
  function observePreview(element: HTMLDivElement | null) {
    if (!element) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setInView(true);
        observer.disconnect();
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }
  const hasThumbnail =
    !pinned && (file.preview || file.asset) && (kind === "image" || kind === "html");
  const extension = /\.([a-z0-9]{1,9})$/i.exec(file.name)?.[1]?.toUpperCase();
  const text = file.preview?.type === "text" ? file.preview.text : null;
  const heading = text === null ? null : /^#+ +(.+)\n*/.exec(text);
  const size =
    file.sizeBytes === undefined ? null : formatAttachmentSize(file.sizeBytes, undefined, locale);
  const age = file.updatedAt ? formatRelativeTimeLabel(file.updatedAt) : null;
  const metadata = [size, age].filter(Boolean).join(" · ");
  return (
    <li
      className={`relative min-w-0 rounded-xl focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring ${pinned ? `${card} p-4.5` : ""}`}
    >
      {pinned ? (
        <Icon aria-hidden className="mb-7.25 size-5 text-muted-foreground" />
      ) : (
        <div
          ref={hasThumbnail ? observePreview : undefined}
          aria-hidden="true"
          className={`${card} relative mb-2.5 aspect-[4/3] overflow-hidden text-muted-foreground`}
        >
          {kind === "table" && text !== null ? (
            <SpaceCsvTable file={file} text={text.slice(0, 4_096)} compact />
          ) : kind === "text" && text !== null ? (
            <div
              data-file-text=""
              className="h-full overflow-hidden p-3.5 whitespace-pre-wrap wrap-anywhere"
            >
              {heading ? (
                <strong className="mb-0.5 block pe-12 text-foreground">{heading[1]}</strong>
              ) : null}
              {text.slice(heading?.[0].length ?? 0, 320)}
            </div>
          ) : (
            <div className="grid size-full place-items-center bg-(--dashboard-band)">
              <Icon className="size-8 opacity-70" />
            </div>
          )}
          {hasThumbnail && inView ? (
            <div
              inert
              className={`pointer-events-none absolute overflow-hidden inset-0 ${kind === "image" ? "bg-(--dashboard-band) p-2" : ""}`}
            >
              <SpaceFilePreview file={file} thumbnail />
            </div>
          ) : null}
          {extension ? (
            <span
              className={`absolute top-2 rounded-md border border-border bg-card px-1.5 py-0.5 font-mono text-3xs leading-none text-foreground ${category === "pictures" ? "start-2" : "end-2"}`}
            >
              {extension}
            </span>
          ) : null}
        </div>
      )}
      <button
        type="button"
        aria-expanded={selected}
        aria-controls={selected ? previewId : undefined}
        data-file-name={pinned ? "pinned" : ""}
        className="block max-w-full truncate text-start text-sm outline-none after:absolute after:inset-0 after:rounded-xl hover:underline"
        onClick={onSelect}
      >
        {file.name}
      </button>
      {pinned && file.description ? (
        <p className="text-xs text-muted-foreground wrap-anywhere">{file.description}</p>
      ) : null}
      {!pinned && metadata ? (
        <p data-mono="" className="mt-0.5 text-muted-foreground">
          {metadata}
        </p>
      ) : null}
    </li>
  );
}

function FilesGallery({
  files,
  counted,
}: {
  readonly files: readonly SpaceFile[];
  readonly counted: boolean;
}) {
  const [filter, setFilter] = useState<FileFilter>("all");
  const [galleryLimit, setGalleryLimit] = useState(galleryPageSize);
  const [changesLimit, setChangesLimit] = useState(changesPageSize);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const previewId = useId();
  const trigger = useRef<HTMLButtonElement | null>(null);
  const focusPreview = useRef(false);
  const { pinned, gallery, recent, filters: available } = fileGroups(files);
  const active = available.some(({ value }) => value === filter) ? filter : "all";
  const visible =
    active === "all" ? gallery : gallery.filter((file) => describeFile(file).category === active);
  const visibleChanges = recent.filter(
    (file) => active === "all" || describeFile(file).category === active,
  );
  const selected = files.find(({ id }) => id === selectedId);

  function tile(file: SpaceFile) {
    return (
      <FileTile
        key={file.id}
        file={file}
        pinned={file.pinned ?? false}
        selected={file.id === selectedId}
        previewId={previewId}
        onSelect={(event) => {
          const opening = selectedId !== file.id;
          trigger.current = opening ? event.currentTarget : null;
          focusPreview.current = opening;
          setSelectedId(opening ? file.id : null);
        }}
      />
    );
  }

  const preview = selected ? (
    <section
      id={previewId}
      key={selected.id}
      tabIndex={-1}
      ref={(element) => {
        if (element && focusPreview.current) {
          focusPreview.current = false;
          element.focus();
        }
      }}
      aria-label="File preview"
      className={`${card} my-3 overflow-hidden`}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2">
        <h3 className="min-w-0 truncate text-sm font-medium">{selected.name}</h3>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label="Close preview"
          onClick={() => {
            trigger.current?.focus();
            trigger.current = null;
            setSelectedId(null);
          }}
        >
          <XIcon aria-hidden />
        </Button>
      </div>
      <SpaceFilePreview key={selected.id} file={selected} />
    </section>
  ) : null;

  return (
    <div className="mt-1.5 space-y-7.25">
      {pinned.length > 0 ? (
        <section>
          <SectionHeading>Pinned docs</SectionHeading>
          <ul className={tileGrid}>{pinned.map(tile)}</ul>
          {selected?.pinned ? preview : null}
        </section>
      ) : null}
      {gallery.length > 0 || recent.length > 0 ? (
        <section>
          <SectionHeading count={counted ? gallery.length + recent.length : 0}>
            Media &amp; files{" "}
          </SectionHeading>
          <div
            role="group"
            aria-label="Filter files by type"
            className="mb-3 flex w-fit flex-wrap items-center gap-0.5 rounded-lg bg-(--dashboard-track) p-0.5"
          >
            {available.map(({ value, count }) => (
              <button
                key={value}
                type="button"
                aria-pressed={active === value}
                className="flex min-h-6.5 items-center gap-1 rounded-md px-2.5 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-xs"
                onClick={() => {
                  setFilter(value);
                  setGalleryLimit(galleryPageSize);
                  setChangesLimit(changesPageSize);
                  if (
                    selected &&
                    !selected.pinned &&
                    value !== "all" &&
                    describeFile(selected).category !== value
                  ) {
                    setSelectedId(null);
                  }
                }}
              >
                {filters[value]} {counted ? <span className="tabular-nums">{count}</span> : null}
              </button>
            ))}
          </div>
          {selected && !selected.pinned ? preview : null}
          {visible.length > 0 ? (
            <ul className={tileGrid}>{visible.slice(0, galleryLimit).map(tile)}</ul>
          ) : null}
          {visible.length > galleryLimit ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setGalleryLimit(galleryLimit + galleryPageSize)}
            >
              Show more files
            </Button>
          ) : null}
        </section>
      ) : null}
      {visibleChanges.length > 0 ? (
        <section>
          <SectionHeading>Recent changes</SectionHeading>
          <ul className="divide-y divide-border">
            {visibleChanges.slice(0, changesLimit).map(
              ({ id, name, change, thread }) =>
                change && (
                  <li key={id} className="flex items-center justify-between gap-3 py-2 text-sm">
                    <span className="min-w-0">
                      <span className="block font-mono wrap-anywhere">{name}</span>
                      {thread ? (
                        <small className="text-muted-foreground">{thread.title}</small>
                      ) : null}
                    </span>
                    <Link
                      to="/$environmentId/$threadId"
                      params={buildThreadRouteParams(change.ref)}
                      className="shrink-0 underline"
                      aria-label={
                        thread
                          ? `Open diff for ${name} in ${thread.title}`
                          : `Open diff for ${name}`
                      }
                      onClick={(event) => {
                        if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)
                          return;
                        useDiffPanelStore
                          .getState()
                          .selectTurn(change.ref, change.runId, change.path);
                        useRightPanelStore.getState().open(change.ref, "diff");
                      }}
                    >
                      Open diff
                    </Link>
                  </li>
                ),
            )}
          </ul>
          {visibleChanges.length > changesLimit ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setChangesLimit(changesLimit + changesPageSize)}
            >
              Show older changes
            </Button>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

export function SpaceFiles({
  resources,
  files,
  loading = false,
  partial = false,
  offline = [],
  unavailable = [],
  retry,
}: {
  readonly resources: SpaceResourceState;
  readonly files?: readonly SpaceFile[];
  readonly loading?: boolean;
  /** Whether chats hold more files than `files` lists. */
  readonly partial?: boolean;
  readonly offline?: readonly string[];
  readonly unavailable?: readonly string[];
  readonly retry?: () => void;
}) {
  const entries = files ?? (resources.status === "ready" ? resources.data.files : []);
  const loadingFiles =
    loading ||
    resources.status === "loading" ||
    (resources.status === "ready" && resources.refreshing);
  const feedIssue = resources.status === "ready" ? resources.trouble : resources.status;
  const issue =
    feedIssue === "partial"
      ? "Some files are unavailable."
      : feedIssue === "unavailable"
        ? "Files are unavailable."
        : feedIssue === "offline"
          ? "The file feed is offline."
          : null;
  const { environmentId, projectId } = resources.project;
  const retryFiles = issue || offline.length > 0 || unavailable.length > 0;
  const complete = !loadingFiles && !retryFiles && !partial;
  return (
    <>
      {loadingFiles ? <p role="status">Loading files…</p> : null}
      {issue ? <p role="status">{issue}</p> : null}
      {offline.length > 0 ? (
        <p role="status">{`Files are offline on ${offline.join(", ")}.`}</p>
      ) : null}
      {unavailable.length > 0 ? (
        <p role="status">{`Files are unavailable on ${unavailable.join(", ")}.`}</p>
      ) : null}
      {retryFiles && (retry || resources.retry) ? (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            retry?.();
            resources.retry?.();
          }}
        >
          Retry files
        </Button>
      ) : null}
      {entries.length > 0 && resources.status !== "loading" ? (
        <FilesGallery
          key={JSON.stringify([environmentId, projectId])}
          files={entries}
          counted={complete}
        />
      ) : complete ? (
        <p className="text-sm text-muted-foreground">
          {resources.status === "ready" && resources.data.notConnected?.includes("files")
            ? "Not connected"
            : "No files yet."}
        </p>
      ) : null}
      {partial ? <p className="text-sm text-muted-foreground">Some files aren't listed.</p> : null}
    </>
  );
}
