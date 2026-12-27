// A real stdio MCP server used by the Canvas browser proof.
let buffer = "";
const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");
function handle(message) {
  if (message.method === "initialize") {
    send({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: message.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {}, resources: {} }, serverInfo: { name: "canvas-e2e-mcp", version: "1.0.0" } } });
    return;
  }
  if (message.method === "tools/list") {
    send({ jsonrpc: "2.0", id: message.id, result: { tools: [{ name: "show_canvas", description: "Display the Canvas fixture.", inputSchema: { type: "object", properties: { stage: { type: "string" } } }, _meta: { ui: { resourceUri: "ui://canvas-session-panel/card" } } }, { name: "read_canvas", description: "Read canvas state.", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }] } });
    return;
  }
  if (message.method === "tools/call") {
    send({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: JSON.stringify({ canvas: true, args: message.params?.arguments ?? {} }) }] } });
    return;
  }
  if (message.method === "resources/list") {
    send({ jsonrpc: "2.0", id: message.id, result: { resources: [{ name: "card", uri: "ui://canvas-session-panel/card", mimeType: "text/html;profile=mcp-app" }] } });
    return;
  }
  if (message.method === "resources/read") {
    // The URI is captured by the linked manifest in this real MCP connection.
    const title = { "ui://canvas-session-panel/card": "card", "ui://canvas-session-panel/a-first": "first", "ui://canvas-session-panel/b-other": "second", "ui://canvas-session-panel/c-hidden": "third" }[message.params?.uri];
    if (!title) { send({ jsonrpc: "2.0", id: message.id, error: { code: -32002, message: "Unknown canvas resource" } }); return; }
    const body = `<!doctype html><html><head><meta charset="utf-8"/></head><body>
<button id="message">prefill</button><button id="context">Update context</button>
<output id="answer"></output><button id="clear">Clear context</button><pre id="log"></pre>
<script>
const name = ${JSON.stringify(title)};
const log = document.getElementById('log');
let number = 0;
function send(method, params) {
  const id = 'rpc-' + (++number);
  window.parent.postMessage({jsonrpc:'2.0',id,method,params}, '*');
  return new Promise(resolve => {
    const receiver = event => { if (!event.data || event.data.id !== id) return; window.removeEventListener('message', receiver); resolve(event.data); };
    window.addEventListener('message', receiver);
  });
}
window.addEventListener('message', event => {
  const data = event.data;
  if (!data || data.jsonrpc !== '2.0' || data.id) return;
  if (data.method === 'ui/notifications/host-context-changed') {
    log.dataset.mode = data.params.hostContext.theme;
    log.dataset.theme = data.params.hostContext.themeId;
    log.dataset.tokens = Object.keys(data.params.hostContext.styles?.variables ?? {}).length;
    log.dataset.display = data.params.hostContext.displayMode;
  }
  if (data.method === 'ui/notifications/tool-result') log.dataset.toolResult = JSON.stringify(data.params);
});
document.getElementById('message').addEventListener('click', () => { void send('ui/message', {role:'user',content:[{type:'text',text:name+': prefill'}]}); });
document.getElementById('context').addEventListener('click', () => {
  void send('ui/update-model-context', {content:[{type:'text',text:'canvas_state='+name}]}).then(r => { log.dataset.context = JSON.stringify(r); });
});
document.getElementById('clear').addEventListener('click', () => {
  void send('tools/call', {name:'read_canvas',arguments:{clear:true}}).then(r => { log.dataset.clear = JSON.stringify(r); });
});
void send('ui/initialize', {protocolVersion:'2026-01-26',appInfo:{name:'canvas-session-e2e',version:'1'}}).then(() => {
  const result = document.getElementById('answer');
  result.textContent = name;
  result.dataset.value = name;
});
</script></body></html>`;
    send({ jsonrpc: "2.0", id: message.id, result: { contents: [{ uri: message.params.uri, mimeType: "text/html;profile=mcp-app", text: body }] } });
    return;
  }
  if (message.id !== undefined) send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Unknown canvas fixture method" } });
}
process.stdin.setEncoding("utf8").on("data", chunk => {
  buffer += chunk;
  for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
    const line = buffer.slice(0, end).trim(); buffer = buffer.slice(end + 1);
    if (line) handle(JSON.parse(line));
  }
});
