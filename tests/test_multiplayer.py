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
                assert a_state["turnId"] == a_state["self"]["id"]  # first joiner goes first
                assert not send(b, "board:toggle", {"index": 0})["ok"]  # not B's turn
                assert not send(a, "board:toggle", {"index": -1})["ok"]
                assert not send(a, "board:toggle", {"index": True})["ok"]
                assert not send(b, "game:reset")["ok"]
                assert not send(b, "game:end")["ok"]
                # A picks a phrase: it is checked on both boards and the turn passes to B.
                phrase = a_state["self"]["board"][0]
                assert send(a, "board:toggle", {"index": 0})["ok"]
                a_state, b_state = receive_state(a), receive_state(b)
                assert b_state["self"]["marks"][b_state["self"]["board"].index(phrase)]
                assert a_state["self"]["marks"][0]
                assert b_state["turnId"] == b_state["self"]["id"]
                assert b_state["lastCall"]["phrase"] == phrase
                assert b_state["picks"][phrase]["name"] == "직장인A"  # name stamp source
                assert not send(a, "board:toggle", {"index": 1})["ok"]  # A already picked this turn
                # B cannot pick an already-called phrase.
                assert not send(b, "board:toggle", {"index": b_state["self"]["board"].index(phrase)})["ok"]
                # Host can skip a turn.
                assert send(a, "turn:skip")["ok"]
                a_state, b_state = receive_state(a), receive_state(b)
                assert a_state["turnId"] == a_state["self"]["id"]
                # Play alternately until someone completes 3 lines.
                states = {"a": a_state, "b": b_state}
                socks = {"a": a, "b": b}
                for _ in range(30):
                    if states["a"]["status"] == "finished":
                        break
                    who = "a" if states["a"]["turnId"] == states["a"]["self"]["id"] else "b"
                    me = states[who]["self"]
                    idx = me["marks"].index(False)
                    assert send(socks[who], "board:toggle", {"index": idx})["ok"]
                    states["a"], states["b"] = receive_state(a), receive_state(b)
                a_state, b_state = states["a"], states["b"]
                assert a_state["status"] == "finished"
                assert a_state["winnerName"]
                assert a_state["players"][0]["lines"] >= 3
                assert not send(b, "board:toggle", {"index": 3})["ok"]
                assert send(a, "game:reset")["ok"]
                a_state, b_state = receive_state(a), receive_state(b)
                assert a_state["status"] == "waiting"
                assert all(not mark for mark in b_state["self"]["marks"])
                assert a_state["winnerId"] is None and a_state["calledCount"] == 0
                assert a_state["picks"] == {}
                # Host can end a running game without a winner.
                assert send(a, "game:start")["ok"]
                receive_state(a), receive_state(b)
                assert send(a, "game:end")["ok"]
                a_state, b_state = receive_state(a), receive_state(b)
                assert a_state["status"] == "finished" and a_state["endedByHost"] and a_state["winnerId"] is None
                assert send(a, "game:reset")["ok"]
                receive_state(a), receive_state(b)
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


def test_turn_passes_and_host_returns():
    rooms.clear()
    with TestClient(app) as client:
        with client.websocket_connect("/ws") as a:
            r = send(a, "room:create", {"name": "방장A"}); code, a_token = r["code"], r["token"]
            receive_state(a)
            with client.websocket_connect("/ws") as b, client.websocket_connect("/ws") as c:
                send(b, "room:join", {"name": "동료B", "code": code}); receive_state(a); receive_state(b)
                send(c, "room:join", {"name": "동료C", "code": code}); receive_state(a); receive_state(b); receive_state(c)
                assert send(a, "game:start")["ok"]
                a_s, b_s, c_s = receive_state(a), receive_state(b), receive_state(c)
                order = a_s["turnOrder"]
                names = {p["id"]: p["name"] for p in a_s["players"]}
                assert [names[i] for i in order] == ["방장A", "동료B", "동료C"]
                assert send(a, "board:toggle", {"index": 0})["ok"]
                a_s, b_s, c_s = receive_state(a), receive_state(b), receive_state(c)
                assert names[b_s["turnId"]] == "동료B"
            # B and C disconnected -> host may be alone; turn must go back to A.
            st = receive_state(a)
            while any(p["connected"] for p in st["players"] if p["name"] != "방장A"):
                st = receive_state(a)
            assert names[st["turnId"]] == "방장A"
            assert st["hostId"] == st["self"]["id"]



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


def test_timer_reactions_and_screen():
    import time as _time
    from server import check_turn_clocks
    rooms.clear()
    with TestClient(app) as client:
        with client.websocket_connect("/ws") as a, client.websocket_connect("/ws") as b:
            code = send(a, "room:create", {"name": "방장A"})["code"]
            receive_state(a)
            send(b, "room:join", {"name": "동료B", "code": code}); receive_state(a); receive_state(b)
            # Settings: host only, allowed values only.
            assert not send(b, "settings:update", {"turnSeconds": 15})["ok"]
            assert not send(a, "settings:update", {"turnSeconds": 7})["ok"]
            assert send(a, "settings:update", {"turnSeconds": 15})["ok"]
            st = receive_state(a); receive_state(b)
            assert st["turnSeconds"] == 15 and st["turnRemaining"] is None
            # Projector screen joins as a watcher and gets state without a board of its own.
            with client.websocket_connect("/ws") as screen:
                assert not send(screen, "room:watch", {"code": "NOPE00"})["ok"]
                assert send(screen, "room:watch", {"code": code})["ok"]
                sc = receive_state(screen); receive_state(a); receive_state(b)
                assert sc["self"] is None and len(sc["players"]) == 2
                assert not send(screen, "board:toggle", {"index": 0})["ok"]  # screens cannot play
                assert send(a, "game:start")["ok"]
                st = receive_state(a); receive_state(b); sc = receive_state(screen)
                assert sc["status"] == "playing" and 14 < st["turnRemaining"] <= 15
                # Reactions reach everyone including the screen; spam is throttled.
                a.send_json({"event": "reaction", "data": {"emoji": "👏"}, "requestId": 99})
                got = [a.receive_json(), a.receive_json()]
                assert {m["event"] for m in got} == {"ack", "room:reaction"}
                assert b.receive_json()["data"]["emoji"] == "👏"
                assert screen.receive_json()["data"]["name"] == "방장A"
                assert not send(a, "reaction", {"emoji": "👏"})["ok"]
                assert not send(b, "reaction", {"emoji": "💩"})["ok"]
                # Time runs out -> a random remaining situation is picked for A, turn passes to B.
                room = rooms[code]
                room.turn_deadline = _time.monotonic() - 1
                client.portal.call(check_turn_clocks)
                st = receive_state(a); sb = receive_state(b); sc = receive_state(screen)
                assert st["lastCall"]["auto"] is True and st["lastCall"]["name"] == "방장A"
                assert st["calledCount"] == 1 and sb["turnId"] == sb["self"]["id"]
                assert sc["picks"][st["lastCall"]["phrase"]]["name"] == "방장A"
                # Timer off -> no deadline.
                assert send(a, "settings:update", {"turnSeconds": 0})["ok"]
                st = receive_state(a); receive_state(b); receive_state(screen)
                assert st["turnRemaining"] is None
            st = receive_state(a)  # screen left
            assert st["watchers"] == 0
