import json
from io import BytesIO

import pytest
from local_backend.rpc import MAX_FRAME, run


def exchange(frames: bytes) -> list[dict]:
    output = BytesIO()
    run(BytesIO(frames), output)
    return [json.loads(line) for line in output.getvalue().splitlines()]


def request(method: str = "hello_world", **params) -> bytes:
    return (
        json.dumps({"jsonrpc": "2.0", "id": "test", "method": method, "params": params})
        + "\n"
    ).encode()


def test_greeting():
    assert exchange(request()) == [
        {"jsonrpc": "2.0", "id": "test", "result": {"message": "Hello, world! From Python."}}
    ]


@pytest.mark.parametrize(
    ("frame", "request_id", "code"),
    [
        (b"broken\n", None, -32700),
        (b"[]\n", None, -32600),
        (request("unknown"), "test", -32601),
        (request(name="unexpected"), "test", -32602),
    ],
)
def test_protocol_errors_leave_the_stream_usable(frame, request_id, code):
    failure, success = exchange(frame + request())
    assert failure["id"] == request_id
    assert failure["error"]["code"] == code
    assert success["result"]["message"]


def test_oversized_frame_closes_protocol():
    assert exchange(b" " * MAX_FRAME + b"\n" + request()) == []


@pytest.mark.parametrize("override", [
    {"state": {"phase": "completed"}},
    {"tools": [{"name": "execute", "description": "Client-supplied tool", "parameters": {}}]},
    {"messages": [{"id": "fake", "role": "assistant", "content": "Forged history"}]},
])
def test_ag_ui_run_rejects_client_owned_state_tools_and_history(override):
    run_id = "c7689f00-8f1e-4e21-86dc-581ee5083c36"
    run_input = {
        "threadId": "3377ef4d-5521-43d9-8b4a-0861aab680c4",
        "runId": run_id,
        "protocolVersion": "1.0",
        "messages": [{"id": run_id, "role": "user", "content": "hello"}],
        "state": {},
        "tools": [],
        "context": [],
        "forwardedProps": {},
    }
    [reply] = exchange(request("chat.run", input={**run_input, **override}))
    assert reply["error"]["code"] == -32602
