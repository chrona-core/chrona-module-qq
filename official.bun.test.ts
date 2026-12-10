import { expect, test } from "bun:test";
import fc from "fast-check";
import { createQqTokenSource, parseC2cEvent, QQ_MESSAGE_LENGTH, sendQqC2c, splitQqContent } from "./official";

const id = fc.stringOf(fc.constantFrom(..."abcXYZ019_-"), { minLength: 1, maxLength: 32 });
const text = fc.stringOf(fc.constantFrom("a", "中", "😀", "𠮷", "\n", " ", "\r"), { maxLength: 120 });
const attachment = fc.record({
  url: id.map(value => `https://multimedia.nt.qq.com.cn/${value}`),
  filename: id,
  content_type: fc.constantFrom("image/png", "image/jpeg"),
  size: fc.integer({ min: 0, max: 20 * 1024 * 1024 }),
});

const roundTrip = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

test("C2C wire messages preserve text, quote identity and attachment order", () => {
  fc.assert(fc.property(fc.record({
    id, author: fc.record({ user_openid: id }), content: text,
    timestamp: fc.constant("2026-11-24T03:00:00.000Z"),
    message_type: fc.constantFrom(0, 103, "103"),
    msg_elements: fc.array(fc.record({ content: text }), { maxLength: 4 }),
    message_reference: fc.option(fc.record({ message_id: id }), { nil: undefined }),
    referenced_message_id: fc.option(id, { nil: undefined }),
    attachments: fc.array(attachment, { maxLength: 5 }),
  }), wire => {
    const parsed = parseC2cEvent(roundTrip(wire));
    const quotedId = wire.message_reference?.message_id ?? wire.referenced_message_id;
    expect(parsed).toEqual({
      id: wire.id, openid: wire.author.user_openid, content: wire.content, timestamp: wire.timestamp,
      quoted: Number(wire.message_type) === 103 ? wire.msg_elements.map(element => element.content).join("\n") : "",
      ...(quotedId ? { quotedId } : {}),
      ...(wire.attachments.length ? { attachments: wire.attachments.map(file => ({
        url: file.url, name: file.filename, mime: file.content_type, size: file.size,
      })) } : {}),
    });
  }));
});

test("C2C wire messages without a valid id or author are ignored", () => {
  const invalidIdentity = fc.oneof(fc.constant(undefined), fc.constant(null), fc.constant(""), fc.integer(), fc.boolean(), fc.array(id));
  fc.assert(fc.property(id, invalidIdentity, fc.boolean(), (valid, invalid, corruptId) => {
    expect(parseC2cEvent(roundTrip({ id: corruptId ? invalid : valid,
      author: { user_openid: corruptId ? valid : invalid }, content: "synthetic message" }))).toBeNull();
  }));
});

test("invalid outbound messages are rejected before reading credentials or sending", async () => {
  const valid = { openid: "synthetic-owner", content: "synthetic text", format: "text" as const };
  const invalid = fc.oneof(
    fc.oneof(fc.constant(""), id.map(value => `${value}/`), fc.integer({ min: 129, max: 180 }).map(n => "x".repeat(n)))
      .map(openid => ({ ...valid, openid })),
    fc.integer({ min: 1001, max: 1050 }).map(n => ({ ...valid, content: "😀".repeat(n) })),
    fc.constantFrom("", "html", "Markdown").map(format => ({ ...valid, format: format as "text" })),
  );
  let credentialReads = 0, sends = 0;
  const fetch = async () => { sends++; throw Error("Unexpected QQ fetch"); };
  const tokens = createQqTokenSource({ appId: "12345", fetch, readSecret: async () => {
    credentialReads++;
    throw Error("Unexpected credential read");
  } });
  await fc.assert(fc.asyncProperty(invalid, async message => {
    expect(await sendQqC2c({ ...message, tokens, fetch })).toMatchObject({ outcome: "rejected", retryable: false });
    expect([credentialReads, sends]).toEqual([0, 0]);
  }));
});

test("splitting Unicode text preserves order and UTF-16 bounds", () => {
  const content = fc.stringOf(fc.constantFrom("x", "中", "😀", "𠮷", "\n", " "), { maxLength: 300 });
  fc.assert(fc.property(content, fc.integer({ min: 2, max: 60 }), (value, limit) => {
    const parts = splitQqContent(value, limit);
    expect(parts.join("")).toBe(value);
    if (!value) expect(parts).toEqual([""]);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(limit);
      expect(part.length === 0).toBe(value.length === 0);
      expect(part).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/u);
    }
  }));
  const prefix = "中".repeat(QQ_MESSAGE_LENGTH - 1);
  expect(splitQqContent(`${prefix}x`)).toEqual([`${prefix}x`]);
  expect(splitQqContent(`${prefix}😀`)).toEqual([prefix, "😀"]);
  const line = `${"x".repeat(1499)}\n`;
  const next = "y".repeat(600);
  expect(splitQqContent(`${line}${next}`)).toEqual([line, next]);
});
