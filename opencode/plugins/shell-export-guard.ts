import type { Plugin as V2Plugin } from "@opencode/plugin"
import { shellExportGuardV2 } from "../runtime/v2/shell-export-guard.ts"

const plugin = {
  id: "oak.shell-export-guard",
  setup: shellExportGuardV2,
}

export default plugin satisfies Pick<V2Plugin.Plugin, "id" | "setup">
