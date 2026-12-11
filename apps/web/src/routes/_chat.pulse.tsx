import { createFileRoute } from "@tanstack/react-router";

import { PulsePage } from "../workspaceDashboard/PulsePage";

export const Route = createFileRoute("/_chat/pulse")({ component: PulsePage });
