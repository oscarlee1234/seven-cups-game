import asyncio
import json
import os
import random
import secrets
import string
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from aiohttp import WSMsgType, web

CUP_COLORS = ["A", "B", "C", "D", "C", "B", "A"]
MAX_TOTAL_SUM = 30
MAX_PER_DIGIT = 2
WIN_TARGET = 4
TOTAL_ROUNDS = 7
REVEAL_DELAY_SECONDS = 2.8

BASE_DIR = Path(__file__).parent
STATIC_DIR = BASE_DIR / "static" if (BASE_DIR / "static").is_dir() else BASE_DIR


def generate_room_code(existing: Dict[str, Any]) -> str:
    alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
    for _ in range(100):
        code = "".join(random.choice(alphabet) for _ in range(6))
        if code not in existing:
            return code
    return secrets.token_hex(3).upper()


def validate_deployment(values: Any) -> Optional[str]:
    if not isinstance(values, list) or len(values) != 7:
        return "必須為 7 個杯子各配置 1 顆骰子。"

    counts: Dict[int, int] = {}
    total = 0
    prev = -1
    for i, v in enumerate(values):
        if not isinstance(v, int) or isinstance(v, bool) or v < 0 or v > 9:
            return f"第 {i + 1} 個杯子的點數必須是 0 到 9 的整數。"
        counts[v] = counts.get(v, 0) + 1
        if counts[v] > MAX_PER_DIGIT:
            return f"數字 {v} 最多只能使用 {MAX_PER_DIGIT} 次。"
        if i > 0 and v < prev:
            return f"第 {i + 1} 個杯子的點數 ({v}) 不能小於左邊杯子的點數 ({prev})。"
        prev = v
        total += v

    if total > MAX_TOTAL_SUM:
        return f"7 個杯子的總點數為 {total}，不可超過 {MAX_TOTAL_SUM} 點。"

    return None


class PlayerState:
    def __init__(self, slot: int, name: str, token: str):
        self.slot = slot
        self.name = name
        self.token = token
        self.ws: Optional[web.WebSocketResponse] = None
        self.connected = False
        self.ready = False
        self.cups: Optional[List[int]] = None
        self.used: List[bool] = [False] * 7
        self.score = 0
        self.rematch = False

    def reset_for_new_game(self) -> None:
        self.ready = False
        self.cups = None
        self.used = [False] * 7
        self.score = 0
        self.rematch = False

    def remaining_color_counts(self) -> Dict[str, int]:
        counts = {"A": 0, "B": 0, "C": 0, "D": 0}
        for i, color in enumerate(CUP_COLORS):
            if not self.used[i]:
                counts[color] += 1
        return counts


