export const moduleConfig = {
  "manifestVersion": 1,
  "version": "0.1.0",
  "provides": {
    "channels": "1.0.0"
  },
  "requires": {
    "chat.channels": "^1.0.0",
    "kernel.lifecycle": "^1.1.0"
  },
  "optional": {
    "notify.delivery": "^1.0.0",
    "mind.memory": "^1.0.0"
  },
  "name": "qq",
  "description": "Chrona's private QQ bot: owner binding, the Chat-backed private conversation, approval buttons, and the QQ channel for the notify module.",
  "entry": "index.ts",
  "keepAlive": true,
  "register": true,
  "uses": [
    "chat.channel-open",
    "chat.channel-send",
    "chat.channel-status",
    "chat.channel-quote",
    "chat.channel-record-notice",
    "notify.approval-decision",
    "notify.follow-up-access",
    "mind.follow-up-authorized",
    "notify.channel",
    "module-callback.mount",
    "notify.send",
    "secrets.get"
  ],
  "secrets": [
    {
      "name": "qq_bot",
      "label": "QQ bot",
      "fields": [
        {
          "name": "clientSecret",
          "label": "AppSecret"
        }
      ]
    }
  ],
  "beforeAgentStart": {
    "tool": "before-agent-start",
    "scope": "channel"
  },
  "tools": [
    {
      "name": "channel-capabilities",
      "contract": "channels",
      "description": "Declares support for opening and sending Chat channel conversations.",
      "visibility": [
        "modules"
      ],
      "readOnly": true,
      "agentCallable": false,
      "parameters": {
        "type": "object",
        "properties": {},
        "required": []
      },
      "output": {
        "type": "object",
        "properties": {
          "chat": {
            "const": true
          }
        },
        "required": [
          "chat"
        ],
        "additionalProperties": false
      }
    },
    {
      "name": "quote",
      "contract": "channels",
      "description": "Look up the exact message marker supplied in this QQ turn if its text is needed.",
      "visibility": [
        "modules",
        "owner"
      ],
      "readOnly": true,
      "retainInput": false,
      "parameters": {
        "type": "object",
        "properties": {
          "marker": {
            "type": "string"
          }
        },
        "required": [
          "marker"
        ]
      },
      "output": {
        "type": "object",
        "properties": {
          "available": {
            "type": "boolean"
          },
          "text": {
            "type": "string"
          }
        },
        "required": [
          "available"
        ],
        "additionalProperties": false
      }
    },
    {
      "name": "before-agent-start",
      "contract": "channels",
      "description": "Provide per-turn context for an authorized run.",
      "visibility": [
        "kernel"
      ],
      "readOnly": true,
      "retainInput": false,
      "parameters": {
        "type": "object",
        "properties": {
          "conversationId": {
            "type": "string"
          },
          "messageId": {
            "type": "string"
          },
          "runId": {
            "type": "string"
          },
          "sourceModuleId": {
            "type": "string"
          },
          "channelModuleId": {
            "type": "string"
          }
        },
        "required": [
          "conversationId",
          "messageId",
          "runId",
          "sourceModuleId",
          "channelModuleId"
        ]
      },
      "output": {
        "type": "object",
        "properties": {
          "system": {
            "type": "string"
          }
        },
        "additionalProperties": false
      }
    },
    {
      "name": "settings",
      "agentTool": false,
      "readOnly": true,
      "description": "Inspect QQ gateway status or validate proposed settings.",
      "visibility": [
        "owner"
      ],
      "output": {
        "anyOf": [
          {
            "type": "object",
            "properties": {
              "version": {
                "const": 1
              },
              "values": {
                "type": "object"
              },
              "sections": {
                "type": "array",
                "items": {
                  "type": "object"
                }
              }
            },
            "required": [
              "version",
              "values",
              "sections"
            ]
          },
          {
            "type": "object",
            "properties": {
              "ok": {
                "type": "boolean"
              },
              "message": {
                "type": "string"
              }
            },
            "required": [
              "ok",
              "message"
            ]
          }
        ]
      },
      "parameters": {
        "type": "object",
        "properties": {
          "action": { "type": "string", "enum": ["read", "validate"] },
          "input": {
            "type": "object",
            "properties": {},
            "additionalProperties": true
          }
        },
        "required": [
          "action"
        ]
      }
    },
    {
      "name": "observation-points",
      "contract": "channels",
      "description": "Read the observation inventory shipped with this exact application version.",
      "visibility": [
        "modules"
      ],
      "readOnly": true,
      "parameters": {
        "type": "object",
        "properties": {}
      },
      "output": {
        "type": "object",
        "properties": {
          "json": {
            "type": "string"
          }
        },
        "required": [
          "json"
        ],
        "additionalProperties": false
      }
    },
    {
      "name": "follow-up-status",
      "contract": "channels",
      "readOnly": true,
      "description": "Read proof of the original notification and its correlated owner reply for Notify.",
      "visibility": [
        "modules"
      ],
      "idempotent": true,
      "retainInput": false,
      "parameters": {
        "type": "object",
        "required": [
          "key"
        ],
        "properties": {
          "key": {
            "type": "string"
          }
        }
      },
      "output": {
        "type": "object",
        "required": [
          "receipt",
          "acceptedAt",
          "reply",
          "coveredThrough"
        ],
        "properties": {
          "receipt": {
            "type": [
              "string",
              "null"
            ]
          },
          "acceptedAt": {
            "type": [
              "string",
              "null"
            ]
          },
          "coveredThrough": {
            "type": [
              "string",
              "null"
            ]
          },
          "coverageGap": {
            "type": "boolean"
          },
          "reply": {
            "anyOf": [
              {
                "type": "null"
              },
              {
                "type": "object",
                "properties": {
                  "value": {
                    "type": "string",
                    "enum": [
                      "start",
                      "pause",
                      "cancel"
                    ]
                  },
                  "receivedAt": {
                    "type": "string"
                  }
                },
                "required": [
                  "value",
                  "receivedAt"
                ],
                "additionalProperties": false
              }
            ]
          }
        },
        "additionalProperties": false
      }
    },
    {
      "name": "deliver",
      "contract": "channels",
      "agentTool": false,
      "description": "Send one notification to the bound owner. Returns the delivery outcome; never retried by Chrona.",
      "visibility": [
        "modules"
      ],
      "output": {
        "anyOf": [
          {
            "type": "object",
            "properties": {
              "outcome": {
                "const": "accepted"
              },
              "receiptRef": {
                "type": [
                  "string",
                  "null"
                ]
              }
            },
            "required": [
              "outcome",
              "receiptRef"
            ],
            "additionalProperties": false
          },
          {
            "type": "object",
            "properties": {
              "outcome": {
                "const": "rejected"
              },
              "retryable": {
                "type": "boolean"
              },
              "error": {
                "type": "string"
              }
            },
            "required": [
              "outcome",
              "retryable",
              "error"
            ],
            "additionalProperties": false
          },
          {
            "type": "object",
            "properties": {
              "outcome": {
                "const": "uncertain"
              },
              "error": {
                "type": "string"
              }
            },
            "required": [
              "outcome",
              "error"
            ],
            "additionalProperties": false
          }
        ]
      },
      "parameters": {
        "type": "object",
        "required": [
          "key",
          "title",
          "body"
        ],
        "properties": {
          "key": {
            "type": "string"
          },
          "title": {
            "type": "string"
          },
          "body": {
            "type": "string"
          },
          "format": {
            "type": "string",
            "enum": [
              "text",
              "markdown"
            ],
            "description": "Explicit message format; omitted means text."
          },
          "link": {
            "type": "string"
          },
          "recipient": {
            "type": "string"
          },
          "binding": {
            "type": "string"
          },
          "followUpKey": {
            "type": "string"
          },
          "followUpSession": {
            "type": "string"
          },
          "followUpHours": {
            "type": "integer"
          },
          "approval": {
            "type": "string"
          },
          "scoped": {
            "type": "boolean"
          }
        }
      }
    },
    {
      "name": "request-status",
      "contract": "channels",
      "agentTool": false,
      "readOnly": true,
      "description": "Read the bound owner's persisted QQ request by exact inbound requestId, or omit it to inspect the latest timestamped intake. Reports intake, Chat-owned execution, generated reply metadata, and QQ delivery evidence. Latest intake must be correlated with the user's issue. Platform acceptance does not establish that the user saw the message.",
      "visibility": [
        "owner",
        "modules"
      ],
      "idempotent": true,
      "parameters": {
        "type": "object",
        "properties": {
          "requestId": {
            "type": "string"
          }
        }
      },
      "output": {
        "type": "object"
      }
    },
    {
      "name": "reply",
      "contract": "channels",
      "agentTool": false,
      "policy": "ask",
      "description": "A reply in the qq:dm conversation: a passive reply to the message it answers while that window lasts, otherwise through notify.send.",
      "visibility": [
        "modules"
      ],
      "output": {
        "type": "object",
        "properties": {
          "delivered": {
            "type": "string"
          }
        },
        "required": [
          "delivered"
        ],
        "additionalProperties": false
      },
      "parameters": {
        "type": "object",
        "required": [
          "session",
          "message",
          "text",
          "workspace"
        ],
        "properties": {
          "session": {
            "type": "string"
          },
          "message": {
            "type": "string"
          },
          "text": {
            "type": "string"
          },
          "workspace": {
            "type": "string"
          },
          "format": {
            "type": "string",
            "enum": [
              "text",
              "markdown"
            ]
          },
          "attachments": {
            "type": "string",
            "description": "JSON array of the reply's files, with appId"
          },
          "in-reply-to": {
            "type": "string"
          }
        }
      }
    }
  ],
  "effects": [
    "network"
  ],
  "data": {
    "schema": 2,
    "migrate": "migrate-storage.ts"
  },
  "tests": [
    "test.ts",
    "format-test.ts",
    "regression-test.ts",
    "approval-test.ts"
  ],
  "metadata": {
    "schema": 1,
    "title": "QQ",
    "titleZh": "QQ",
    "description": "在 QQ 中接收私聊和通知。",
    "descriptionEn": "Connect private conversations and notifications to QQ.",
    "category": "Connectivity",
    "categoryZh": "连接",
    "icon": "messages-square"
  }
};
