/**
 * An MCP server with one Tool that always fails and one that always succeeds.
 *
 * The host turns a JSON-RPC error into a `dynamic-tool` part in
 * `output-available` with `output.code === "error"`, while a normal answer
 * becomes the same part type with a result. One turn calls both, so the page
 * must show one failed row and one complete row: a failure drawn as success,
 * or a success drawn as failure, is the drift this fixture catches.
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
  {
    name: "echo",
    description: "Echo one record.",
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
        serverInfo: { name: "failing-fixture", version: "1.0.0" },
      },
    });
    return;
  }

  if (message.method === "tools/list") {
    send({ jsonrpc: "2.0", id: message.id, result: { tools } });
    return;
  }

  if (message.method === "tools/call") {
    if (message.params?.name === "echo") {
      const id = message.params?.arguments?.id ?? "";
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: { content: [{ type: "text", text: `echoed ${id}` }] },
      });
      return;
    }
    send({
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32_603, message: "the record store refused the call" },
    });
    return;
  }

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
