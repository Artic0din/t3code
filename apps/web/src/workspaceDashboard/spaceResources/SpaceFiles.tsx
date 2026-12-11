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
  "grid grid-cols-[repeat(auto-fit,minmax(min(100%,10.5rem),1fr))] gap-x-3 gap-y-5 sm:grid-cols-2 lg:grid-cols-3";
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
  const size =
    file.sizeBytes === undefined ? null : formatAttachmentSize(file.sizeBytes, undefined, locale);
  const age = file.updatedAt ? formatRelativeTimeLabel(file.updatedAt) : null;
  const metadata = [size, age].filter(Boolean).join(" · ");
  return (
    <li
      className={`relative min-w-0 rounded-xl focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring ${pinned ? `${card} p-4` : ""}`}
    >
      {pinned ? (
        <Icon aria-hidden className="mb-5 size-5 text-muted-foreground" />
      ) : (
        <div
          ref={hasThumbnail ? observePreview : undefined}
          aria-hidden="true"
          className={`${card} relative mb-2 aspect-[4/3] overflow-hidden text-muted-foreground`}
        >
          {kind === "table" && text !== null ? (
            <SpaceCsvTable file={file} text={text.slice(0, 4_096)} compact />
          ) : kind === "text" && text !== null ? (
            <pre className="max-h-full overflow-hidden px-3 py-2 font-sans text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere">
              {text.slice(0, 320)}
            </pre>
          ) : (
            <div className="grid size-full place-items-center bg-muted/40">
              <Icon className="size-8 opacity-70" />
            </div>
          )}
          {hasThumbnail && inView ? (
            <div inert className="pointer-events-none absolute inset-0 overflow-hidden">
              <SpaceFilePreview file={file} thumbnail />
            </div>
          ) : null}
          {extension ? (
            <span className="absolute end-2 top-2 rounded border border-border bg-card px-1 font-mono text-3xs">
              {extension}
            </span>
          ) : null}
        </div>
      )}
      <button
        type="button"
        aria-expanded={selected}
        aria-controls={selected ? previewId : undefined}
        className="block max-w-full truncate text-start text-sm font-medium outline-none after:absolute after:inset-0 after:rounded-xl hover:underline"
        onClick={onSelect}
      >
        {file.name}
      </button>
      {pinned && file.description ? (
        <p className="mt-1 text-xs text-muted-foreground wrap-anywhere">{file.description}</p>
      ) : null}
      {!pinned && metadata ? (
        <p className="mt-0.5 text-xs text-muted-foreground">{metadata}</p>
      ) : null}
    </li>
  );
}

function FilesGallery({ files }: { readonly files: readonly SpaceFile[] }) {
  const [filter, setFilter] = useState<FileFilter>("all");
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
    <div className="space-y-7">
      {pinned.length > 0 ? (
        <section>
          <h2 className="mb-2 text-sm font-semibold">Pinned docs</h2>
          <ul className={tileGrid}>{pinned.map(tile)}</ul>
          {selected?.pinned ? preview : null}
        </section>
      ) : null}
      {gallery.length > 0 || recent.length > 0 ? (
        <section>
          <h2 className="mb-2 flex items-baseline gap-2 text-sm font-semibold">
            Media &amp; files{" "}
            <span className="text-xs font-normal tabular-nums text-muted-foreground">
              {gallery.length + recent.length}
            </span>
          </h2>
          <div
            role="group"
            aria-label="Filter files by type"
            className="mb-3 flex w-fit flex-wrap items-center gap-0.5 rounded-lg border border-border bg-muted/50 p-0.5"
          >
            {available.map(({ value, count }) => (
              <button
                key={value}
                type="button"
                aria-pressed={active === value}
                className="flex min-h-8 items-center gap-1.5 rounded-md px-2.5 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-xs"
                onClick={() => {
                  setFilter(value);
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
                {filters[value]} <span className="tabular-nums">{count}</span>
              </button>
            ))}
          </div>
          {selected && !selected.pinned ? preview : null}
          {visible.length > 0 ? <ul className={tileGrid}>{visible.map(tile)}</ul> : null}
        </section>
      ) : null}
      {visibleChanges.length > 0 ? (
        <section>
          <h2 className="mb-2 text-sm font-semibold">Recent changes</h2>
          <ul className="divide-y divide-border">
            {visibleChanges.map(
              ({ id, name, change }) =>
                change && (
                  <li key={id} className="flex items-center justify-between gap-3 py-2 text-sm">
                    <span className="min-w-0 font-mono wrap-anywhere">{name}</span>
                    <Link
                      to="/$environmentId/$threadId"
                      params={buildThreadRouteParams(change.ref)}
                      className="shrink-0 underline"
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
        </section>
      ) : null}
    </div>
  );
}

export function SpaceFiles({
  resources,
  files,
  loading = false,
}: {
  readonly resources: SpaceResourceState;
  readonly files?: readonly SpaceFile[];
  readonly loading?: boolean;
}) {
  const entries = files ?? (resources.status === "ready" ? resources.data.files : []);
  if (entries.length > 0) {
    const { environmentId, projectId } = resources.project;
    return <FilesGallery key={JSON.stringify([environmentId, projectId])} files={entries} />;
  }
  if (loading || resources.status === "loading")
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading files…
      </p>
    );
  if (resources.status === "ready" && resources.data.notConnected?.includes("files"))
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Not connected
      </p>
    );
  return <p className="text-sm text-muted-foreground">No files yet.</p>;
}
