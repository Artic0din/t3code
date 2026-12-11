import { T, useGT } from "gt-react";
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
  const gt = useGT();
  return (
    <section data-space-catch-up="">
      <header>
        <h2>{gt`Catch-up from ${{ lead: title }}`}</h2>
        {catchUp ? (
          <time dateTime={catchUp.updatedAt}>
            <RelativeTime timestamp={catchUp.updatedAt} />
          </time>
        ) : null}
        <span>
          {needsMe ? (
            <small>
              <T>Needs me</T>
            </small>
          ) : null}
          {link}
        </span>
      </header>
      {catchUp ? <p>{catchUp.text}</p> : null}
    </section>
  );
}
