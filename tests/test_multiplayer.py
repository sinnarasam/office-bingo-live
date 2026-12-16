"""Integration tests for multiplayer flow and server-authoritative rules."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fastapi.testclient import TestClient
from server import app, rooms


def send(ws, event, data=None, rid=1):
    ws.send_json({"event": event, "data": data or {}, "requestId": rid})
    msg = ws.receive_json()
    assert msg["event"] == "ack", msg
    return msg["data"]


def receive_state(ws):
    msg = ws.receive_json()
    assert msg["event"] == "room:state", msg
    return msg["data"]


def test_multiplayer_flow_and_win():
    rooms.clear()
    with TestClient(app) as client:
        assert client.get("/").status_code == 200
        assert client.get("/static/app.js").status_code == 200
        assert client.get("/static/realtime.js").status_code == 200
        assert client.get("/health").json()["ok"]
        with client.websocket_connect("/ws") as a:
            resp = send(a, "room:create", {"name": "직장인A"})
            assert resp["ok"]
            code, a_token = resp["code"], resp["token"]
            a_state = receive_state(a)
            assert a_state["status"] == "waiting"
            assert len(a_state["self"]["board"]) == 25
            assert a_state["players"][0]["isHost"]
            assert not send(a, "game:start")["ok"]
            with client.websocket_connect("/ws") as b:
                resp2 = send(b, "room:join", {"name": "동료B", "code": code})
                assert resp2["ok"]
                b_token = resp2["token"]
                a_state, b_state = receive_state(a), receive_state(b)
                assert len(a_state["players"]) == 2
                assert a_state["self"]["board"] != b_state["self"]["board"]
                assert not send(b, "game:start")["ok"]
                assert send(a, "game:start")["ok"]
                a_state, b_state = receive_state(a), receive_state(b)
                assert a_state["status"] == b_state["status"] == "playing"
                with client.websocket_connect("/ws") as c:
                    assert not send(c, "room:join", {"name": "늦게온C", "code": code})["ok"]
                assert not send(a, "board:toggle", {"index": -1})["ok"]
                assert not send(a, "board:toggle", {"index": True})["ok"]
                assert not send(b, "game:reset")["ok"]
                # Three lines: first row, second row, first column => 13 cells.
                win_marks = set(range(10)) | {10, 15, 20}
                for i in sorted(win_marks):
                    assert send(a, "board:toggle", {"index": i})["ok"]
                    a_state, b_state = receive_state(a), receive_state(b)
                assert a_state["status"] == "finished"
                assert a_state["winnerName"] == "직장인A"
                assert a_state["players"][0]["lines"] >= 3
                assert b_state["players"][0]["name"] == "직장인A"
                assert not send(b, "board:toggle", {"index": 3})["ok"]
                assert send(a, "game:reset")["ok"]
                a_state, b_state = receive_state(a), receive_state(b)
                assert a_state["status"] == "waiting"
                assert all(not mark for mark in b_state["self"]["marks"])
                assert a_state["winnerId"] is None
                # Token rejoin after the original socket goes offline.
            a_state = receive_state(a)  # B disconnect update.
            assert a_state["players"][1]["connected"] is False
            with client.websocket_connect("/ws") as b_again:
                resumed = send(b_again, "room:join", {"code": code, "name": "다른 이름", "token": b_token})
                assert resumed["ok"] and resumed["token"] == b_token
                a_state, b_state = receive_state(a), receive_state(b_again)
                assert len(b_state["players"]) == 2
                assert any(p["name"] == "동료B" for p in b_state["players"])
                assert send(b_again, "room:leave")["ok"]
                a_state = receive_state(a)
                assert len(a_state["players"]) == 1
            assert send(a, "room:leave")["ok"]
            assert code not in rooms


def test_name_and_invite_validation():
    rooms.clear()
    with TestClient(app) as client:
        with client.websocket_connect("/ws") as a:
            assert not send(a, "room:create", {"name": "A"})["ok"]
            assert not send(a, "room:create", {"name": "<script>"})["ok"]
            assert not send(a, "room:join", {"code": "NOTHERE", "name": "참여자"})["ok"]
            created = send(a, "room:create", {"name": "정상참여자"})
            assert created["ok"]
            receive_state(a)
            assert not send(a, "board:toggle", {"index": 0})["ok"]
            assert send(a, "room:leave")["ok"]
