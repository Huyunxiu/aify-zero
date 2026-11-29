import { describe, expect, test } from "vitest";

import { createTestServer } from "./helpers";

describe("MCP authorization callback route", () => {
  test("answers an expired page when the state is unknown", async () => {
    const server = await createTestServer("aify-mcp-callback-");

    try {
      const response = await server.app.request(
        "/api/mcp/oauth/callback?state=unknown"
      );

      expect(response.status).toBe(400);
      await expect(response.text()).resolves.toContain(
        "This authorization request expired"
      );
    } finally {
      await server.close();
    }
  });
});