class GameRoom:
    def __init__(self, room_id: str):
        self.room_id = room_id
        self.created_at = time.time()
        self.last_activity = time.time()
        self.players: List[Optional[PlayerState]] = [None, None]
        self.phase = "waiting"  # waiting | setup | playing | gameover
        self.subphase = "first_pick"  # first_pick | second_pick | round_reveal
        self.round_num = 1
        self.first_player = 0
        self.first_pick_index: Optional[int] = None
        self.second_pick_index: Optional[int] = None
        self.last_round_winner: Optional[int] = None
        self.winner: Optional[int] = None
        self.history: List[Dict[str, Any]] = []
        self.game_seq = 0
        self.reveal_task: Optional[asyncio.Task] = None

    def touch(self) -> None:
        self.last_activity = time.time()

    def get_player_by_token(self, token: str) -> Optional[PlayerState]:
        for p in self.players:
            if p is not None and p.token == token:
                return p
        return None

    def cancel_reveal_task(self) -> None:
        if self.reveal_task and not self.reveal_task.done():
            self.reveal_task.cancel()
        self.reveal_task = None

    def start_setup(self) -> None:
        self.cancel_reveal_task()
        self.game_seq += 1
        self.phase = "setup"
        self.subphase = "first_pick"
        self.round_num = 1
        self.first_player = 0
        self.first_pick_index = None
        self.second_pick_index = None
        self.last_round_winner = None
        self.winner = None
        self.history = []
        for p in self.players:
            if p:
                p.reset_for_new_game()

    def start_battle(self) -> None:
        self.phase = "playing"
        self.subphase = "first_pick"
        self.round_num = 1
        self.first_player = random.choice([0, 1])
        self.first_pick_index = None
        self.second_pick_index = None
        self.last_round_winner = None

    def serialize_for_player(self, slot: int) -> Dict[str, Any]:
        me = self.players[slot]
        opp = self.players[1 - slot]

        me_data = None
        if me:
            my_cups = None
            if me.cups is not None:
                my_cups = [
                    {
                        "index": i,
                        "color": CUP_COLORS[i],
                        "value": me.cups[i],
                        "used": me.used[i],
                    }
                    for i in range(7)
                ]
            me_data = {
                "slot": me.slot,
                "name": me.name,
                "connected": me.connected,
                "ready": me.ready,
                "score": me.score,
                "rematch": me.rematch,
                "cups": my_cups,
            }

        opp_data = None
        if opp:
            opp_all_cups = None
            if self.phase == "gameover" and opp.cups is not None:
                opp_all_cups = [
                    {
                        "index": i,
                        "color": CUP_COLORS[i],
                        "value": opp.cups[i],
                        "used": opp.used[i],
                    }
                    for i in range(7)
                ]
            opp_data = {
                "slot": opp.slot,
                "name": opp.name,
                "connected": opp.connected,
                "ready": opp.ready,
                "score": opp.score,
                "rematch": opp.rematch,
                "remainingColors": opp.remaining_color_counts(),
                "allCups": opp_all_cups,
            }

        table: Dict[str, Any] = {
            "firstPlayer": self.first_player,
            "firstCup": None,
            "secondCup": None,
            "roundWinner": None,
        }

        if self.phase in ("playing", "gameover") and self.first_pick_index is not None:
            fp = self.players[self.first_player]
            sp = self.players[1 - self.first_player]
            if fp and fp.cups is not None:
                if self.subphase == "second_pick":
                    if slot == self.first_player:
                        table["firstCup"] = {
                            "color": CUP_COLORS[self.first_pick_index],
                            "value": fp.cups[self.first_pick_index],
                            "index": self.first_pick_index,
                        }
                    else:
                        # Strict information hiding: opponent sees ONLY color!
                        table["firstCup"] = {
                            "color": CUP_COLORS[self.first_pick_index],
                        }
                elif self.subphase == "round_reveal" and self.second_pick_index is not None and sp and sp.cups is not None:
                    table["firstCup"] = {
                        "color": CUP_COLORS[self.first_pick_index],
                        "value": fp.cups[self.first_pick_index],
                    }
                    table["secondCup"] = {
                        "color": CUP_COLORS[self.second_pick_index],
                        "value": sp.cups[self.second_pick_index],
                    }
                    table["roundWinner"] = self.last_round_winner

        return {
            "type": "state",
            "roomId": self.room_id,
            "phase": self.phase,
            "subphase": self.subphase,
            "round": self.round_num,
            "maxRounds": TOTAL_ROUNDS,
            "winTarget": WIN_TARGET,
            "firstPlayer": self.first_player,
            "winner": self.winner,
            "me": me_data,
            "opponent": opp_data,
            "table": table,
            "history": self.history,
        }

    async def broadcast_state(self) -> None:
        for slot, p in enumerate(self.players):
            if p is not None and p.ws is not None and not p.ws.closed:
                try:
                    payload = self.serialize_for_player(slot)
                    await p.ws.send_json(payload)
                except Exception as exc:
                    print(f"[broadcast_state error] slot={slot}: {exc!r}", flush=True)

    async def send_error(self, slot: int, message: str) -> None:
        p = self.players[slot]
        if p is not None and p.ws is not None and not p.ws.closed:
            try:
                await p.ws.send_json({"type": "error", "message": message})
            except Exception:
                pass


rooms: Dict[str, GameRoom] = {}


async def cleanup_stale_rooms() -> None:
    while True:
        await asyncio.sleep(300)
        now = time.time()
        to_delete = []
        for room_id, room in rooms.items():
            any_connected = any(p and p.connected for p in room.players)
            if not any_connected and now - room.last_activity > 1800:
                to_delete.append(room_id)
        for room_id in to_delete:
            rooms[room_id].cancel_reveal_task()
            del rooms[room_id]


async def advance_after_reveal(room: GameRoom, expected_seq: int, expected_round: int) -> None:
    await asyncio.sleep(REVEAL_DELAY_SECONDS)
    if room.game_seq != expected_seq or room.round_num != expected_round:
        return
    if room.phase != "playing" or room.subphase != "round_reveal":
        return

    # Decide next round's first player:
    # Winner of round goes first; on tie, previous first_player continues going first.
    if room.last_round_winner is not None:
        room.first_player = room.last_round_winner

    room.round_num += 1
    room.subphase = "first_pick"
    room.first_pick_index = None
    room.second_pick_index = None
    room.last_round_winner = None
    room.touch()
    await room.broadcast_state()


