import { describe, expect, test } from "vitest";

import {
  encodeChannelMessage,
  OUTBOX_DELIVERY_KINDS,
  parseChannelMessage,
  parseOutboxNotify,
} from "../src/ws-protocol";

describe("channel protocol", () => {
  test("encodes a message without data as type only", () => {
    expect(encodeChannelMessage({ type: "hello" })).toBe('{"type":"hello"}');
  });

  test("parses a message without data", () => {
    expect(parseChannelMessage('{"type":"world"}')).toStrictEqual({
      type: "world",
    });
  });

  test("keeps the data payload", () => {
    expect(
      parseChannelMessage('{"type":"world","data":{"ok":true}}')
    ).toStrictEqual({ data: { ok: true }, type: "world" });
  });

  test("rejects a message that is not JSON", () => {
    expect(() => parseChannelMessage("hello")).toThrow(/not JSON/);
  });

  test("rejects a message that is not an object", () => {
    expect(() => parseChannelMessage('["hello"]')).toThrow(/JSON object/);
  });

  test("rejects a message without a type", () => {
    expect(() => parseChannelMessage('{"data":1}')).toThrow(/type/);
  });

  test("rejects a field outside type and data", () => {
    expect(() => parseChannelMessage('{"type":"hello","extra":1}')).toThrow(
      /unexpected message field/
    );
  });
});

describe("outbox notify protocol", () => {
  test("exports all four Outbox delivery kinds", () => {
    expect(OUTBOX_DELIVERY_KINDS).toStrictEqual([
      "done",
      "wait_review",
      "interrupted",
      "error",
    ]);
  });

  test("parses done, wait_review, interrupted, and error deliveries", () => {
    const parsed = parseOutboxNotify({
      items: [
        {
          body: "All tests pass.",
          id: "outbox-1",
          kind: "done",
          sessionId: "s1",
          title: "Build",
          turnId: "t1",
        },
        {
          body: "bash",
          id: "outbox-2",
          kind: "wait_review",
          reason: "approval",
          sessionId: "s2",
          title: "Deploy",
          turnId: "t2",
        },
        {
          body: "",
          id: "outbox-3",
          kind: "interrupted",
          reason: "budget",
          sessionId: "s3",
          title: "Refactor",
          turnId: "t3",
        },
        {
          body: "Upstream timed out",
          id: "outbox-4",
          kind: "error",
          sessionId: "s4",
          title: "Nightly",
          turnId: null,
        },
      ],
    });

    expect(parsed.items).toStrictEqual([
      {
        body: "All tests pass.",
        id: "outbox-1",
        kind: "done",
        sessionId: "s1",
        title: "Build",
        turnId: "t1",
      },
      {
        body: "bash",
        id: "outbox-2",
        kind: "wait_review",
        reason: "approval",
        sessionId: "s2",
        title: "Deploy",
        turnId: "t2",
      },
      {
        body: "",
        id: "outbox-3",
        kind: "interrupted",
        reason: "budget",
        sessionId: "s3",
        title: "Refactor",
        turnId: "t3",
      },
      {
        body: "Upstream timed out",
        id: "outbox-4",
        kind: "error",
        sessionId: "s4",
        title: "Nightly",
        turnId: null,
      },
    ]);
  });

  test("rejects missing or unknown kind and mismatched reason", () => {
    expect(() =>
      parseOutboxNotify({
        items: [
          {
            body: "ok",
            id: "outbox-1",
            sessionId: "s1",
            title: "Build",
            turnId: "t1",
          },
        ],
      })
    ).toThrow(/kind/);

    expect(() =>
      parseOutboxNotify({
        items: [
          {
            body: "ok",
            id: "outbox-1",
            kind: "aborted",
            sessionId: "s1",
            title: "Build",
            turnId: "t1",
          },
        ],
      })
    ).toThrow(/kind/);

    expect(() =>
      parseOutboxNotify({
        items: [
          {
            body: "",
            id: "outbox-2",
            kind: "done",
            reason: "loop",
            sessionId: "s1",
            title: "Build",
            turnId: "t1",
          },
        ],
      })
    ).toThrow(/reason/);

    expect(() =>
      parseOutboxNotify({
        items: [
          {
            body: "",
            id: "outbox-3",
            kind: "wait_review",
            reason: "budget",
            sessionId: "s1",
            title: "Build",
            turnId: "t1",
          },
        ],
      })
    ).toThrow(/reason/);

    expect(() =>
      parseOutboxNotify({
        items: [
          {
            body: "",
            id: "outbox-4",
            kind: "error",
            sessionId: "s1",
            title: "Build",
            turnId: "",
          },
        ],
      })
    ).toThrow(/bad field/);
  });

  test("rejects an unexpected extra field on a delivery item", () => {
    expect(() =>
      parseOutboxNotify({
        items: [
          {
            body: "ok",
            extra: true,
            id: "outbox-5",
            kind: "done",
            sessionId: "s1",
            title: "Build",
            turnId: "t1",
          },
        ],
      })
    ).toThrow(/unexpected field "extra"/);
  });
});
