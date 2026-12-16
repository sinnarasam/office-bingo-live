"""Office Bingo Club: FastAPI + WebSocket multiplayer server.

Start with: uvicorn server:app --host 0.0.0.0 --port 3000
State lives in process memory; run one worker, and use a persistent shared store for
multi-instance production deployments.
"""
import asyncio
import json
import re
import secrets
import string
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

ROOT = Path(__file__).resolve().parent
app = FastAPI(title="Office Bingo Club")
app.mount("/static", StaticFiles(directory=ROOT / "public"), name="static")
PHRASES = [
    "퇴근 5분 전 업무 요청", "점심 메뉴 결정만 20분", "회의 중 몰래 시계 확인", "월요일이 유독 길다", "커피 없인 시작 불가",
    "메신저 알림에 화들짝", "금요일만 기다리는 중", "메일 잘못 보내고 식은땀", "점심 먹고 졸음과 전쟁", "회의가 또 회의를 낳음",
    "엑셀 저장 안 하고 종료", "오늘도 야근 각?", "알람 5분만 더 미루기", "월급날만 손꼽아 기다림", "출근길 만원 지하철",
    "휴가 결재 눈치 보기", "자리에서 간식 몰래 먹기", "한 번만 더 수정 부탁", "퇴근했는데 업무 연락", "읽씹 아닌 읽고 고민 중",
    "단톡방 이모지로만 답장", "프린터가 꼭 급할 때 고장", "프로젝트 이름만 바뀜", "내일의 나에게 미루기", "칼퇴 성공에 소확행",
]
LINES = [[row * 5 + col for col in range(5)] for row in range(5)] + [
    [row * 5 + col for row in range(5)] for col in range(5)
] + [[0, 6, 12, 18, 24], [4, 8, 12, 16, 20]]
ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
GOAL = 3
MAX_PLAYERS = 24
rooms: dict[str, "Room"] = {}
lock = asyncio.Lock()


def randomized_board() -> list[str]:
    result = PHRASES.copy()
    secrets.SystemRandom().shuffle(result)
    return result


def bingo_count(marks: list[bool]) -> int:
    return sum(all(marks[i] for i in line) for line in LINES)


def cleaned_name(value: object) -> Optional[str]:
    if not isinstance(value, str):
        return None
    name = " ".join(value.split())
    if not 2 <= len(name) <= 16 or re.search(r"[<>\x00-\x1f\x7f]", name):
        return None
    return name


@dataclass
class Player:
    id: str
    token: str
    name: str
    board: list[str]
    marks: list[bool] = field(default_factory=lambda: [False] * 25)
    ws: Optional[WebSocket] = None
    joined_at: float = field(default_factory=time.monotonic)


@dataclass
class Room:
    code: str
    players: dict[str, Player] = field(default_factory=dict)
    status: str = "waiting"
    host_id: Optional[str] = None
    winner_id: Optional[str] = None
    winner_name: Optional[str] = None
    updated_at: float = field(default_factory=time.monotonic)


def ranked(room: Room) -> list[Player]:
    return sorted(room.players.values(), key=lambda p: (
        0 if p.id == room.winner_id else 1,
        -bingo_count(p.marks), -sum(p.marks), p.joined_at,
    ))


def state_for(room: Room, recipient: Player) -> dict:
    return {
        "code": room.code, "status": room.status, "goal": GOAL,
        "hostId": room.host_id, "winnerId": room.winner_id, "winnerName": room.winner_name,
        "players": [
            {"id": p.id, "name": p.name, "rank": index + 1,
             "connected": p.ws is not None, "checked": sum(p.marks),
             "lines": bingo_count(p.marks), "isHost": p.id == room.host_id,
             "board": p.board, "marks": p.marks}
            for index, p in enumerate(ranked(room))
        ],
        "self": {"id": recipient.id, "board": recipient.board, "marks": recipient.marks},
    }


def set_host_if_missing(room: Room) -> None:
    if room.players.get(room.host_id) and room.players[room.host_id].ws:
        return
    next_connected = next((p for p in room.players.values() if p.ws), None)
    if next_connected:
        room.host_id = next_connected.id
    elif room.host_id not in room.players:
        room.host_id = next(iter(room.players), None)


def disconnect(ws: WebSocket, session: dict, remove: bool = False) -> None:
    code, pid = session.get("code"), session.get("id")
    session.clear()
    room = rooms.get(code)
    player = room.players.get(pid) if room else None
    if not player or player.ws is not ws:
        return
    player.ws = None
    if remove:
        del room.players[pid]
    if not room.players:
        del rooms[code]
        return
    set_host_if_missing(room)
    room.updated_at = time.monotonic()


def active_room(ws: WebSocket, session: dict):
    room = rooms.get(session.get("code"))
    p = room.players.get(session.get("id")) if room else None
    if not p or p.ws is not ws:
        return None, None
    return room, p


async def publish(room: Room) -> None:
    room.updated_at = time.monotonic()
    # Snapshot generated while the global lock is held. All sends finish before
    # handling the next mutation, preserving a consistent ordering of updates.
    for p in room.players.values():
        if p.ws:
            try:
                await asyncio.wait_for(p.ws.send_json({"event": "room:state", "data": state_for(room, p)}), timeout=3)
            except (RuntimeError, OSError, WebSocketDisconnect, asyncio.TimeoutError):
                p.ws = None
    set_host_if_missing(room)


async def respond(ws: WebSocket, request_id: object, data: dict) -> None:
    if request_id is not None:
        await ws.send_json({"event": "ack", "requestId": request_id, "data": data})


