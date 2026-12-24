export const buildConfig = {
  "steps": [
    {
      "type": "bun",
      "target": "linux-x64",
      "toolchain": "1.4.5",
      "entry": "index.ts",
      "inputs": [
        "bot.ts",
        "bun.lock",
        "chat-conversations.ts",
        "index.ts",
        "observation-points.json",
        "official.ts",
        "package.json",
        "relay.ts"
      ],
      "outputs": ["index.ts"]
    },
    {
      "type": "bun",
      "target": "linux-x64",
      "toolchain": "1.4.5",
      "entry": "migrate-storage.ts",
      "inputs": [
        "bun.lock",
        "migrate-storage.ts",
        "package.json"
      ],
      "outputs": ["migrate-storage.ts"]
    },
    {
      "type": "bun",
      "target": "linux-x64",
      "toolchain": "1.4.5",
      "entry": "test.ts",
      "inputs": [
        "bun.lock",
        "package.json",
        "test.ts"
      ],
      "outputs": ["test.ts"]
    },
    {
      "type": "bun",
      "target": "linux-x64",
      "toolchain": "1.4.5",
      "entry": "format-test.ts",
      "inputs": [
        "bot.ts",
        "bun.lock",
        "format-test.ts",
        "official.ts",
        "package.json"
      ],
      "outputs": ["format-test.ts"]
    },
    {
      "type": "bun",
      "target": "linux-x64",
      "toolchain": "1.4.5",
      "entry": "approval-test.ts",
      "inputs": [
        "approval-test.ts",
        "bot.ts",
        "bun.lock",
        "official.ts",
        "package.json",
        "relay.ts"
      ],
      "outputs": ["approval-test.ts"]
    },
    {
      "type": "bun",
      "target": "linux-x64",
      "toolchain": "1.4.5",
      "entry": "regression-test.ts",
      "inputs": [
        "bot.ts",
        "bun.lock",
        "chat-conversations.ts",
        "official.ts",
        "package.json",
        "regression-test.ts",
        "relay.ts"
      ],
      "outputs": ["regression-test.ts"]
    },
    {
      "type": "bun",
      "target": "linux-x64",
      "toolchain": "1.4.5",
      "entry": "unconfigured-harness.ts",
      "inputs": [
        "bot.ts",
        "bun.lock",
        "chat-conversations.ts",
        "index.ts",
        "observation-points.json",
        "official.ts",
        "package.json",
        "relay.ts",
        "unconfigured-harness.ts"
      ],
      "outputs": ["unconfigured-harness.ts"]
    },
    {
      "type": "bun",
      "target": "linux-x64",
      "toolchain": "1.4.5",
      "entry": "offline-harness.ts",
      "inputs": [
        "bot.ts",
        "bun.lock",
        "chat-conversations.ts",
        "index.ts",
        "observation-points.json",
        "official.ts",
        "offline-harness.ts",
        "package.json",
        "relay.ts"
      ],
      "outputs": ["offline-harness.ts"]
    },
    {
      "type": "bun",
      "target": "linux-x64",
      "toolchain": "1.4.5",
      "entry": "bind-code.ts",
      "inputs": [
        "bind-code.ts",
        "bot.ts",
        "bun.lock",
        "official.ts",
        "package.json"
      ],
      "outputs": ["bind-code.ts"]
    }
  ],
  "assets": [
    {
      "path": "observation-declarations.json",
      "sha256": "81b9e8c1591b1b97ae4e06300f99547d8802f4804dacedd1dbe3aff763698473"
    },
    {
      "path": "observation-points.json",
      "sha256": "be32d7c9ab328de5f2e05f76d76999e517fcf4c3aa7520c795886cce2be3eacc"
    }
  ]
};
