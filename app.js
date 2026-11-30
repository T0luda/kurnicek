// ============================================================================
// KURNÍK OS v2.0 — Frontend Dashboard Logic
// Podporuje 3 režimy: ☁️ Cloud API (Internet), 📡 Lokální Wi-Fi/Tunel, 🎮 Demo
// ============================================================================

(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);

  // --- Stav aplikace ---
  const state = {
    connMode: localStorage.getItem("kurnik_conn_mode") || "auto", // "firebase" | "cloud" | "local" | "demo"
    localUrl: localStorage.getItem("kurnik_local_url") || "http://192.168.1.50",
    fbUrl: localStorage.getItem("kurnik_fb_url") || "",
    fbKey: localStorage.getItem("kurnik_fb_key") || "",
    authToken: localStorage.getItem("kurnik_auth_token") || "",
    pinRequired: false,
    serverInfo: null,
    data: null,
    logFilter: "ALL",
    isEditingForm: false,
    pollTimer: null,
    demoTimer: null
  };

  function normalizeFbUrl(raw) {
    let u = (raw || "").trim().replace(/\/+$/, "");
    if (!u) return "";
    if (!/^https?:\/\//i.test(u)) u = "https://" + u;
    return u;
  }

  // --- NOAA výpočet slunce v prohlížeči (pro Demo i Cloud režim) ---
  function calcSolarJS(lat, lon, date = new Date()) {
    const start = new Date(date.getFullYear(), 0, 0);
    const doy = Math.floor((date - start) / 86400000);
    const rad = Math.PI / 180;
    const deg = 180 / Math.PI;
    const gamma = (2 * Math.PI / 365) * (doy - 1);
    const eqtime = 229.18 * (0.000075 + 0.001868 * Math.cos(gamma) - 0.032077 * Math.sin(gamma)
      - 0.014615 * Math.cos(2 * gamma) - 0.040849 * Math.sin(2 * gamma));
    const decl = 0.006918 - 0.399912 * Math.cos(gamma) + 0.070257 * Math.sin(gamma)
      - 0.006758 * Math.cos(2 * gamma) + 0.000907 * Math.sin(2 * gamma)
      - 0.002697 * Math.cos(3 * gamma) + 0.00148 * Math.sin(3 * gamma);
    const cosHa = Math.cos(90.833 * rad) / (Math.cos(lat * rad) * Math.cos(decl)) - Math.tan(lat * rad) * Math.tan(decl);
    if (cosHa > 1 || cosHa < -1) return { sunriseMin: 390, sunsetMin: 1140 };
    const ha = Math.acos(cosHa) * deg;
    const tzOffsetMin = -date.getTimezoneOffset();
    const sr = Math.round(720 - 4 * (lon + ha) - eqtime + tzOffsetMin);
    const ss = Math.round(720 - 4 * (lon - ha) - eqtime + tzOffsetMin);
    return { sunriseMin: Math.max(0, Math.min(1439, sr)), sunsetMin: Math.max(0, Math.min(1439, ss)) };
  }

  function fmtMin(m) {
    let v = ((Math.round(m) % 1440) + 1440) % 1440;
    return `${String(Math.floor(v / 60)).padStart(2, "0")}:${String(v % 60).padStart(2, "0")}`;
  }

  function parseHM(str) {
    if (!str || !str.includes(":")) return null;
    const [h, m] = str.split(":").map(Number);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
    return h * 60 + m;
  }

  function fmtUptime(sec) {
    if (!sec) return "—";
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m`;
  }

  // --- Toast notifikace ---
  function toast(msg, type = "ok") {
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = msg;
    $("toastContainer").appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.25s";
      setTimeout(() => el.remove(), 260);
    }, 3200);
  }

  // ==========================================================================
  // DEMO SIMULÁTOR (realistická simulace Arduina přímo v prohlížeči)
  // ==========================================================================
  const demo = (() => {
    const now = new Date();
    const solar = calcSolarJS(49.8209, 15.4729, now);
    const curMin = now.getHours() * 60 + now.getMinutes();
    const isDay = curMin >= 420 && curMin < 1140;

    // Vygenerovat realistickou 24h teplotní křivku
    const hist = [];
    for (let i = 23; i >= 0; i--) {
      const h = (now.getHours() - i + 24) % 24;
      const base = 11.5 + 6.5 * Math.sin(((h - 8) / 24) * 2 * Math.PI);
      const jitter = Math.sin(h * 1.7) * 0.6;
      hist.push({ h, v: Number((base + jitter).toFixed(1)) });
    }
    const lastT = hist[hist.length - 1].v;

    const model = {
      ok: true,
      source: "demo",
      version: "2.0.0-demo",
      doorState: isDay ? 2 : 0,
      doorStateText: isDay ? "Otevreno" : "Zavreno",
      doorPercent: isDay ? 100 : 0,
      currentAngle: isDay ? 120 : 0,
      targetAngle: isDay ? 120 : 0,
      mode: 0,
      modeText: "AUTO",
      manualOverride: false,
      stragglerPhase: 0,
      time: fmtMin(curMin),
      date: now.toISOString().slice(0, 10),
      isDST: now.getTimezoneOffset() === -120,
      temp: lastT,
      tempMin: Math.min(...hist.map((p) => p.v)),
      tempMax: Math.max(...hist.map((p) => p.v)),
      alertFrost: false,
      alertHeat: false,
      rtcHealthy: true,
      sunrise: fmtMin(solar.sunriseMin),
      sunset: fmtMin(solar.sunsetMin),
      effOpen: "07:00",
      effClose: "19:00",
      wifiRssi: -52,
      ip: "Simulátor (Demo)",
      cloudConnected: true,
      uptimeSec: 18420,
      totalCycles: 148,
      auxRelay: false,
      settings: {
        openHour: 7, openMinute: 0, closeHour: 19, closeMinute: 0,
        angleOpen: 120, angleClosed: 0, servoSpeedMs: 22,
        latitude: 49.8209, longitude: 15.4729,
        sunriseOffsetMin: 15, sunsetOffsetMin: 20,
        tempOffset: 0.0, frostAlertC: 0.0, heatAlertC: 33.0,
        autoDST: true, stragglerEnabled: true, stragglerWaitMin: 5, stragglerOpenMin: 3,
        ledMatrixEnabled: true, ledNightOff: true, auxAutoFrost: true
      },
      tempHistory: hist,
      events: [
        { t: "03:05", k: "I", m: "NTP OK (automaticky cas)" },
        { t: "07:00", k: "D", m: "Oteviram (AUTO)" },
        { t: "07:01", k: "I", m: "Dvere otevreny (120 deg)" },
        { t: fmtMin(curMin), k: "I", m: "Demo simulator pripraven" }
      ]
    };

    function addEvent(k, m) {
      const n = new Date();
      const t = fmtMin(n.getHours() * 60 + n.getMinutes());
      model.events.push({ t, k, m });
      if (model.events.length > 20) model.events.shift();
    }

    function recalcEff() {
      const s = model.settings;
      const sol = calcSolarJS(s.latitude, s.longitude, new Date());
      model.sunrise = fmtMin(sol.sunriseMin);
      model.sunset = fmtMin(sol.sunsetMin);
      if (model.mode === 1) {
        model.effOpen = fmtMin(sol.sunriseMin + s.sunriseOffsetMin);
        model.effClose = fmtMin(sol.sunsetMin + s.sunsetOffsetMin);
      } else {
        model.effOpen = fmtMin(s.openHour * 60 + s.openMinute);
        model.effClose = fmtMin(s.closeHour * 60 + s.closeMinute);
      }
      model.modeText = ["AUTO", "ASTRO", "MANUAL", "ZAMEK", "LDR"][model.mode] || "AUTO";
    }

    function animateTo(targetAngle, movingState) {
      if (state.demoTimer) clearInterval(state.demoTimer);
      model.targetAngle = targetAngle;
      model.doorState = movingState;
      model.doorStateText = movingState === 1 ? "Oteviram" : "Zaviram";
      render(model);

      state.demoTimer = setInterval(() => {
        const diff = model.targetAngle - model.currentAngle;
        if (Math.abs(diff) <= 4) {
          model.currentAngle = model.targetAngle;
          clearInterval(state.demoTimer);
          state.demoTimer = null;
          if (model.currentAngle === model.settings.angleOpen) {
            model.doorState = 2; model.doorStateText = "Otevreno"; model.totalCycles++;
          } else if (model.currentAngle === model.settings.angleClosed) {
            model.doorState = 0; model.doorStateText = "Zavreno"; model.totalCycles++;
          } else {
            model.doorState = 4; model.doorStateText = "Zastaveno";
          }
        } else {
          model.currentAngle += diff > 0 ? 4 : -4;
        }
        const span = model.settings.angleOpen - model.settings.angleClosed || 1;
        model.doorPercent = Math.max(0, Math.min(100, Math.round(((model.currentAngle - model.settings.angleClosed) / span) * 100)));
        render(model);
      }, 65);
    }

    return {
      getStatus() {
        const n = new Date();
        model.time = fmtMin(n.getHours() * 60 + n.getMinutes());
        model.uptimeSec += 3;
        recalcEff();
        model.alertFrost = model.temp <= model.settings.frostAlertC;
        model.alertHeat = model.temp >= model.settings.heatAlertC;
        return JSON.parse(JSON.stringify(model));
      },
      control(payload) {
        if (payload.action === "open") {
          if (model.mode === 3) { addEvent("W", "Zamceno! Odemknete zamek."); return; }
          if (model.mode === 0 || model.mode === 1) model.manualOverride = true;
          addEvent("D", "Oteviram (WEB)");
          animateTo(model.settings.angleOpen, 1);
        } else if (payload.action === "close") {
          if (model.mode === 0 || model.mode === 1) model.manualOverride = true;
          addEvent("D", "Zaviram (WEB)");
          animateTo(model.settings.angleClosed, 3);
        } else if (payload.action === "stop") {
          if (state.demoTimer) { clearInterval(state.demoTimer); state.demoTimer = null; }
          model.doorState = 4; model.doorStateText = "Zastaveno"; model.mode = 2;
          addEvent("W", "NOUZOVY STOP (WEB)");
        } else if (payload.action === "test") {
          addEvent("I", "Spusten testovaci cyklus");
          animateTo(model.settings.angleOpen, 1);
          setTimeout(() => animateTo(model.settings.angleClosed, 3), 2600);
        } else if (payload.action === "sync") {
          addEvent("I", "NTP synchronizace OK");
        } else if (payload.action === "clear_override") {
          model.manualOverride = false;
          addEvent("I", "Rucni zasah zrusen -> AUTO");
        } else if (payload.action === "reset_minmax") {
          model.tempMin = model.temp; model.tempMax = model.temp;
          addEvent("I", "Min/Max teplota vynulovana");
        } else if (payload.action === "toggle_relay") {
          model.auxRelay = !model.auxRelay;
          addEvent("I", model.auxRelay ? "Rele ZAP" : "Rele VYP");
        }
        if (payload.mode !== undefined) {
          model.mode = Number(payload.mode);
          model.manualOverride = false;
          recalcEff();
          addEvent("I", `Rezim zmenen -> ${model.modeText}`);
          if (model.mode === 3) animateTo(model.settings.angleClosed, 3);
        }
        if (payload.angle !== undefined) {
          model.mode = 2;
          const a = Math.max(0, Math.min(180, Number(payload.angle)));
          addEvent("I", `Kalibrace na ${a} deg`);
          animateTo(a, a > model.currentAngle ? 1 : 3);
        }
      },
      saveSettings(patch) {
        Object.assign(model.settings, patch);
        recalcEff();
        addEvent("I", "Nastaveni ulozeno do EEPROM");
      }
    };
  })();

  // ==========================================================================
  // KOMUNIKAČNÍ VRSTVA (Cloud API / Lokální Wi-Fi / Demo)
  // ==========================================================================
  function authHeaders() {
    const h = { "Content-Type": "application/json" };
    if (state.authToken) h["Authorization"] = `Bearer ${state.authToken}`;
    return h;
  }

  async function detectServerInfo() {
    if (state.connMode === "auto" && state.fbUrl && state.fbKey) {
      state.connMode = "firebase";
    }
    try {
      const r = await fetch("./api/cloud?action=info");
      if (!r.ok) throw new Error();
      const info = await r.json();
      state.serverInfo = info;
      state.pinRequired = Boolean(info.pinRequired && !info.authorized);

      if (state.connMode === "auto") {
        state.connMode = (info.cloudConfigured || info.localBridgeConfigured) ? "cloud" : "demo";
      }
    } catch {
      state.serverInfo = null;
      if (state.connMode === "auto") state.connMode = "demo";
    }
    updateConnUI();
  }

  async function fetchStatus() {
    if (state.connMode === "demo") {
      const d = demo.getStatus();
      state.data = d;
      render(d);
      return;
    }

    try {
      let resp;
      if (state.connMode === "firebase") {
        const base = normalizeFbUrl(state.fbUrl);
        if (!base || !state.fbKey) {
          throw new Error("Vyplňte Firebase Database URL a Tajný klíč v záložce Připojení.");
        }
        resp = await fetch(`${base}/kurnik/${encodeURIComponent(state.fbKey)}/status.json`);
      } else if (state.connMode === "cloud") {
        resp = await fetch("./api/cloud?action=status", { headers: authHeaders() });
      } else {
        const base = state.localUrl.replace(/\/+$/, "");
        resp = await fetch(`${base}/api/status`);
      }

      const data = await resp.json();
      if (!resp.ok || !data || data.ok === false) {
        if (state.connMode === "firebase" && data === null) {
          throw new Error("Firebase je připojeno, ale Arduino zatím neposlalo data (zkontrolujte ENABLE_FIREBASE 1 a FIREBASE_KEY v config.h).");
        }
        throw new Error((data && data.error) || `HTTP ${resp.status}`);
      }

      // Doplnit solární výpočet i v čistém Cloud režimu
      if ((!data.sunrise || data.sunrise === "--:--") && data.settings) {
        const sol = calcSolarJS(data.settings.latitude || 49.8209, data.settings.longitude || 15.4729);
        data.sunrise = fmtMin(sol.sunriseMin);
        data.sunset = fmtMin(sol.sunsetMin);
      }

      state.data = data;
      updateConnUI(true);
      render(data);
    } catch (err) {
      updateConnUI(false, err.message);
    }
  }

  async function sendAction(target, payload) {
    if (state.connMode === "demo") {
      if (target === "control") demo.control(payload);
      else if (target === "settings") demo.saveSettings(payload);
      else if (target === "test_notify") { toast("V Demo režimu se notifikace neodesílají.", "ok"); return; }
      toast("Provedeno (Demo simulátor)");
      fetchStatus();
      return;
    }

    try {
      let resp;
      if (state.connMode === "firebase") {
        if (target === "test_notify") {
          toast("Discord/ntfy notifikace fungují přes Node/Vercel backend.", "ok");
          return;
        }
        const base = normalizeFbUrl(state.fbUrl);
        if (!base || !state.fbKey) throw new Error("Chybí Firebase URL nebo Tajný klíč.");
        const cmdBody = Object.assign({ id: String(Date.now()), target }, payload);
        resp = await fetch(`${base}/kurnik/${encodeURIComponent(state.fbKey)}/cmd.json`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(cmdBody)
        });
        if (!resp.ok) throw new Error(`Firebase zápis selhal (HTTP ${resp.status})`);
        toast("Příkaz odeslán přes Firebase — Arduino jej provede do 3 s!");
        setTimeout(fetchStatus, 2500);
        setTimeout(fetchStatus, 5000);
        return;
      } else if (state.connMode === "cloud") {
        const body = target === "test_notify" ? { action: "test_notify" } : { target, payload };
        resp = await fetch("./api/cloud", {
          method: "POST",
          headers: authHeaders(),
          body: JSON.stringify(body)
        });
      } else {
        if (target === "test_notify") {
          toast("Notifikace vyžadují Cloud backend (.env).", "err");
          return;
        }
        const base = state.localUrl.replace(/\/+$/, "");
        const ep = target === "settings" ? "/api/settings" : "/api/control";
        resp = await fetch(`${base}${ep}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
      }

      if (resp.status === 401) {
        openPinModal();
        toast("Zadejte prosím PIN pro ovládání.", "err");
        return;
      }

      const resData = await resp.json();
      if (!resp.ok || !resData.ok) {
        throw new Error(resData.error || "Požadavek selhal.");
      }

      toast(resData.msg || "Úspěšně odesláno!");
      setTimeout(fetchStatus, 350);
    } catch (err) {
      toast(err.message || "Chyba komunikace se zařízením.", "err");
    }
  }

  // ==========================================================================
  // VYKRESLENÍ UI (SVG kurník, Solar Arc, 24h Graf, Formuláře, Logy)
  // ==========================================================================
  function updateConnUI(isOnline = true, errMsg = "") {
    const dot = $("connDot");
    const lbl = $("connLabel");

    document.querySelectorAll(".conn-option").forEach((el) => {
      el.classList.toggle("active", el.dataset.conn === state.connMode);
    });

    if (state.connMode === "demo") {
      dot.className = "dot demo";
      lbl.textContent = "Demo simulátor";
    } else if (isOnline) {
      dot.className = "dot online";
      if (state.connMode === "firebase") lbl.textContent = "🔥 Firebase Internet";
      else if (state.connMode === "cloud") lbl.textContent = "☁️ Internet Cloud";
      else lbl.textContent = "📡 Lokální Wi-Fi";
    } else {
      dot.className = "dot offline";
      lbl.textContent = "Offline";
      if (errMsg) {
        $("alertStack").innerHTML = `
          <div class="banner heat">
            <span>⚠️ Nepodařilo se připojit (${errMsg})</span>
            <button onclick="document.querySelector('[data-tab=connection]').click()">Nastavit připojení</button>
          </div>`;
      }
    }
  }

  function updateCoopSVG(d) {
    // 1. Posuv dvířek (0% = zavřeno y=0, 100% = otevřeno y=-78)
    const pct = Math.max(0, Math.min(100, Number(d.doorPercent) || 0));
    const slideY = -(pct / 100) * 78;
    $("slidingDoor").setAttribute("transform", `translate(0, ${slideY.toFixed(1)})`);
    $("henSilhouette").setAttribute("opacity", pct > 35 ? "0.95" : "0.15");
    $("coopInteriorGlow").setAttribute("opacity", pct > 20 ? "0.24" : "0.06");

    // 2. Obloha podle denní doby
    const nowMin = parseHM(d.time) ?? 720;
    const srMin = parseHM(d.sunrise) ?? 390;
    const ssMin = parseHM(d.sunset) ?? 1140;

    let topC = "#091526", botC = "#162c47", starsOp = 0.75, bodyC = "#e2e8f0", bodyX = 375, bodyY = 42;
    if (nowMin >= srMin - 30 && nowMin < srMin + 45) {
      // Svítání
      topC = "#1e3a5f"; botC = "#ea580c"; starsOp = 0.15; bodyC = "#fbbf24"; bodyX = 95; bodyY = 72;
    } else if (nowMin >= srMin + 45 && nowMin < ssMin - 45) {
      // Den
      const p = (nowMin - srMin) / Math.max(1, ssMin - srMin);
      topC = "#0284c7"; botC = "#38bdf8"; starsOp = 0; bodyC = "#fde047";
      bodyX = 70 + p * 320;
      bodyY = 82 - Math.sin(p * Math.PI) * 52;
    } else if (nowMin >= ssMin - 45 && nowMin < ssMin + 35) {
      // Západ
      topC = "#312e81"; botC = "#c2410c"; starsOp = 0.2; bodyC = "#fb923c"; bodyX = 375; bodyY = 74;
    }

    $("skyTop").setAttribute("stop-color", topC);
    $("skyBot").setAttribute("stop-color", botC);
    $("starsGroup").setAttribute("opacity", String(starsOp));
    $("celestialBody").setAttribute("fill", bodyC);
    $("celestialBody").setAttribute("cx", bodyX.toFixed(1));
    $("celestialBody").setAttribute("cy", bodyY.toFixed(1));
  }

  function updateSolarArc(d) {
    const nowMin = parseHM(d.time) ?? 720;
    const srMin = parseHM(d.sunrise) ?? 390;
    const ssMin = parseHM(d.sunset) ?? 1140;

    $("svgSunrise").textContent = d.sunrise || "--:--";
    $("svgSunset").textContent = d.sunset || "--:--";
    $("sunriseVal").textContent = d.sunrise || "--:--";
    $("sunsetVal").textContent = d.sunset || "--:--";
    $("effOpenVal").textContent = d.effOpen || "--:--";
    $("effCloseVal").textContent = d.effClose || "--:--";

    let progress = 0;
    if (nowMin <= srMin) progress = 0;
    else if (nowMin >= ssMin) progress = 1;
    else progress = (nowMin - srMin) / Math.max(1, ssMin - srMin);

    const angle = Math.PI * (1 - progress); // PI (vlevo) -> 0 (vpravo)
    const cx = 75 + 60 * Math.cos(angle);
    const cy = 64 - 54 * Math.sin(angle);
    $("solarSunDot").setAttribute("cx", cx.toFixed(1));
    $("solarSunDot").setAttribute("cy", cy.toFixed(1));
    $("solarSunDot").setAttribute("fill", (nowMin >= srMin && nowMin <= ssMin) ? "#fbbf24" : "#94a3b8");

    const largeArc = progress > 0.5 ? 1 : 0;
    $("solarProgressArc").setAttribute("d", `M 15 64 A 60 54 0 ${largeArc} 1 ${cx.toFixed(1)} ${cy.toFixed(1)}`);

    // Výpočet odpočtu do další akce dveří
    const openMin = parseHM(d.effOpen);
    const closeMin = parseHM(d.effClose);
    if (d.mode === 2) {
      $("nextActionBadge").textContent = "Manuální režim";
    } else if (d.mode === 3) {
      $("nextActionBadge").textContent = "🔒 Zamčeno";
    } else if (openMin !== null && closeMin !== null) {
      let diffOpen = (openMin - nowMin + 1440) % 1440;
      let diffClose = (closeMin - nowMin + 1440) % 1440;
      if (diffOpen === 0) diffOpen = 1440;
      if (diffClose === 0) diffClose = 1440;
      const nextIsOpen = diffOpen < diffClose;
      const rem = nextIsOpen ? diffOpen : diffClose;
      const rh = Math.floor(rem / 60);
      const rm = rem % 60;
      $("nextActionBadge").textContent = `${nextIsOpen ? "Otevře" : "Zavře"} za ${rh}h ${rm}m`;
    }
  }

  function drawTempChart(d) {
    const canvas = $("tempChart");
    const ctx = canvas.getContext("2d");
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    ctx.scale(dpr, dpr);

    const W = rect.width;
    const H = rect.height;
    ctx.clearRect(0, 0, W, H);

    const pts = (d.tempHistory && d.tempHistory.length >= 2)
      ? d.tempHistory
      : [{ h: 0, v: d.temp || 12 }, { h: 12, v: d.temp || 12 }];

    const frostC = d.settings?.frostAlertC ?? 0;
    const heatC = d.settings?.heatAlertC ?? 33;
    $("chartFrostLbl").textContent = frostC;
    $("chartHeatLbl").textContent = heatC;

    const vals = pts.map((p) => p.v);
    let minV = Math.min(...vals, frostC) - 2;
    let maxV = Math.max(...vals, 15) + 2;
    if (maxV - minV < 8) { minV -= 3; maxV += 3; }

    const padL = 38, padR = 14, padT = 14, padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const xOf = (i) => padL + (i / Math.max(1, pts.length - 1)) * plotW;
    const yOf = (v) => padT + (1 - (v - minV) / (maxV - minV)) * plotH;

    const isLight = document.documentElement.getAttribute("data-theme") === "light";
    const gridCol = isLight ? "rgba(18,33,24,0.08)" : "rgba(148,210,170,0.1)";
    const txtCol = isLight ? "#526b5c" : "#8ea998";

    // Mřížka Y
    ctx.font = "11px 'JetBrains Mono', monospace";
    ctx.fillStyle = txtCol;
    ctx.strokeStyle = gridCol;
    ctx.lineWidth = 1;
    for (let s = 0; s <= 4; s++) {
      const v = minV + (s / 4) * (maxV - minV);
      const y = yOf(v);
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
      ctx.fillText(`${v.toFixed(0)}°`, 4, y + 4);
    }

    // Referenční linka mrazu
    if (frostC >= minV && frostC <= maxV) {
      const fy = yOf(frostC);
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = "rgba(56,189,248,0.65)";
      ctx.beginPath(); ctx.moveTo(padL, fy); ctx.lineTo(W - padR, fy); ctx.stroke();
      ctx.restore();
    }

    // Referenční linka horka
    if (heatC >= minV && heatC <= maxV) {
      const hy = yOf(heatC);
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = "rgba(239,68,68,0.65)";
      ctx.beginPath(); ctx.moveTo(padL, hy); ctx.lineTo(W - padR, hy); ctx.stroke();
      ctx.restore();
    }

    // Gradient výplň pod křivkou
    const grad = ctx.createLinearGradient(0, padT, 0, H - padB);
    grad.addColorStop(0, "rgba(74, 222, 128, 0.34)");
    grad.addColorStop(1, "rgba(74, 222, 128, 0.0)");

    ctx.beginPath();
    pts.forEach((p, i) => {
      const x = xOf(i), y = yOf(p.v);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.lineTo(xOf(pts.length - 1), H - padB);
    ctx.lineTo(xOf(0), H - padB);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    // Křivka
    ctx.beginPath();
    pts.forEach((p, i) => {
      const x = xOf(i), y = yOf(p.v);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = "#4ade80";
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // Body a popisky X
    const step = Math.max(1, Math.floor(pts.length / 8));
    pts.forEach((p, i) => {
      const x = xOf(i), y = yOf(p.v);
      if (i === pts.length - 1 || i % step === 0) {
        ctx.fillStyle = "#4ade80";
        ctx.beginPath(); ctx.arc(x, y, i === pts.length - 1 ? 4.5 : 2.8, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = txtCol;
        ctx.fillText(`${String(p.h).padStart(2, "0")}h`, x - 10, H - 7);
      }
    });
  }

  function renderLogs(events) {
    const list = $("eventList");
    const filtered = (events || []).slice().reverse().filter((e) => state.logFilter === "ALL" || e.k === state.logFilter);
    if (!filtered.length) {
      list.innerHTML = `<div class="event-item"><span class="event-time">--:--</span><span style="color:var(--text-muted)">Zatím žádné události v tomto filtru.</span></div>`;
      return;
    }
    const labels = { D: "DVEŘE", I: "INFO", W: "VAROVÁNÍ", E: "CHYBA" };
    list.innerHTML = filtered.map((e) => `
      <div class="event-item">
        <span class="event-time">${e.t}</span>
        <span class="event-badge ${e.k}">${labels[e.k] || "INFO"}</span>
        <span>${e.m}</span>
      </div>`).join("");
  }

  function syncFormsFromData(d) {
    const activeTag = document.activeElement ? document.activeElement.tagName : "";
    if (state.isEditingForm || activeTag === "INPUT" || activeTag === "SELECT" || !d.settings) return;
    const s = d.settings;
    const pad = (n) => String(n).padStart(2, "0");
    $("inOpenTime").value = `${pad(s.openHour)}:${pad(s.openMinute)}`;
    $("inCloseTime").value = `${pad(s.closeHour)}:${pad(s.closeMinute)}`;
    $("inAutoDST").checked = Boolean(s.autoDST);
    $("inStragglerEnabled").checked = Boolean(s.stragglerEnabled);
    $("inStragglerWait").value = s.stragglerWaitMin ?? 5;
    $("inStragglerOpen").value = s.stragglerOpenMin ?? 3;
    $("inLat").value = s.latitude ?? 49.8209;
    $("inLon").value = s.longitude ?? 15.4729;
    $("inSunriseOff").value = s.sunriseOffsetMin ?? 15;
    $("lblSunriseOff").textContent = `${s.sunriseOffsetMin >= 0 ? "+" : ""}${s.sunriseOffsetMin} min`;
    $("inSunsetOff").value = s.sunsetOffsetMin ?? 20;
    $("lblSunsetOff").textContent = `${s.sunsetOffsetMin >= 0 ? "+" : ""}${s.sunsetOffsetMin} min`;

    $("inAngleOpen").value = s.angleOpen ?? 120;
    $("lblAngleOpen").textContent = `${s.angleOpen ?? 120}°`;
    $("inAngleClosed").value = s.angleClosed ?? 0;
    $("lblAngleClosed").textContent = `${s.angleClosed ?? 0}°`;
    $("inSpeed").value = s.servoSpeedMs ?? 22;
    $("lblSpeed").textContent = `${s.servoSpeedMs ?? 22} ms/°`;
    $("inLiveAngle").value = d.currentAngle ?? 0;
    $("lblLiveAngle").textContent = `${d.currentAngle ?? 0}°`;

    $("inFrostC").value = s.frostAlertC ?? 0;
    $("inHeatC").value = s.heatAlertC ?? 33;
    $("inTempOff").value = s.tempOffset ?? 0;
    $("inLedEnabled").checked = Boolean(s.ledMatrixEnabled);
    $("inLedNightOff").checked = Boolean(s.ledNightOff);
    $("inAuxFrost").checked = Boolean(s.auxAutoFrost);
  }

  function renderBanners(d) {
    const stack = [];
    if (state.connMode === "demo") {
      stack.push(`<div class="banner info"><span>🎮 Běží interaktivní <b>Demo simulátor</b> — vyzkoušejte ovládání dveří, graf i nastavení!</span><button onclick="document.querySelector('[data-tab=connection]').click()">Připojit k Arduinu</button></div>`);
    }
    if (d.alertFrost) {
      stack.push(`<div class="banner frost"><span>❄️ VÝSTRAHA MRAZU v kurníku: <b>${d.temp.toFixed(1)} °C</b> (zkontrolujte napáječku!)</span></div>`);
    }
    if (d.alertHeat) {
      stack.push(`<div class="banner heat"><span>🔥 VÝSTRAHA HORKA v kurníku: <b>${d.temp.toFixed(1)} °C</b> (doporučeno vyvětrat!)</span></div>`);
    }
    if (d.manualOverride) {
      stack.push(`<div class="banner override"><span>✋ Aktivní dočasný ruční zásah — automatika převezme řízení při dalším plánovaném čase.</span><button id="btnClearOverrideInline">Vrátit do AUTO</button></div>`);
    }
    $("alertStack").innerHTML = stack.join("");
    const clearBtn = $("btnClearOverrideInline");
    if (clearBtn) clearBtn.onclick = () => sendAction("control", { action: "clear_override" });
  }

  function render(d) {
    renderBanners(d);
    updateCoopSVG(d);
    updateSolarArc(d);

    // Stavové štítky dveří
    const chip = $("doorStatusChip");
    chip.textContent = d.doorStateText || "Neznámý";
    chip.className = "status-chip " + (d.doorState === 2 ? "open" : (d.doorState === 1 || d.doorState === 3) ? "moving" : d.doorState >= 4 ? "stopped" : "");
    $("doorAngleChip").textContent = `${d.currentAngle}° · ${d.doorPercent}%`;
    $("doorPctLabel").textContent = `${d.doorPercent} %`;
    $("doorProgressFill").style.width = `${d.doorPercent}%`;

    // Režimy
    document.querySelectorAll(".mode-btn").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.mode) === Number(d.mode));
    });
    $("activeModeTag").textContent = d.modeText || "AUTO";

    // Teplota
    $("tempVal").textContent = `${Number(d.temp).toFixed(1)} °C`;
    $("tempMinVal").textContent = Number(d.tempMin ?? d.temp).toFixed(1);
    $("tempMaxVal").textContent = Number(d.tempMax ?? d.temp).toFixed(1);
    const tTag = $("tempTag");
    if (d.alertFrost) { tTag.className = "tag cold"; tTag.textContent = "MRÁZ"; }
    else if (d.alertHeat) { tTag.className = "tag hot"; tTag.textContent = "HORKO"; }
    else { tTag.className = "tag ok"; tTag.textContent = "OK"; }

    // Čas & Síť
    $("timeVal").textContent = d.time || "--:--";
    $("dateVal").textContent = d.date || "----";
    $("dstTag").textContent = d.isDST ? "CEST (Léto)" : "CET (Zima)";
    $("ipLabel").textContent = d.ip || "--";
    $("rssiVal").textContent = d.wifiRssi ? `${d.wifiRssi}` : "--";
    $("cloudVal").textContent = d.cloudConnected ? "ONLINE" : "OFF";
    $("cloudVal").style.color = d.cloudConnected ? "var(--accent)" : "var(--danger)";
    $("cyclesVal").textContent = d.totalCycles ?? 0;
    $("uptimeVal").textContent = fmtUptime(d.uptimeSec);

    drawTempChart(d);
    renderLogs(d.events);
    syncFormsFromData(d);
  }

  // ==========================================================================
  // PIN MODAL
  // ==========================================================================
  function openPinModal() {
    $("pinModal").classList.add("open");
    $("inPinCode").value = "";
    $("inPinCode").focus();
  }

  async function submitPin() {
    const pin = $("inPinCode").value.trim();
    if (!pin) return;
    try {
      const resp = await fetch("./api/cloud", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "auth", pin })
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) throw new Error(data.error || "Chybný PIN");
      state.authToken = data.token || "";
      localStorage.setItem("kurnik_auth_token", state.authToken);
      $("pinModal").classList.remove("open");
      toast("Odemčeno! Ovládání je povoleno.");
    } catch (e) {
      toast(e.message, "err");
    }
  }

  // ==========================================================================
  // UDÁLOSTI & INTERAKCE
  // ==========================================================================
  function bindEvents() {
    // Téma (tmavý / světlý)
    const savedTheme = localStorage.getItem("kurnik_theme") || "dark";
    document.documentElement.setAttribute("data-theme", savedTheme);
    $("btnTheme").textContent = savedTheme === "dark" ? "☀️" : "🌙";
    $("btnTheme").onclick = () => {
      const cur = document.documentElement.getAttribute("data-theme");
      const next = cur === "dark" ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", next);
      localStorage.setItem("kurnik_theme", next);
      $("btnTheme").textContent = next === "dark" ? "☀️" : "🌙";
      if (state.data) drawTempChart(state.data);
    };

    $("btnRefresh").onclick = () => { fetchStatus(); toast("Data obnovena"); };
    $("connPill").onclick = () => document.querySelector('[data-tab="connection"]').click();

    // Ovládací tlačítka dveří
    $("btnOpen").onclick = () => sendAction("control", { action: "open" });
    $("btnClose").onclick = () => sendAction("control", { action: "close" });
    $("btnStop").onclick = () => sendAction("control", { action: "stop" });
    $("btnSyncNtp").onclick = () => sendAction("control", { action: "sync" });
    $("btnResetMinMax").onclick = () => sendAction("control", { action: "reset_minmax" });
    $("btnTestCycle").onclick = () => sendAction("control", { action: "test" });
    $("btnToggleRelay").onclick = () => sendAction("control", { action: "toggle_relay" });
    $("btnTestNotify").onclick = () => sendAction("test_notify", {});

    // Přepínání režimů
    document.querySelectorAll(".mode-btn").forEach((btn) => {
      btn.onclick = () => sendAction("control", { mode: Number(btn.dataset.mode) });
    });

    // Záložky
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.onclick = () => {
        document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
        document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
        btn.classList.add("active");
        $(`tab-${btn.dataset.tab}`).classList.add("active");
      };
    });

    // Ochrana proti přepisování inputů při psaní
    document.querySelectorAll("input, select").forEach((el) => {
      el.addEventListener("focus", () => { state.isEditingForm = true; });
      el.addEventListener("blur", () => { setTimeout(() => { state.isEditingForm = false; }, 250); });
    });

    // Výběr města & Geolocation API
    $("cityPreset").onchange = (e) => {
      if (!e.target.value) return;
      const [lat, lon] = e.target.value.split(",");
      $("inLat").value = lat;
      $("inLon").value = lon;
    };
    $("btnGeo").onclick = () => {
      if (!navigator.geolocation) { toast("Prohlížeč nepodporuje geolokaci.", "err"); return; }
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          $("inLat").value = pos.coords.latitude.toFixed(4);
          $("inLon").value = pos.coords.longitude.toFixed(4);
          toast("GPS poloha načtena!");
        },
        () => toast("Přístup k poloze byl zamítnut.", "err")
      );
    };

    // Živé labely sliderů
    $("inSunriseOff").oninput = (e) => { const v = Number(e.target.value); $("lblSunriseOff").textContent = `${v >= 0 ? "+" : ""}${v} min`; };
    $("inSunsetOff").oninput = (e) => { const v = Number(e.target.value); $("lblSunsetOff").textContent = `${v >= 0 ? "+" : ""}${v} min`; };
    $("inAngleOpen").oninput = (e) => { $("lblAngleOpen").textContent = `${e.target.value}°`; };
    $("inAngleClosed").oninput = (e) => { $("lblAngleClosed").textContent = `${e.target.value}°`; };
    $("inSpeed").oninput = (e) => { $("lblSpeed").textContent = `${e.target.value} ms/°`; };
    $("inLiveAngle").oninput = (e) => { $("lblLiveAngle").textContent = `${e.target.value}°`; };
    $("btnSendAngle").onclick = () => sendAction("control", { angle: Number($("inLiveAngle").value) });

    // Uložení rozvrhu & slunce
    $("btnSaveSchedule").onclick = () => {
      const [oh, om] = $("inOpenTime").value.split(":").map(Number);
      const [ch, cm] = $("inCloseTime").value.split(":").map(Number);
      state.isEditingForm = false;
      sendAction("settings", {
        openHour: oh, openMinute: om,
        closeHour: ch, closeMinute: cm,
        autoDST: $("inAutoDST").checked,
        stragglerEnabled: $("inStragglerEnabled").checked,
        stragglerWaitMin: Number($("inStragglerWait").value),
        stragglerOpenMin: Number($("inStragglerOpen").value),
        latitude: Number($("inLat").value),
        longitude: Number($("inLon").value),
        sunriseOffsetMin: Number($("inSunriseOff").value),
        sunsetOffsetMin: Number($("inSunsetOff").value)
      });
    };

    // Uložení HW nastavení
    $("btnSaveHardware").onclick = () => {
      state.isEditingForm = false;
      sendAction("settings", {
        angleOpen: Number($("inAngleOpen").value),
        angleClosed: Number($("inAngleClosed").value),
        servoSpeedMs: Number($("inSpeed").value),
        frostAlertC: Number($("inFrostC").value),
        heatAlertC: Number($("inHeatC").value),
        tempOffset: Number($("inTempOff").value),
        ledMatrixEnabled: $("inLedEnabled").checked,
        ledNightOff: $("inLedNightOff").checked,
        auxAutoFrost: $("inAuxFrost").checked
      });
    };

    // Filtry logu & CSV export
    document.querySelectorAll(".pill-btn").forEach((b) => {
      b.onclick = () => {
        document.querySelectorAll(".pill-btn").forEach((x) => x.classList.remove("active"));
        b.classList.add("active");
        state.logFilter = b.dataset.filter;
        if (state.data) renderLogs(state.data.events);
      };
    });

    $("btnExportCsv").onclick = () => {
      const rows = [["Cas", "Typ", "Zprava"], ...(state.data?.events || []).map((e) => [e.t, e.k, e.m])];
      const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
      const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `kurnik-log-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
    };

    // Připojení
    document.querySelectorAll(".conn-option").forEach((card) => {
      card.onclick = () => {
        state.connMode = card.dataset.conn;
        localStorage.setItem("kurnik_conn_mode", state.connMode);
        updateConnUI();
        fetchStatus();
        toast(`Přepnuto na režim: ${card.querySelector("h4").textContent}`);
      };
    });
    $("btnSaveFirebase").onclick = () => {
      const url = normalizeFbUrl($("inFbUrl").value);
      const key = $("inFbKey").value.trim();
      if (!url || !key) {
        toast("Vyplňte Firebase Database URL i Tajný klíč.", "err");
        return;
      }
      state.fbUrl = url;
      state.fbKey = key;
      state.connMode = "firebase";
      localStorage.setItem("kurnik_fb_url", url);
      localStorage.setItem("kurnik_fb_key", key);
      localStorage.setItem("kurnik_conn_mode", "firebase");
      updateConnUI();
      fetchStatus();
      toast("Připojuji přes Firebase Internet...");
    };
    $("btnSaveLocalUrl").onclick = () => {
      state.localUrl = $("inLocalUrl").value.trim();
      state.connMode = "local";
      localStorage.setItem("kurnik_local_url", state.localUrl);
      localStorage.setItem("kurnik_conn_mode", "local");
      updateConnUI();
      fetchStatus();
    };

    // PIN modal
    $("btnPinCancel").onclick = () => $("pinModal").classList.remove("open");
    $("btnPinSubmit").onclick = submitPin;
    $("inPinCode").addEventListener("keydown", (e) => { if (e.key === "Enter") submitPin(); });

    window.addEventListener("resize", () => { if (state.data) drawTempChart(state.data); });
  }

  // ==========================================================================
  // START APLIKACE
  // ==========================================================================
  async function init() {
    if ($("inLocalUrl")) $("inLocalUrl").value = state.localUrl;
    if ($("inFbUrl")) $("inFbUrl").value = state.fbUrl;
    if ($("inFbKey")) $("inFbKey").value = state.fbKey;
    bindEvents();
    await detectServerInfo();
    await fetchStatus();
    state.pollTimer = setInterval(fetchStatus, 3500);
  }

  init();
})();
