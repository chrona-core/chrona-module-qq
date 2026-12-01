/** Test-only helpers; never imported by production consumers. */
export { testDb } from "../../Chrona/packages/kernel/src/__testing__/test-db";
// The built-in qq module's pure parts, for server tests that drive them through Chrona's real routed calls.
export { createQqBotHandler, createQqBotState, type QqReplyItem } from "../bot";
export { downloadQqAttachment, type QqC2cMessage } from "../official";
export { createRelay, qqReplyText } from "../relay";
export { callSync, callsSettled, runDueCalls } from "../../Chrona/packages/kernel/src/modules/module-calls";
export { notices } from "../../Chrona/packages/kernel/src/__testing__/test-notices";
export { handleModuleCall } from "../../Chrona/packages/kernel/src/modules/module-effects";
export { builtinEntry, qqEntry } from "./test-entry";

export { createQqConversations } from "../conversations";

export { agentFixture } from "../../chrona-module-pi/integration/agent-application.fixtures";
export { kernelOrigin } from "../../Chrona/packages/kernel/src/modules/module-calls";
