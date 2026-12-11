/* oxlint-disable t3code/no-untranslated-copy -- Workspace dashboard copy is English-only. */
import type { ReactNode } from "react";

import { RelativeTime } from "~/components/RelativeTime";

import type { SpaceResourceData } from "./model";

export function SpaceCatchUp({
  title,
  catchUp,
  needsMe,
  link,
}: {
  readonly title: string;
  readonly catchUp: SpaceResourceData["catchUp"];
  readonly needsMe: boolean;
  readonly link: ReactNode;
}) {
  return (
    <section data-space-catch-up="">
      <header>
        <h2>{`Catch-up from ${title}`}</h2>
        {catchUp ? (
          <time dateTime={catchUp.updatedAt}>
            <RelativeTime timestamp={catchUp.updatedAt} />
          </time>
        ) : null}
        <span>
          {needsMe ? <small>Needs me</small> : null}
          {link}
        </span>
      </header>
      {catchUp ? <p>{catchUp.text}</p> : null}
    </section>
  );
}
