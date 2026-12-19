import type { Plugin as V2Plugin } from "@opencode/plugin"
import { missionRuntimeV2 } from "../runtime/v2/mission-runtime.ts"

const plugin = {
  id: "oak.mission-runtime",
  setup: missionRuntimeV2,
}

export default plugin satisfies Pick<V2Plugin.Plugin, "id" | "setup">
