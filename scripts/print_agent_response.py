"""Print the text + tool calls from a DATA_AGENT_RUN result saved by `snow sql --format json`."""
import json
import sys

raw = open(sys.argv[1]).read()
data = json.loads(raw)
resp = data[0]["RESP"]
content = json.loads(resp) if isinstance(resp, str) else resp
for item in content or []:
    kind = item.get("type")
    if kind == "text":
        print("TEXT:", item["text"])
    elif kind == "tool_use":
        print("TOOL:", item["tool_use"].get("name"), json.dumps(item["tool_use"].get("input"))[:300])
    elif kind == "tool_result":
        tr = item["tool_result"]
        print("RESULT:", tr.get("name"), tr.get("status"))
