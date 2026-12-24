export const settingsConfig = {
  enabled: { type: "boolean", scope: "module", default: false, apply: "restart", description: "启用 QQ 网关" },
  appId: { type: "string", scope: "module", default: "", apply: "restart", description: "QQ 机器人 AppID" },
  publicUrl: { type: "string", scope: "module", default: "", apply: "restart", description: "Chrona 公开地址" },
  role: { type: "string", scope: "module", default: "", apply: "next-task", description: "QQ 机器人角色提示" },
} as const;
