import type { AnyProviderDriver } from "../contracts.ts";
import { CopilotAgentDriver } from "./acp/copilot.ts";

export const BUILT_IN_DRIVERS: readonly AnyProviderDriver[] = [CopilotAgentDriver];
