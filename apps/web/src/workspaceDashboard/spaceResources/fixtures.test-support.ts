/* oxlint-disable t3code/no-untranslated-copy -- Fixture strings model project documents and meeting data supplied by a feed. */
import { EnvironmentId, ProjectId } from "@t3tools/contracts";

import type { SpaceResourceData } from "./model";

export const fixtureProject = {
  environmentId: EnvironmentId.make("studio"),
  projectId: ProjectId.make("release"),
};
export const otherEnvironment = {
  ...fixtureProject,
  environmentId: EnvironmentId.make("laptop"),
};
export const otherProject = {
  ...fixtureProject,
  projectId: ProjectId.make("workbench"),
};

const updatedAt = "2026-11-02T10:00:00.000Z";
const unsafeHtml = `<article><h1>Release checklist</h1><p>Confirm the installer.</p>
<script>parent.postMessage("space-preview-script", "*")</script>
<meta http-equiv="refresh" content="0;url=/preview-should-not-navigate">
<img src="/preview-should-not-load" onerror="parent.postMessage('space-preview-script','*')">
<a href="javascript:void(0)">Skipped action</a>
<form action="/preview-should-not-submit"><input name="secret"></form></article>`;
const unsafeSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">
<rect width="10" height="10" fill="teal"/>
<script>parent.postMessage("space-preview-script", "*")</script>
</svg>`;

export const fixtureResources = {
  project: fixtureProject,
  files: [
    {
      id: "handoff",
      name: "Release handoff.md",
      description: "Installer owners and review dates",
      pinned: true,
      updatedAt,
      preview: { type: "text", text: "The desktop team owns the installer smoke test." },
    },
    {
      id: "scope",
      name: "Release scope.md",
      preview: { type: "text", text: "The release starts with the desktop installer." },
      sizeBytes: 53,
      updatedAt,
    },
    {
      id: "shape",
      name: "Window diagram.svg",
      mimeType: "image/svg+xml",
      preview: { type: "text", text: unsafeSvg },
    },
    {
      id: "matrix",
      name: "Smoke matrix.csv",
      mimeType: "text/csv",
      preview: {
        type: "text",
        text: 'Platform,Owner,Result\r\n"Desktop, Intel",Release,Pending\r\nDesktop ARM,QA,Passed',
      },
    },
    {
      id: "checklist",
      name: "Checklist.html",
      preview: { type: "text", text: unsafeHtml },
    },
  ],
  meetings: [
    {
      id: "review",
      title: "Installer review",
      heldAt: updatedAt,
      recap: "QA reproduced the upgrade warning on Intel and saved the logs.",
      decisions: ["Keep the previous version available until the warning is fixed."],
    },
  ],
  catchUp: { text: "The release is ready for a smoke test on Intel.", updatedAt },
} satisfies SpaceResourceData;