async def handle(ws: WebSocket, session: dict, event: str, payload: object) -> dict:
    if not isinstance(payload, dict):
        payload = {}
    if event == "room:create":
        name = cleaned_name(payload.get("name"))
        if not name:
            return {"ok": False, "error": "이름은 2~16자로 입력해주세요."}
        code = "".join(secrets.choice(ALPHABET) for _ in range(6))
        while code in rooms:
            code = "".join(secrets.choice(ALPHABET) for _ in range(6))
        room = Room(code)
        rooms[code] = room
        return await join(ws, session, room, name, None)
    if event == "room:join":
        code = payload.get("code", "")
        code = code.strip().upper() if isinstance(code, str) else ""
        room = rooms.get(code)
        if not room:
            return {"ok": False, "error": "게임방을 찾을 수 없습니다. 코드를 확인해주세요."}
        token = payload.get("token")
        existing = next((p for p in room.players.values() if p.token == token), None) if isinstance(token, str) else None
        name = existing.name if existing else cleaned_name(payload.get("name"))
        if not name:
            return {"ok": False, "error": "이름은 2~16자로 입력해주세요."}
        return await join(ws, session, room, name, token)
    if event == "room:leave":
        disconnect(ws, session, remove=True)
        return {"ok": True}
    room, player = active_room(ws, session)
    if not room:
        return {"ok": False, "error": "게임방에 다시 입장해주세요."}
    if event == "game:start":
        if player.id != room.host_id or room.status != "waiting":
            return {"ok": False, "error": "방장만 대기 중인 게임을 시작할 수 있습니다."}
        if sum(p.ws is not None for p in room.players.values()) < 2:
            return {"ok": False, "error": "접속 중인 참가자가 2명 이상이어야 시작할 수 있습니다."}
        room.status = "playing"
    elif event == "board:toggle":
        index = payload.get("index")
        if room.status != "playing":
            return {"ok": False, "error": "진행 중인 게임에서만 체크할 수 있습니다."}
        if type(index) is not int or index < 0 or index >= 25:
            return {"ok": False, "error": "올바르지 않은 칸입니다."}
        player.marks[index] = not player.marks[index]
        if bingo_count(player.marks) >= GOAL:
            room.winner_id = player.id
            room.winner_name = player.name
            room.status = "finished"
    elif event == "game:reset":
        if player.id != room.host_id:
            return {"ok": False, "error": "방장만 새 게임을 준비할 수 있습니다."}
        room.status = "waiting"
        room.winner_id = None
        room.winner_name = None
        for p in room.players.values():
            p.board = randomized_board()
            p.marks = [False] * 25
    else:
        return {"ok": False, "error": "알 수 없는 요청입니다."}
    return {"ok": True}


async def join(ws: WebSocket, session: dict, room: Room, name: str, token: Optional[str]) -> dict:
    player = next((p for p in room.players.values() if p.token == token), None) if token else None
    if not player:
        if room.status != "waiting":
            return {"ok": False, "error": "게임이 시작되었습니다. 다음 라운드에 참가해주세요."}
        if len(room.players) >= MAX_PLAYERS:
            return {"ok": False, "error": "게임방이 가득 찼습니다. (최대 24명)"}
        player = Player(id=str(uuid.uuid4()), token=secrets.token_hex(24), name=name, board=randomized_board())
        room.players[player.id] = player
        if not room.host_id:
            room.host_id = player.id
    if session.get("code") and (session.get("code") != room.code or session.get("id") != player.id):
        old_code = session.get("code")
        disconnect(ws, session)
        if old_code in rooms:
            await publish(rooms[old_code])
    previous = player.ws
    if previous is not None and previous is not ws:
        try:
            await previous.send_json({"event": "room:replaced"})
            await previous.close(code=4001)
        except (RuntimeError, OSError, WebSocketDisconnect):
            pass
    player.ws = ws
    session.update({"code": room.code, "id": player.id})
    set_host_if_missing(room)
    return {"ok": True, "code": room.code, "token": player.token}


@app.get("/")
async def index():
    return FileResponse(ROOT / "public" / "index.html")


@app.get("/health")
async def health():
    return {"ok": True}


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await ws.accept()
    session: dict = {}
    try:
        while True:
            text = await ws.receive_text()
            try:
                data = json.loads(text)
            except (json.JSONDecodeError, UnicodeDecodeError):
                continue
            if not isinstance(data, dict):
                continue
            event = data.get("event")
            if not isinstance(event, str):
                continue
            async with lock:
                previous_code = session.get("code")
                # The connection may already have been displaced by a resumed tab.
                room, player = active_room(ws, session)
                if session and not player:
                    result = {"ok": False, "error": "다른 탭에서 로그인했습니다. 새로고침해주세요."}
                else:
                    result = await handle(ws, session, event, data.get("data"))
                await respond(ws, data.get("requestId"), result)
                if result.get("ok") and event in ("room:create", "room:join", "room:leave", "game:start", "game:reset", "board:toggle"):
                    touched_room = rooms.get(session.get("code") or previous_code)
                    if touched_room:
                        await publish(touched_room)
    except (WebSocketDisconnect, RuntimeError, OSError):
        pass
    finally:
        async with lock:
            previous_room = session.get("code")
            disconnect(ws, session)
            if previous_room and previous_room in rooms:
                await publish(rooms[previous_room])


@app.on_event("startup")
async def start_cleanup():
    async def cleanup():
        while True:
            await asyncio.sleep(3600)
            async with lock:
                now = time.monotonic()
                for code, room in list(rooms.items()):
                    if not any(p.ws for p in room.players.values()) and now - room.updated_at > 7200:
                        del rooms[code]
    app.state.cleanup_task = asyncio.create_task(cleanup())


@app.on_event("shutdown")
async def stop_cleanup():
    app.state.cleanup_task.cancel()
