"""A model-free Harbor agent for the Docker CI job. It sees only the task's HTTP service."""

import shlex

from harbor.agents.base import BaseAgent
from harbor.agents.capabilities import AgentCapabilities


class ScriptedAgent(BaseAgent):
    capabilities = AgentCapabilities(mcp_servers=True)

    @staticmethod
    def name():
        return "mrbench-smoke"

    def version(self):
        return "1"

    async def setup(self, environment):
        if len(self.mcp_servers) != 1 or self.mcp_servers[0].name != "task":
            raise ValueError("Expected the task MCP server")

    async def run(self, instruction, environment, context):
        result = await environment.exec(shlex.join(["python", "-c", PROBE, self.mcp_servers[0].url]))
        if result.return_code:
            raise RuntimeError(result.stderr or result.stdout)


# The standard image needs only Python. A stateless JSON response is required for each request.
PROBE = '''
import json, sys, urllib.request

def rpc(number, method, params):
    payload = {"jsonrpc": "2.0", "id": number, "method": method, "params": params}
    request = urllib.request.Request(sys.argv[1], data=json.dumps(payload).encode(),
        headers={"Accept": "application/json, text/event-stream", "Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=10) as response:
        return json.load(response)["result"]

rpc(1, "initialize", {"protocolVersion": "2025-03-26", "capabilities": {},
                       "clientInfo": {"name": "smoke", "version": "1"}})
tools = {tool["name"] for tool in rpc(2, "tools/list", {})["tools"]}
assert "submit_answer" in tools
if "http_request" in tools:
    call = {"method": "GET", "url": "https://lakes.test/api/lakes"}
    assert not rpc(3, "tools/call", {"name": "http_request", "arguments": call}).get("isError")
assert not rpc(4, "tools/call", {"name": "submit_answer", "arguments": {"answer": "Protocol check"}}).get("isError")
'''
