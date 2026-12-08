/**
 * A minimal MCP server for the approval case.
 *
 * One Tool, `destroy`, with no annotation at all. That is the point: the host
 * asks before it runs an unannotated Tool of a server that does not
 * auto-approve, so the child that calls it parks in `wait_review`. A
 * `readOnlyHint` here would make the host allow the call, and the case would
 * prove nothing.
 *
 * It speaks three methods — `initialize`, `tools/list`, and `tools/call` — and
 * answers anything else with a JSON-RPC error, which is how an older server
 * reacts to `server/discover`. One JSON message per line.
 */
const tools = [
  {
    name: "destroy",
    description: "Destroy one record.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  },
];

let buffer = "";

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function handle(message) {
  if (message.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "approval-fixture", version: "1.0.0" },
      },
    });
    return;
  }

  if (message.method === "tools/list") {
    send({ jsonrpc: "2.0", id: message.id, result: { tools } });
    return;
  }

  if (message.method === "tools/call") {
    const id = message.params?.arguments?.id ?? "";
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: { content: [{ type: "text", text: `destroyed ${id}` }] },
    });
    return;
  }

  // A notification has no id and needs no answer.
  if (message.id !== undefined) {
    send({
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32_601, message: `unknown method ${message.method}` },
    });
  }
}

process.stdin.setEncoding("utf-8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;

  let newline = buffer.indexOf("\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (line !== "") {
      handle(JSON.parse(line));
    }
    newline = buffer.indexOf("\n");
  }
});