async def handle_pick_cup(room: GameRoom, slot: int, cup_index: Any) -> None:
    if room.phase != "playing":
        await room.send_error(slot, "目前不是出杯階段。")
        return
    if not isinstance(cup_index, int) or isinstance(cup_index, bool) or cup_index < 0 or cup_index > 6:
        await room.send_error(slot, "無效的杯子編號。")
        return

    player = room.players[slot]
    if not player or player.cups is None:
        return
    if player.used[cup_index]:
        await room.send_error(slot, "這個杯子已經使用過了。")
        return

    if room.subphase == "first_pick":
        if slot != room.first_player:
            await room.send_error(slot, "現在輪到對手先出杯。")
            return
        player.used[cup_index] = True
        room.first_pick_index = cup_index
        room.subphase = "second_pick"
        room.touch()
        await room.broadcast_state()
        return

    if room.subphase == "second_pick":
        second_player_slot = 1 - room.first_player
        if slot != second_player_slot:
            await room.send_error(slot, "等待對手出杯中。")
            return
        if room.first_pick_index is None:
            return

        player.used[cup_index] = True
        room.second_pick_index = cup_index
        room.subphase = "round_reveal"

        fp = room.players[room.first_player]
        sp = room.players[second_player_slot]
        assert fp and sp and fp.cups is not None and sp.cups is not None

        first_val = fp.cups[room.first_pick_index]
        second_val = sp.cups[room.second_pick_index]

        if first_val > second_val:
            round_winner: Optional[int] = room.first_player
            fp.score += 1
        elif second_val > first_val:
            round_winner = second_player_slot
            sp.score += 1
        else:
            round_winner = None

        room.last_round_winner = round_winner

        cups_record = {
            str(room.first_player): {
                "color": CUP_COLORS[room.first_pick_index],
                "value": first_val,
            },
            str(second_player_slot): {
                "color": CUP_COLORS[room.second_pick_index],
                "value": second_val,
            },
        }
        room.history.append(
            {
                "round": room.round_num,
                "firstPlayer": room.first_player,
                "cups": cups_record,
                "winner": round_winner,
            }
        )

        # Check end of game
        p0 = room.players[0]
        p1 = room.players[1]
        assert p0 and p1

        game_over = False
        if p0.score >= WIN_TARGET:
            game_over = True
            room.winner = 0
        elif p1.score >= WIN_TARGET:
            game_over = True
            room.winner = 1
        elif room.round_num >= TOTAL_ROUNDS:
            game_over = True
            if p0.score > p1.score:
                room.winner = 0
            elif p1.score > p0.score:
                room.winner = 1
            else:
                room.winner = None

        room.touch()

        if game_over:
            room.phase = "gameover"
            await room.broadcast_state()
        else:
            await room.broadcast_state()
            room.cancel_reveal_task()
            room.reveal_task = asyncio.create_task(
                advance_after_reveal(room, room.game_seq, room.round_num)
            )
        return

    await room.send_error(slot, "目前正在揭曉本回合結果，請稍候。")


