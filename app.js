(() => {
  const CUP_COLORS = ["A", "B", "C", "D", "C", "B", "A"];
  const CUP_POS_HINTS = ["最小", "偏小", "稍小", "正中", "稍大", "偏大", "最大"];
  const COLOR_CLUES = {
    A: "A 色不是最小就是最大",
    B: "B 色是偏小或偏大",
    C: "C 色靠近中間（稍小或稍大）",
    D: "D 色一定是正中間那杯",
  };
  const MAX_SUM = 30;
  const MAX_PER_DIGIT = 2;

  let ws = null;
  let roomId = null;
  let mySlot = null;
  let playerToken = null;
  let lastState = null;

  // Setup draft state
  let draftValues = [null, null, null, null, null, null, null];
  let selectedCupIdx = 0;

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  const screens = {
    lobby: $("lobbyScreen"),
    waiting: $("waitingScreen"),
    setup: $("setupScreen"),
    battle: $("battleScreen"),
  };

  let toastTimer = null;
  function showToast(msg, type = "info") {
    const el = $("toast");
    el.textContent = msg;
    el.className = `toast ${type}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.add("hidden");
    }, 3200);
  }

  function showScreen(name) {
    Object.entries(screens).forEach(([k, el]) => {
      el.classList.toggle("hidden", k !== name);
    });
  }

  function getRoomUrl(code) {
    const url = new URL(window.location.href);
    url.search = `?room=${encodeURIComponent(code)}`;
    return url.toString();
  }

  function copyShareLink() {
    if (!roomId) return;
    const url = getRoomUrl(roomId);
    navigator.clipboard
      .writeText(url)
      .then(() => showToast("邀請連結已複製！傳給朋友就能直接開戰", "success"))
      .catch(() => {
        const input = $("shareUrlInput");
        if (input) {
          input.select();
          document.execCommand("copy");
          showToast("邀請連結已複製！", "success");
        }
      });
  }

  // WebSocket connection
  function connectWS(onOpenAction) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      onOpenAction();
      return;
    }
    if (ws) {
      try { ws.close(); } catch (_) {}
    }

    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    ws = new WebSocket(`${proto}//${window.location.host}/ws`);

    ws.onopen = () => {
      if (onOpenAction) onOpenAction();
    };

    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch (_) {
        return;
      }

      if (msg.type === "error") {
        showToast(msg.message, "error");
        return;
      }

      if (msg.type === "joined") {
        roomId = msg.roomId;
        mySlot = msg.slot;
        playerToken = msg.token;
        sessionStorage.setItem(`seven_cups_token_${roomId}`, playerToken);

        // Update browser URL cleanly so refresh stays in room
        const newUrl = getRoomUrl(roomId);
        window.history.replaceState({}, "", newUrl);

        $("roomBadge").classList.remove("hidden");
        $("roomCodeText").textContent = roomId;
        return;
      }

      if (msg.type === "state") {
        const prevPhase = lastState ? lastState.phase : null;
        lastState = msg;
        if (msg.phase === "setup" && prevPhase !== "setup") {
          // Reset local draft on new game setup
          if (msg.me && msg.me.cups) {
            draftValues = msg.me.cups.map((c) => c.value);
          } else {
            draftValues = [null, null, null, null, null, null, null];
          }
          selectedCupIdx = 0;
        }
        renderState(msg);
      }
    };

    ws.onclose = () => {
      if (roomId && playerToken) {
        showToast("連線中斷，正在嘗試重新連線…", "error");
        setTimeout(() => {
          if (roomId && playerToken) {
            connectWS(() => {
              send({
                type: "join_room",
                roomId,
                token: playerToken,
                name: $("playerNameInput").value.trim(),
              });
            });
          }
        }, 1800);
      }
    };
  }

  function send(payload) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  // Rendering
  function renderState(state) {
    if (state.phase === "waiting") {
      showScreen("waiting");
      $("waitingRoomCode").textContent = state.roomId;
      $("shareUrlInput").value = getRoomUrl(state.roomId);
      return;
    }

    if (state.phase === "setup") {
      showScreen("setup");
      renderSetup(state);
      return;
    }

    if (state.phase === "playing" || state.phase === "gameover") {
      showScreen("battle");
      renderBattle(state);
    }
  }

  // ===== SETUP UI =====
  function validateDraft() {
    const counts = {};
    let total = 0;
    let allFilled = true;
    const orderViolations = new Set();
    let countViolation = null;

    for (let i = 0; i < 7; i++) {
      const v = draftValues[i];
      if (v === null || v === undefined) {
        allFilled = false;
        continue;
      }
      total += v;
      counts[v] = (counts[v] || 0) + 1;
      if (counts[v] > MAX_PER_DIGIT) {
        countViolation = v;
      }
      if (i > 0 && draftValues[i - 1] !== null && v < draftValues[i - 1]) {
        orderViolations.add(i);
      }
    }

    let error = null;
    if (!allFilled) {
      error = "請為 7 個杯子各放入 1 顆骰子";
    } else if (countViolation !== null) {
      error = `數字 ${countViolation} 最多只能使用 2 次`;
    } else if (orderViolations.size > 0) {
      error = "每個杯子的點數必須大於或等於左邊的杯子";
    } else if (total > MAX_SUM) {
      error = `總點數 ${total} 超過上限 ${MAX_SUM} 點！`;
    }

    return {
      total,
      counts,
      orderViolations,
      valid: allFilled && !error,
      error,
    };
  }

  function renderSetup(state) {
    const isLocked = Boolean(state.me && state.me.ready);
    const opp = state.opponent;

    // Opponent status
    const oppDot = $("setupOppDot");
    const oppStatus = $("setupOppStatus");
    if (opp) {
      if (!opp.connected) {
        oppDot.className = "dot";
        oppStatus.textContent = `${opp.name} 離線中…`;
      } else if (opp.ready) {
        oppDot.className = "dot ready";
        oppStatus.textContent = `${opp.name} 已完成部署！`;
      } else {
        oppDot.className = "dot online";
        oppStatus.textContent = `${opp.name} 正在部署…`;
      }
    }

    const v = validateDraft();

    // Sum bar
    const sumText = $("setupSumText");
    sumText.textContent = `${v.total} / ${MAX_SUM}`;
    sumText.classList.toggle("over", v.total > MAX_SUM);

    const bar = $("setupSumBar");
    bar.style.width = `${Math.min(100, (v.total / MAX_SUM) * 100)}%`;
    bar.classList.toggle("over", v.total > MAX_SUM);

    const msgEl = $("setupValidationMsg");
    if (isLocked) {
      msgEl.textContent = "已鎖定部署！等待對手完成後自動開戰…";
      msgEl.className = "validation-msg ok";
    } else if (v.valid) {
      msgEl.textContent = "配置合法！可以按下確認部署。";
      msgEl.className = "validation-msg ok";
    } else {
      msgEl.textContent = v.error;
      msgEl.className = v.total > MAX_SUM || v.orderViolations.size > 0 ? "validation-msg err" : "validation-msg";
    }

    // Cups row
    const cupsRow = $("setupCupsRow");
    cupsRow.innerHTML = "";
    for (let i = 0; i < 7; i++) {
      if (i > 0) {
        const arrow = document.createElement("span");
        arrow.className = `leq-arrow ${v.orderViolations.has(i) ? "invalid" : ""}`;
        arrow.textContent = "≤";
        cupsRow.appendChild(arrow);
      }

      const color = CUP_COLORS[i];
      const val = draftValues[i];
      const card = document.createElement("div");
      card.className = `cup-card color-${color}`;
      if (!isLocked) card.classList.add("clickable");
      if (!isLocked && i === selectedCupIdx) card.classList.add("selected");
      if (v.orderViolations.has(i)) card.classList.add("invalid");

      card.innerHTML = `
        <span class="cup-color-tag">${color} 色</span>
        <div class="cup-die ${val === null ? "empty" : ""}">${val === null ? "?" : val}</div>
        <span class="cup-pos-label">${CUP_POS_HINTS[i]}</span>
      `;

      if (!isLocked) {
        card.addEventListener("click", () => {
          selectedCupIdx = i;
          renderSetup(lastState);
        });
      }
      cupsRow.appendChild(card);
    }

    // Dice palette
    const palette = $("dicePalette");
    palette.innerHTML = "";
    for (let d = 0; d <= 9; d++) {
      const used = v.counts[d] || 0;
      const remain = MAX_PER_DIGIT - used;
      const currentVal = draftValues[selectedCupIdx];
      const canUse = !isLocked && (remain > 0 || currentVal === d);

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "die-btn";
      btn.disabled = !canUse;
      btn.innerHTML = `
        <span class="die-num">${d}</span>
        <span class="die-count ${remain <= 0 ? "zero" : ""}">剩 ${remain}</span>
      `;
      btn.addEventListener("click", () => {
        if (isLocked) return;
        draftValues[selectedCupIdx] = d;
        // Move to next empty cup or next index
        let nextIdx = (selectedCupIdx + 1) % 7;
        for (let step = 1; step <= 7; step++) {
          const candidate = (selectedCupIdx + step) % 7;
          if (draftValues[candidate] === null) {
            nextIdx = candidate;
            break;
          }
        }
        selectedCupIdx = nextIdx;
        renderSetup(lastState);
      });
      palette.appendChild(btn);
    }

    // Controls
    $("randomSetupBtn").disabled = isLocked;
    $("clearSetupBtn").disabled = isLocked;
    $("submitSetupBtn").classList.toggle("hidden", isLocked);
    $("submitSetupBtn").disabled = !v.valid;
    $("cancelReadyBtn").classList.toggle("hidden", !isLocked);
  }

  function generateRandomValidSetup() {
    // Build a valid random non-decreasing 7-tuple from 0..9 (max 2 each) with sum <= 30
    for (let attempt = 0; attempt < 500; attempt++) {
      const pool = [];
      for (let d = 0; d <= 9; d++) {
        pool.push(d, d);
      }
      // Shuffle pool and take 7
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      const chosen = pool.slice(0, 7).sort((a, b) => a - b);
      const sum = chosen.reduce((a, b) => a + b, 0);
      if (sum <= MAX_SUM) {
        return chosen;
      }
    }
    return [0, 1, 2, 4, 6, 8, 9];
  }

  // ===== BATTLE UI =====
  function renderPips(container, score, target) {
    container.innerHTML = "";
    for (let i = 0; i < target; i++) {
      const pip = document.createElement("span");
      pip.className = `pip ${i < score ? "filled" : ""}`;
      container.appendChild(pip);
    }
  }

  function renderBattle(state) {
    const me = state.me;
    const opp = state.opponent;
    if (!me || !opp) return;

    // HUD
    $("hudMyName").textContent = `${me.name}（你）`;
    $("hudMyScore").textContent = me.score;
    renderPips($("hudMyPips"), me.score, state.winTarget);

    $("hudOppName").textContent = opp.name;
    $("hudOppScore").textContent = opp.score;
    $("battleOppDot").className = `dot ${opp.connected ? "online" : ""}`;
    renderPips($("hudOppPips"), opp.score, state.winTarget);

    $("hudRoundText").textContent = `第 ${state.round} / ${state.maxRounds} 回合`;
    const firstIsMe = state.firstPlayer === me.slot;
    $("hudFirstTag").textContent = `本回合先手：${firstIsMe ? "你" : opp.name}`;

    // Opponent remaining cups (ONLY counts by color)
    const oppColorsEl = $("oppRemainingColors");
    oppColorsEl.innerHTML = "";
    ["A", "B", "C", "D"].forEach((color) => {
      const count = opp.remainingColors[color] || 0;
      const pill = document.createElement("div");
      pill.className = `opp-color-pill color-${color} ${count === 0 ? "empty" : ""}`;
      pill.innerHTML = `
        <span class="pill-badge">${color}</span>
        <span class="pill-count">× ${count}</span>
      `;
      oppColorsEl.appendChild(pill);
    });

    // Arena
    const banner = $("arenaBanner");
    const leftLabel = $("leftPedestalLabel");
    const rightLabel = $("rightPedestalLabel");
    const leftSlot = $("leftPedestalSlot");
    const rightSlot = $("rightPedestalSlot");
    const resBar = $("roundResultBar");
    const goPanel = $("gameOverPanel");

    const table = state.table;
    const firstName = firstIsMe ? "你（先手）" : `${opp.name}（先手）`;
    const secondName = firstIsMe ? `${opp.name}（後手）` : "你（後手）";
    leftLabel.textContent = firstName;
    rightLabel.textContent = secondName;

    const isMyTurn =
      state.phase === "playing" &&
      ((state.subphase === "first_pick" && firstIsMe) ||
        (state.subphase === "second_pick" && !firstIsMe));

    banner.classList.toggle("your-turn", isMyTurn);

    if (state.phase === "gameover") {
      banner.textContent = "對戰結束！";
    } else if (state.subphase === "first_pick") {
      banner.textContent = firstIsMe
        ? "輪到你先出杯！請從下方選擇一個杯子"
        : `等待 ${opp.name} 先出杯…`;
    } else if (state.subphase === "second_pick") {
      const fc = table.firstCup;
      const clue = COLOR_CLUES[fc.color] || "";
      banner.textContent = firstIsMe
        ? `你出了 ${fc.color} 色杯，等待 ${opp.name} 應戰…`
        : `${opp.name} 出了 ${fc.color} 色杯！（${clue}）請選杯應戰`;
    } else if (state.subphase === "round_reveal") {
      banner.textContent = "雙方亮牌！";
    }

    // Pedestals
    if (table.firstCup) {
      const fc = table.firstCup;
      const showVal = fc.value !== undefined && fc.value !== null;
      const isWin =
        (state.subphase === "round_reveal" || state.phase === "gameover") &&
        table.roundWinner === state.firstPlayer;
      leftSlot.className = "pedestal-slot";
      leftSlot.innerHTML = `
        <div class="cup-card arena-cup color-${fc.color} ${isWin ? "winner-glow" : ""}">
          <span class="cup-color-tag">${fc.color} 色</span>
          <div class="cup-die ${showVal ? "" : "mystery"}">${showVal ? fc.value : "?"}</div>
        </div>
      `;
    } else {
      leftSlot.className = "pedestal-slot empty";
      leftSlot.textContent = "等待先手";
    }

    if (table.secondCup) {
      const sc = table.secondCup;
      const secondSlotIdx = 1 - state.firstPlayer;
      const isWin =
        (state.subphase === "round_reveal" || state.phase === "gameover") &&
        table.roundWinner === secondSlotIdx;
      rightSlot.className = "pedestal-slot";
      rightSlot.innerHTML = `
        <div class="cup-card arena-cup color-${sc.color} ${isWin ? "winner-glow" : ""}">
          <span class="cup-color-tag">${sc.color} 色</span>
          <div class="cup-die">${sc.value}</div>
        </div>
      `;
    } else {
      rightSlot.className = "pedestal-slot empty";
      rightSlot.textContent = "等待後手";
    }

    // Round result bar
    if (state.subphase === "round_reveal" && table.secondCup) {
      resBar.classList.remove("hidden", "win", "lose", "tie");
      if (table.roundWinner === me.slot) {
        resBar.classList.add("win");
        resBar.textContent =
          state.phase === "gameover"
            ? "🎉 你贏下決勝回合！"
            : "🎉 你贏了這回合！下一回合由你先出杯";
      } else if (table.roundWinner === opp.slot) {
        resBar.classList.add("lose");
        resBar.textContent =
          state.phase === "gameover"
            ? `${opp.name} 贏下決勝回合`
            : `${opp.name} 贏了這回合，下一回合由對方先出杯`;
      } else {
        resBar.classList.add("tie");
        resBar.textContent =
          state.phase === "gameover"
            ? "🤝 本回合平手！"
            : `🤝 平手！下一回合繼續由${firstIsMe ? "你" : opp.name}先出杯`;
      }
    } else {
      resBar.classList.add("hidden");
    }

    // Game Over Panel
    if (state.phase === "gameover") {
      goPanel.classList.remove("hidden");
      if (state.winner === me.slot) {
        $("gameOverTitle").textContent = "🏆 恭喜你獲勝！";
        $("gameOverSub").textContent = `最終比分 ${me.score} : ${opp.score}`;
      } else if (state.winner === opp.slot) {
        $("gameOverTitle").textContent = `💀 ${opp.name} 獲勝`;
        $("gameOverSub").textContent = `最終比分 ${me.score} : ${opp.score}`;
      } else {
        $("gameOverTitle").textContent = "🤝 雙方平手！";
        $("gameOverSub").textContent = `7 回合結束，最終比分 ${me.score} : ${opp.score}`;
      }

      $("revealOppLabel").textContent = `${opp.name} 的完整配置（虛線為未出杯子）`;
      $("revealMyLabel").textContent = `你的完整配置（虛線為未出杯子）`;
      renderRevealLineup($("revealOppCups"), opp.allCups || []);
      renderRevealLineup($("revealMyCups"), me.cups || []);

      const rematchBtn = $("rematchBtn");
      rematchBtn.disabled = me.rematch;
      rematchBtn.textContent = me.rematch ? "已申請再來一局…" : "再來一局";

      if (me.rematch && !opp.rematch) {
        $("rematchStatus").textContent = `等待 ${opp.name} 同意再來一局…`;
      } else if (!me.rematch && opp.rematch) {
        $("rematchStatus").textContent = `${opp.name} 想再來一局！點擊上方按鈕立即開始`;
      } else {
        $("rematchStatus").textContent = "";
      }
    } else {
      goPanel.classList.add("hidden");
    }

    // My Cups
    const myCupsEl = $("myBattleCups");
    myCupsEl.innerHTML = "";
    $("myActionHint").textContent = isMyTurn
      ? "👉 點擊一個未使用的杯子出戰！"
      : state.phase === "gameover"
        ? "本局已結束"
        : "等待中…";

    (me.cups || []).forEach((cup) => {
      const card = document.createElement("div");
      const canPick = isMyTurn && !cup.used;
      card.className = `cup-card color-${cup.color} ${cup.used ? "used" : ""} ${canPick ? "clickable" : ""}`;
      card.innerHTML = `
        <span class="cup-color-tag">${cup.color} 色</span>
        <div class="cup-die">${cup.value}</div>
        <span class="cup-pos-label">${cup.used ? "已出" : CUP_POS_HINTS[cup.index]}</span>
      `;
      if (canPick) {
        card.addEventListener("click", () => {
          send({ type: "pick_cup", cupIndex: cup.index });
        });
      }
      myCupsEl.appendChild(card);
    });

    // History
    const historyEl = $("historyList");
    if (!state.history || state.history.length === 0) {
      historyEl.innerHTML = `<div class="history-empty">尚未有回合紀錄</div>`;
    } else {
      historyEl.innerHTML = "";
      [...state.history].reverse().forEach((item) => {
        const myCup = item.cups[String(me.slot)];
        const oppCup = item.cups[String(opp.slot)];
        let resClass = "h-res-tie";
        let resText = "平手";
        if (item.winner === me.slot) {
          resClass = "h-res-win";
          resText = "你勝";
        } else if (item.winner === opp.slot) {
          resClass = "h-res-lose";
          resText = "對手勝";
        }
        const firstLabel = item.firstPlayer === me.slot ? "你先手" : "對手先手";

        const row = document.createElement("div");
        row.className = "history-item";
        row.innerHTML = `
          <div class="history-top">
            <span>第 ${item.round} 回合 · ${firstLabel}</span>
            <span class="${resClass}">${resText}</span>
          </div>
          <div class="history-matchup">
            <span>你 <span class="h-badge color-${myCup.color}">${myCup.color} · ${myCup.value}</span></span>
            <span>vs</span>
            <span><span class="h-badge color-${oppCup.color}">${oppCup.color} · ${oppCup.value}</span> 對手</span>
          </div>
        `;
        historyEl.appendChild(row);
      });
    }
  }

  function renderRevealLineup(container, cups) {
    container.innerHTML = "";
    cups.forEach((c) => {
      const el = document.createElement("div");
      el.className = `reveal-mini color-${c.color} ${c.used ? "" : "unused"}`;
      el.innerHTML = `<span>${c.color}</span><strong>${c.value}</strong>`;
      container.appendChild(el);
    });
  }

  // ===== EVENT LISTENERS =====
  $("createRoomBtn").addEventListener("click", () => {
    const name = $("playerNameInput").value.trim();
    connectWS(() => {
      send({ type: "create_room", name });
    });
  });

  function joinRoomByCode(code) {
    const clean = code.trim().toUpperCase();
    if (!clean) {
      showToast("請輸入房號", "error");
      return;
    }
    const name = $("playerNameInput").value.trim();
    const savedToken = sessionStorage.getItem(`seven_cups_token_${clean}`) || "";
    connectWS(() => {
      send({ type: "join_room", roomId: clean, name, token: savedToken });
    });
  }

  $("joinRoomBtn").addEventListener("click", () => {
    joinRoomByCode($("roomCodeInput").value);
  });

  $("roomCodeInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") joinRoomByCode($("roomCodeInput").value);
  });

  $("copyShareBtn").addEventListener("click", copyShareLink);
  $("copyLinkTopBtn").addEventListener("click", copyShareLink);

  $("randomSetupBtn").addEventListener("click", () => {
    draftValues = generateRandomValidSetup();
    renderSetup(lastState);
  });

  $("clearSetupBtn").addEventListener("click", () => {
    draftValues = [null, null, null, null, null, null, null];
    selectedCupIdx = 0;
    renderSetup(lastState);
  });

  $("submitSetupBtn").addEventListener("click", () => {
    const v = validateDraft();
    if (!v.valid) {
      showToast(v.error || "部署不符合規則", "error");
      return;
    }
    send({ type: "submit_setup", values: draftValues });
  });

  $("cancelReadyBtn").addEventListener("click", () => {
    send({ type: "cancel_ready" });
  });

  $("rematchBtn").addEventListener("click", () => {
    send({ type: "rematch" });
  });

  // Rules modal
  $("rulesModalBtn").addEventListener("click", () => {
    $("rulesModal").classList.remove("hidden");
  });
  $("closeRulesBtn").addEventListener("click", () => {
    $("rulesModal").classList.add("hidden");
  });
  $("rulesModal").addEventListener("click", (e) => {
    if (e.target === $("rulesModal")) {
      $("rulesModal").classList.add("hidden");
    }
  });

  // Check URL ?room=XXXXXX on load
  const params = new URLSearchParams(window.location.search);
  const urlRoom = (params.get("room") || "").trim().toUpperCase();
  if (urlRoom) {
    const savedToken = sessionStorage.getItem(`seven_cups_token_${urlRoom}`);
    if (savedToken) {
      // Auto-reconnect on page refresh
      joinRoomByCode(urlRoom);
    } else {
      // Show friendly one-click invite box
      $("inviteRoomCode").textContent = urlRoom;
      $("inviteJoinBox").classList.remove("hidden");
      $("standardLobbyActions").classList.add("hidden");

      $("joinInvitedBtn").addEventListener("click", () => {
        joinRoomByCode(urlRoom);
      });
      $("cancelInviteBtn").addEventListener("click", () => {
        $("inviteJoinBox").classList.add("hidden");
        $("standardLobbyActions").classList.remove("hidden");
        window.history.replaceState({}, "", window.location.pathname);
      });
    }
  }
})();
