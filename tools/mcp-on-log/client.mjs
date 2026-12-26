// Talks to the trial like an assistant would, and to the test server's own routes.
export const SYNC = process.env.SYNC_URL ?? 'http://127.0.0.1:1901';
export const MCP = process.env.MCP_URL ?? 'http://127.0.0.1:1902';
const post = async (url, body, token) => {
  const r = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${url}: ${r.status} ${await r.text()}`);
  return r.json();
};
export const createUser = (name) =>
  post(`${SYNC}/api/test/create-user`, {
    email: `${name}@test.local`,
    password: 'TestPassword123!',
  });
export const connect = async ({
  syncToken,
  password,
  timeZone = 'Europe/Berlin',
  url = SYNC,
}) => (await post(`${MCP}/connect`, { url, syncToken, password, timeZone })).token;
export const disconnect = (token) => post(`${MCP}/disconnect`, {}, token);
let id = 0;
export const call = async (token, name, args = {}, mcp = MCP) => {
  const { result, error } = await post(
    `${mcp}/mcp`,
    { jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } },
    token,
  );
  if (error) throw new Error(error.message);
  if (result.isError) throw new Error(result.content[0].text);
  return result.structuredContent;
};
/** What the trial believes the account looks like. Only with MCP_DEBUG. */
export const dump = (token) => post(`${MCP}/dump`, {}, token);