async def websocket_handler(request: web.Request) -> web.WebSocketResponse:
    ws = web.WebSocketResponse(heartbeat=25)
    await ws.prepare(request)

    current_room: Optional[GameRoom] = None
    current_player: Optional[PlayerState] = None

    try:
        async for msg in ws:
            if msg.type != WSMsgType.TEXT:
                continue
            try:
                data = json.loads(msg.data)
            except json.JSONDecodeError:
                await ws.send_json({"type": "error", "message": "無效的訊息格式。"})
                continue

            action = data.get("type")

            if action == "create_room":
                name = str(data.get("name", "")).strip()[:16] or "玩家 1"
                room_id = generate_room_code(rooms)
                room = GameRoom(room_id)
                token = secrets.token_urlsafe(16)
                player = PlayerState(0, name, token)
                player.ws = ws
                player.connected = True
                room.players[0] = player
                rooms[room_id] = room
                current_room = room
                current_player = player
                await ws.send_json(
                    {
                        "type": "joined",
                        "roomId": room_id,
                        "slot": 0,
                        "token": token,
                    }
                )
                await room.broadcast_state()

            elif action == "join_room":
                room_id = str(data.get("roomId", "")).strip().upper()
                name = str(data.get("name", "")).strip()[:16]
                token = str(data.get("token", "")).strip()

                room = rooms.get(room_id)
                if not room:
                    await ws.send_json({"type": "error", "message": f"找不到房間 {room_id}，請確認房號是否正確。"})
                    continue

                room.touch()
                existing = room.get_player_by_token(token) if token else None
                if existing:
                    # Reconnect existing player
                    if existing.ws is not None and not existing.ws.closed and existing.ws is not ws:
                        try:
                            await existing.ws.close()
                        except Exception:
                            pass
                    existing.ws = ws
                    existing.connected = True
                    if name:
                        existing.name = name
                    current_room = room
                    current_player = existing
                    await ws.send_json(
                        {
                            "type": "joined",
                            "roomId": room_id,
                            "slot": existing.slot,
                            "token": existing.token,
                        }
                    )
                    await room.broadcast_state()
                    continue

                # Join as player 2 if slot 1 is free
                if room.players[1] is None:
                    new_token = secrets.token_urlsafe(16)
                    p2_name = name or "玩家 2"
                    player = PlayerState(1, p2_name, new_token)
                    player.ws = ws
                    player.connected = True
                    room.players[1] = player
                    current_room = room
                    current_player = player
                    room.start_setup()
                    await ws.send_json(
                        {
                            "type": "joined",
                            "roomId": room_id,
                            "slot": 1,
                            "token": new_token,
                        }
                    )
                    await room.broadcast_state()
                else:
                    await ws.send_json({"type": "error", "message": "這個房間已經滿人了（限 2 人對戰）。"})

            elif action == "submit_setup":
                if not current_room or not current_player:
                    await ws.send_json({"type": "error", "message": "尚未加入房間。"})
                    continue
                if current_room.phase != "setup":
                    await current_room.send_error(current_player.slot, "目前不是部署階段。")
                    continue
                if current_player.ready:
                    await current_room.send_error(current_player.slot, "你已經鎖定部署了。")
                    continue

                values = data.get("values")
                err = validate_deployment(values)
                if err:
                    await current_room.send_error(current_player.slot, err)
                    continue

                current_player.cups = list(values)
                current_player.used = [False] * 7
                current_player.ready = True
                current_room.touch()

                if (
                    current_room.players[0]
                    and current_room.players[1]
                    and current_room.players[0].ready
                    and current_room.players[1].ready
                ):
                    current_room.start_battle()

                await current_room.broadcast_state()

            elif action == "cancel_ready":
                if not current_room or not current_player:
                    continue
                if current_room.phase == "setup" and current_player.ready:
                    current_player.ready = False
                    current_room.touch()
                    await current_room.broadcast_state()

            elif action == "pick_cup":
                if not current_room or not current_player:
                    await ws.send_json({"type": "error", "message": "尚未加入房間。"})
                    continue
                await handle_pick_cup(current_room, current_player.slot, data.get("cupIndex"))

            elif action == "rematch":
                if not current_room or not current_player:
                    continue
                if current_room.phase != "gameover":
                    continue
                current_player.rematch = True
                current_room.touch()
                if (
                    current_room.players[0]
                    and current_room.players[1]
                    and current_room.players[0].rematch
                    and current_room.players[1].rematch
                ):
                    current_room.start_setup()
                await current_room.broadcast_state()

    finally:
        if current_player and current_player.ws is ws:
            current_player.connected = False
            current_player.ws = None
            if current_room:
                current_room.touch()
                await current_room.broadcast_state()

    return ws


async def index_handler(request: web.Request) -> web.FileResponse:
    return web.FileResponse(STATIC_DIR / "index.html")


async def health_handler(request: web.Request) -> web.Response:
    return web.json_response({"ok": True, "rooms": len(rooms)})


async def on_startup(app: web.Application) -> None:
    app["cleanup_task"] = asyncio.create_task(cleanup_stale_rooms())


async def on_cleanup(app: web.Application) -> None:
    app["cleanup_task"].cancel()
    for room in rooms.values():
        room.cancel_reveal_task()


def create_app() -> web.Application:
    app = web.Application()
    app.router.add_get("/", index_handler)
    app.router.add_get("/health", health_handler)
    app.router.add_get("/ws", websocket_handler)
    if (BASE_DIR / "static").is_dir():
        app.router.add_static("/static", BASE_DIR / "static")
    else:
        app.router.add_get("/static/style.css", lambda _: web.FileResponse(BASE_DIR / "style.css"))
        app.router.add_get("/static/app.js", lambda _: web.FileResponse(BASE_DIR / "app.js"))
    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)
    return app


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8080"))
    host = os.environ.get("HOST", "0.0.0.0")
    print(f"Seven Cups server running on http://localhost:{port}")
    web.run_app(create_app(), host=host, port=port, print=None)
