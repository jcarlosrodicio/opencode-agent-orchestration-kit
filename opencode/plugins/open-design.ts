import type { Plugin as V2Plugin } from "@opencode/plugin"
import { openDesignV2 } from "../runtime/v2/open-design.ts"

const plugin = {
  id: "oak.open-design",
  setup: openDesignV2,
}

export default plugin satisfies Pick<V2Plugin.Plugin, "id" | "setup">
