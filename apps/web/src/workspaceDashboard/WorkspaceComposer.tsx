/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import type { ScopedProjectRef } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { primaryServerKeybindingsAtom } from "../state/server";
import { useClientSettings } from "../hooks/useSettings";
import { useSoftwareKeyboardOpen } from "../hooks/useSoftwareKeyboardOpen";
import { composerSubmissionIntentForKey } from "../composer-logic";
import { splitTransferredFiles } from "../components/chat/workspaceFileDrop";
import {
  clipboardHtmlImageContent,
  clipboardImageNotReady,
  imagesToAttachBesidePastedText,
  shouldHandleComposerAttachmentPaste,
} from "../components/chat/composerAttachmentFiles";

import { useLocation } from "@tanstack/react-router";

import { ArrowUpIcon, PlusIcon } from "lucide-react";

import { useRef, useState } from "react";

import { observeResize } from "../lib/observeResize";
import { useProject } from "../state/entities";
import { useFriday } from "./workspaceSync";
import { fridayComposerId, useWorkspaceDraft } from "./useWorkspaceDraft";

function AttachmentThumbnail({ file }: { readonly file: File }) {
  if (!file.type.startsWith("image/")) return null;
  return (
    <img
      alt=""
      ref={(node) => {
        if (!node) return;
        const url = URL.createObjectURL(file);
        node.src = url;
        return () => URL.revokeObjectURL(url);
      }}
    />
  );
}

// The composer floats over the page, so the page reserves its current height below the content.
function publishComposerHeight(form: HTMLFormElement | null) {
  const page = form?.parentElement;
  if (!form || !page) return;
  return observeResize(form, () => {
    page.style.setProperty("--home-composer-height", `${form.offsetHeight}px`);
  });
}

export function FridayComposer({ projectRef }: { readonly projectRef?: ScopedProjectRef }) {
  const sendShortcut = useClientSettings((settings) => settings.sendShortcut);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const softwareKeyboardOpen = useSoftwareKeyboardOpen();
  const requestedFocus = useLocation({ select: (location) => location.hash === fridayComposerId });
  const { openDraft, openFriday, defaultProject } = useWorkspaceDraft(projectRef);
  const friday = useFriday();
  const assistant = projectRef ? null : friday;
  const [prompt, setPrompt] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [status, setStatus] = useState<"ready" | "opening" | "error" | "clipboard">("ready");
  const opening = useRef(false);
  const picker = useRef<HTMLInputElement>(null);
  const addFiles = (incoming: FileList | readonly File[] | null) => {
    if (!incoming?.length || opening.current) return;
    // Read now: the picker empties its live FileList before React runs the update.
    const added = Array.from(incoming);
    setStatus("ready");
    setFiles((current) => [...current, ...added]);
  };
  const project = useProject(projectRef ?? null);
  const placeholder = project
    ? `Ask anything in ${project.title}…`
    : assistant
      ? "Ask Friday anything…"
      : defaultProject
        ? `New chat in ${defaultProject.title}…`
        : "New chat…";

  async function handoff() {
    if (opening.current || (!prompt.trim() && files.length === 0)) return;
    opening.current = true;
    setStatus("opening");
    try {
      const opened = assistant
        ? await openFriday(assistant, prompt, files)
        : await openDraft(prompt, files);
      setStatus(opened === null ? "error" : "ready");
      if (opened) {
        setPrompt("");
        setFiles([]);
      }
    } catch {
      setStatus("error");
    }
    opening.current = false;
  }

  return (
    <form
      ref={publishComposerHeight}
      data-home-composer=""
      onSubmit={(event) => {
        event.preventDefault();
        void handoff();
      }}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        addFiles(splitTransferredFiles(event.dataTransfer).files);
      }}
    >
      <textarea
        id={fridayComposerId}
        ref={(node) => {
          if (requestedFocus) node?.focus({ preventScroll: true });
        }}
        aria-label={placeholder}
        placeholder={placeholder}
        onPaste={(event) => {
          const transfer = event.clipboardData;
          const split = splitTransferredFiles(transfer);
          if (clipboardImageNotReady({ ...split, types: transfer.types })) {
            event.preventDefault();
            setStatus("clipboard");
            return;
          }
          const plainText = transfer.getData("text/plain");
          const html = clipboardHtmlImageContent(transfer.getData("text/html"));
          if (
            shouldHandleComposerAttachmentPaste({
              files: split.files,
              plainText,
              htmlIsOnlyImage: html === "only-image",
            })
          ) {
            event.preventDefault();
            addFiles(split.files);
          } else {
            addFiles(
              imagesToAttachBesidePastedText({
                files: split.files,
                plainText,
                htmlHasImageAndText: html === "image-and-text",
              }),
            );
          }
        }}
        disabled={status === "opening"}
        rows={1}
        value={prompt}
        onChange={(event) => setPrompt(event.target.value)}
        onKeyDown={(event) => {
          if (
            composerSubmissionIntentForKey({
              event: event.nativeEvent,
              keybindings,
              context: {},
              isSoftwareKeyboardOpen: softwareKeyboardOpen,
              isDraftThread: true,
              sendShortcut,
              prompt,
            }) === "foreground"
          ) {
            event.preventDefault();
            void handoff();
          }
        }}
      />
      {files.length > 0 ? (
        <div data-home-composer-files="">
          {files.map((file, index) => (
            <button
              key={JSON.stringify([file.name, file.size, file.lastModified, index])}
              type="button"
              onClick={() => setFiles(files.filter((_, position) => position !== index))}
              aria-label={`Remove ${file.name}`}
            >
              <AttachmentThumbnail file={file} />
              {file.name} ×
            </button>
          ))}
        </div>
      ) : null}
      {status === "clipboard" && (
        <p data-home-composer-error="" role="alert">
          The pasted image has not finished copying. Paste again in a moment.
        </p>
      )}
      {status === "error" ? (
        <p data-home-composer-error="" role="alert">
          {assistant ? "Friday’s chat is unavailable. Try again." : "Couldn’t start a new thread"}
        </p>
      ) : null}
      <div data-home-composer-actions="">
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            addFiles(event.target.files);
            event.target.value = "";
          }}
        />
        <button
          type="button"
          aria-label="Attach files"
          disabled={status === "opening"}
          onClick={() => picker.current?.click()}
        >
          <PlusIcon />
        </button>
        <button
          type="submit"
          aria-label={assistant ? "Open Friday draft" : "Open draft"}
          disabled={status === "opening" || (!prompt.trim() && files.length === 0)}
        >
          <ArrowUpIcon />
        </button>
      </div>
    </form>
  );
}
