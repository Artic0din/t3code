import type { Space } from "./model";
import { requestAnchor } from "./RequestQueue";

export function jumpToRequest(request: Space["waiting"][number]) {
  const card = document.getElementById(requestAnchor(request));
  card?.focus({ preventScroll: true });
  card?.scrollIntoView({ block: "nearest" });
}
