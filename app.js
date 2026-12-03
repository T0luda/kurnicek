// ============================================================================
// KURNÍK OS v2.0 — Frontend Dashboard Logic
// Podporuje režimy: Firebase / Cloud API (internet), lokální Wi-Fi, Demo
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
    if (!sec) return "–";
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    if (d > 0) return `${d} d ${h} h`;
    if (h > 0) return `${h} h ${m} min`;
    return `${m} min`;
  }

  // Jednotný formát čísel a textů v rozhraní
  const MINUS = "−";
  function fmtTemp(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return "–";
    return n.toFixed(1).replace(".", ",").replace("-", MINUS);
  }

  function fmtSigned(v) {
    const n = Number(v) || 0;
    return `${n > 0 ? "+" : n < 0 ? MINUS : ""}${Math.abs(n)} min`;
  }

  function fmtNum(v) {
    return String(v).replace(".", ",").replace("-", MINUS);
  }

  function fmtDate(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
    if (!m) return iso || "–";
    return `${Number(m[3])}. ${Number(m[2])}. ${m[1]}`;
  }

  function fmtDuration(min) {
    const h = Math.floor(min / 60);
    const m = min % 60;
    if (h === 0) return `${m} min`;
    if (m === 0) return `${h} h`;
    return `${h} h ${m} min`;
  }

  function escapeHtml(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function icon(name) {
    return `<svg class="ico" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  }

  function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  // Arduino posílá stavy bez diakritiky, rozhraní je ukazuje česky podle čísla stavu
  const DOOR_TEXT = { 0: "Zavřeno", 1: "Otevírám", 2: "Otevřeno", 3: "Zavírám", 4: "Zastaveno" };
  const MODE_TEXT = ["Časovač", "Slunce", "Ručně", "Zámek", "Světelné čidlo"];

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
        { t: "03:05", k: "I", m: "Čas synchronizován přes NTP" },
        { t: "07:00", k: "D", m: "Otevírám podle rozvrhu" },
        { t: "07:01", k: "I", m: "Dvířka otevřena (120°)" },
        { t: fmtMin(curMin), k: "I", m: "Demo simulátor připraven" }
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
          if (model.mode === 3) { addEvent("W", "Zamčeno, nejdřív odemkněte zámek"); return; }
          if (model.mode === 0 || model.mode === 1) model.manualOverride = true;
          addEvent("D", "Otevírám z webu");
          animateTo(model.settings.angleOpen, 1);
        } else if (payload.action === "close") {
          if (model.mode === 0 || model.mode === 1) model.manualOverride = true;
          addEvent("D", "Zavírám z webu");
          animateTo(model.settings.angleClosed, 3);
        } else if (payload.action === "stop") {
          if (state.demoTimer) { clearInterval(state.demoTimer); state.demoTimer = null; }
          model.doorState = 4; model.doorStateText = "Zastaveno"; model.mode = 2;
          addEvent("W", "Nouzové zastavení z webu");
        } else if (payload.action === "test") {
          addEvent("I", "Spuštěn testovací cyklus");
          animateTo(model.settings.angleOpen, 1);
          setTimeout(() => animateTo(model.settings.angleClosed, 3), 2600);
        } else if (payload.action === "sync") {
          addEvent("I", "Čas synchronizován přes NTP");
        } else if (payload.action === "clear_override") {
          model.manualOverride = false;
          addEvent("I", "Ruční zásah zrušen, řídí automatika");
        } else if (payload.action === "reset_minmax") {
          model.tempMin = model.temp; model.tempMax = model.temp;
          addEvent("I", "Minimum a maximum teploty vynulováno");
        } else if (payload.action === "toggle_relay") {
          model.auxRelay = !model.auxRelay;
          addEvent("I", model.auxRelay ? "Relé zapnuto" : "Relé vypnuto");
        }
        if (payload.mode !== undefined) {
          model.mode = Number(payload.mode);
          model.manualOverride = false;
          recalcEff();
          addEvent("I", `Režim změněn na ${MODE_TEXT[model.mode] || model.modeText}`);
          if (model.mode === 3) animateTo(model.settings.angleClosed, 3);
        }
        if (payload.angle !== undefined) {
          model.mode = 2;
          const a = Math.max(0, Math.min(180, Number(payload.angle)));
          addEvent("I", `Kalibrace na ${a}°`);
          animateTo(a, a > model.currentAngle ? 1 : 3);
        }
      },
      saveSettings(patch) {
        Object.assign(model.settings, patch);
        recalcEff();
        addEvent("I", "Nastavení uloženo do EEPROM");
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
          throw new Error("Vyplňte Database URL a tajný klíč v záložce Připojení");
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
          throw new Error("Firebase je připojené, ale Arduino zatím neposlalo data. Zkontrolujte ENABLE_FIREBASE 1 a FIREBASE_KEY v config.h");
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
      else if (target === "test_notify") { toast("V demo režimu se notifikace neodesílají", "ok"); return; }
      toast("Provedeno v simulátoru");
      fetchStatus();
      return;
    }

    try {
      let resp;
      if (state.connMode === "firebase") {
        if (target === "test_notify") {
          toast("Notifikace přes Discord a ntfy fungují jen s backendem na Node nebo Vercelu", "ok");
          return;
        }
        const base = normalizeFbUrl(state.fbUrl);
        if (!base || !state.fbKey) throw new Error("Chybí Database URL nebo tajný klíč");
        const cmdBody = Object.assign({ id: String(Date.now()), target }, payload);
        resp = await fetch(`${base}/kurnik/${encodeURIComponent(state.fbKey)}/cmd.json`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(cmdBody)
        });
        if (!resp.ok) throw new Error(`Zápis do Firebase selhal (HTTP ${resp.status})`);
        toast("Příkaz odeslán přes Firebase, Arduino ho provede do 3 s");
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
          toast("Notifikace potřebují cloudový backend (.env)", "err");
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
        toast("Pro ovládání zadejte PIN", "err");
        return;
      }

      const resData = await resp.json();
      if (!resp.ok || !resData.ok) {
        throw new Error(resData.error || "Požadavek selhal");
      }

      toast(resData.msg || "Odesláno");
      setTimeout(fetchStatus, 350);
    } catch (err) {
      toast(err.message || "Chyba komunikace se zařízením", "err");
    }
  }

  // ==========================================================================
  // VYKRESLENÍ UI (SVG kurník, Solar Arc, 24h Graf, Formuláře, Logy)
  // ==========================================================================
  function openConnDrawer() {
    const d = $("drawerConn");
    if (d) {
      d.open = true;
      d.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }
  window.__openConnDrawer = openConnDrawer;

  function updateConnUI(isOnline = true, errMsg = "") {
    const dot = $("connDot");
    const lbl = $("connLabel");
    const sum = $("sumConn");

    document.querySelectorAll(".conn-option").forEach((el) => {
      el.classList.toggle("active", el.dataset.conn === state.connMode);
    });

    if (state.connMode === "demo") {
      dot.className = "dot demo";
      lbl.textContent = "Demo";
      if (sum) sum.textContent = "Demo";
    } else if (isOnline) {
      dot.className = "dot online";
      const txt = state.connMode === "firebase" ? "Firebase" : state.connMode === "cloud" ? "Cloud" : "Wi-Fi";
      lbl.textContent = txt;
      if (sum) sum.textContent = txt + " OK";
    } else {
      dot.className = "dot offline";
      lbl.textContent = "Offline";
      if (sum) sum.textContent = "Offline";
      if (errMsg) {
        $("alertStack").innerHTML = `
          <div class="banner heat">
            <span class="banner-text">⚠️ ${escapeHtml(errMsg)}</span>
            <button onclick="window.__openConnDrawer()">Připojení</button>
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

    // 2. Obloha podle denní doby (tlumené, malířské tóny)
    const nowMin = parseHM(d.time) ?? 720;
    const srMin = parseHM(d.sunrise) ?? 390;
    const ssMin = parseHM(d.sunset) ?? 1140;

    let topC = "#0e1424", botC = "#1b2438", starsOp = 0.7, bodyC = "#d9d6cc", bodyX = 375, bodyY = 42, isNight = true;
    if (nowMin >= srMin - 30 && nowMin < srMin + 45) {
      // Svítání
      topC = "#2a3149"; botC = "#c98a5a"; starsOp = 0.15; bodyC = "#f0c46a"; bodyX = 95; bodyY = 72; isNight = false;
    } else if (nowMin >= srMin + 45 && nowMin < ssMin - 45) {
      // Den
      const p = (nowMin - srMin) / Math.max(1, ssMin - srMin);
      topC = "#6f9cc0"; botC = "#c4d6de"; starsOp = 0; bodyC = "#f6d27a"; isNight = false;
      bodyX = 70 + p * 320;
      bodyY = 82 - Math.sin(p * Math.PI) * 52;
    } else if (nowMin >= ssMin - 45 && nowMin < ssMin + 35) {
      // Západ
      topC = "#2c2b44"; botC = "#b8693e"; starsOp = 0.2; bodyC = "#e8935a"; bodyX = 375; bodyY = 74; isNight = false;
    }

    // Světlo lampy uvnitř: v noci a za soumraku teplé, ve dne skoro neviditelné
    const glow = pct > 20 ? (isNight ? 0.85 : 0.35) : 0.06;
    $("coopInteriorGlow").setAttribute("opacity", String(glow));

    $("skyTop").setAttribute("stop-color", topC);
    $("skyBot").setAttribute("stop-color", botC);
    $("starsGroup").setAttribute("opacity", String(starsOp));
    if ($("cloudsGroup")) $("cloudsGroup").setAttribute("opacity", isNight ? "0.05" : "0.24");
    if ($("celestialHalo")) {
      $("celestialHalo").setAttribute("cx", bodyX.toFixed(1));
      $("celestialHalo").setAttribute("cy", bodyY.toFixed(1));
      $("celestialHalo").setAttribute("opacity", isNight ? "0.18" : "0.55");
    }
    $("celestialBody").setAttribute("fill", bodyC);
    $("celestialBody").setAttribute("cx", bodyX.toFixed(1));
    $("celestialBody").setAttribute("cy", bodyY.toFixed(1));
  }

  function updateSolarArc(d) {
    const nowMin = parseHM(d.time) ?? 720;
    const srMin = parseHM(d.sunrise) ?? 390;
    const ssMin = parseHM(d.sunset) ?? 1140;

    if ($("svgSunrise")) $("svgSunrise").textContent = d.sunrise || "--:--";
    if ($("svgSunset")) $("svgSunset").textContent = d.sunset || "--:--";
    $("sunriseVal").textContent = d.sunrise || "--:--";
    $("sunsetVal").textContent = d.sunset || "--:--";
    $("effOpenVal").textContent = d.effOpen || "--:--";
    $("effCloseVal").textContent = d.effClose || "--:--";

    // Sluneční oblouk SVG
    if ($("solarSunDot") && $("solarProgressArc")) {
      let progress = 0;
      if (nowMin <= srMin) progress = 0;
      else if (nowMin >= ssMin) progress = 1;
      else progress = (nowMin - srMin) / Math.max(1, ssMin - srMin);
      const angle = Math.PI * (1 - progress);
      const cx = 75 + 60 * Math.cos(angle);
      const cy = 64 - 54 * Math.sin(angle);
      $("solarSunDot").setAttribute("cx", cx.toFixed(1));
      $("solarSunDot").setAttribute("cy", cy.toFixed(1));
      $("solarSunDot").setAttribute("fill", (nowMin >= srMin && nowMin <= ssMin) ? "#fbbf24" : "#94a3b8");
      const largeArc = progress > 0.5 ? 1 : 0;
      $("solarProgressArc").setAttribute("d", `M 15 64 A 60 54 0 ${largeArc} 1 ${cx.toFixed(1)} ${cy.toFixed(1)}`);
    }

    const openMin = parseHM(d.effOpen);
    const closeMin = parseHM(d.effClose);

    // 24h vizuální časová osa dne na kartě Rozvrh
    const pct24 = (m) => `${((Math.max(0, Math.min(1440, m)) / 1440) * 100).toFixed(2)}%`;
    if ($("timelineSun")) {
      $("timelineSun").style.left = pct24(srMin);
      $("timelineSun").style.width = pct24(Math.max(0, ssMin - srMin));
    }
    if ($("timelineOpen") && openMin !== null && closeMin !== null) {
      if (openMin <= closeMin) {
        $("timelineOpen").style.left = pct24(openMin);
        $("timelineOpen").style.width = pct24(Math.max(20, closeMin - openMin));
      } else {
        $("timelineOpen").style.left = pct24(openMin);
        $("timelineOpen").style.width = pct24(1440 - openMin);
      }
    }
    if ($("timelineNow")) {
      $("timelineNow").style.left = pct24(nowMin);
    }

    // Odpočet do další akce dvířek
    const badge = $("nextActionBadge");
    badge.classList.remove("quiet");
    if (d.mode === 2) {
      badge.textContent = "Ruční režim";
      badge.classList.add("quiet");
    } else if (d.mode === 3) {
      badge.textContent = "🔒 Zamčeno";
      badge.classList.add("quiet");
    } else if (openMin !== null && closeMin !== null) {
      let diffOpen = (openMin - nowMin + 1440) % 1440;
      let diffClose = (closeMin - nowMin + 1440) % 1440;
      if (diffOpen === 0) diffOpen = 1440;
      if (diffClose === 0) diffClose = 1440;
      const nextIsOpen = diffOpen < diffClose;
      const rem = nextIsOpen ? diffOpen : diffClose;
      badge.textContent = `${nextIsOpen ? "Otevře" : "Zavře"} za ${fmtDuration(rem)}`;
    }
  }

  function drawTempChart(d) {
    const canvas = $("tempChart");
    const ctx = canvas.getContext("2d");
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const W = rect.width;
    const H = rect.height;
    ctx.clearRect(0, 0, W, H);

    const pts = (d.tempHistory && d.tempHistory.length >= 2)
      ? d.tempHistory
      : [{ h: 0, v: d.temp || 12 }, { h: 12, v: d.temp || 12 }];

    const frostC = d.settings?.frostAlertC ?? 0;
    const heatC = d.settings?.heatAlertC ?? 33;
    $("chartFrostLbl").textContent = fmtNum(frostC);
    $("chartHeatLbl").textContent = fmtNum(heatC);

    // Rozsah osy Y zaokrouhlený na celé pětistupně, mráz je vždy vidět
    const vals = pts.map((p) => p.v);
    let lo = Math.floor((Math.min(...vals, frostC) - 1) / 5) * 5;
    let hi = Math.ceil((Math.max(...vals) + 1) / 5) * 5;
    if (hi - lo < 10) hi = lo + 10;
    const stepY = hi - lo > 30 ? 10 : 5;

    const col = {
      text: cssVar("--text-muted") || "#8ea998",
      grid: cssVar("--border") || "rgba(148,210,170,0.14)",
      night: cssVar("--sky") || "#38bdf8",
      accent: cssVar("--accent") || "#4ade80",
      card: cssVar("--bg-card") || "#14231b",
      cold: cssVar("--cold"),
      neg: cssVar("--neg")
    };

    const padL = 40, padR = 12, padT = 12, padB = 28;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const xOf = (i) => padL + (i / Math.max(1, pts.length - 1)) * plotW;
    const yOf = (v) => padT + (1 - (v - lo) / (hi - lo)) * plotH;

    // Noční pásy podle východu a západu slunce
    const srMin = parseHM(d.sunrise) ?? 390;
    const ssMin = parseHM(d.sunset) ?? 1140;
    const isNightHour = (h) => { const m = h * 60 + 30; return m < srMin || m >= ssMin; };
    const half = plotW / Math.max(1, pts.length - 1) / 2;
    ctx.fillStyle = col.night;
    let runStart = null;
    pts.forEach((p, i) => {
      const night = isNightHour(p.h);
      if (night && runStart === null) runStart = i;
      if ((!night || i === pts.length - 1) && runStart !== null) {
        const end = night ? i : i - 1;
        const x0 = Math.max(padL, xOf(runStart) - half);
        const x1 = Math.min(W - padR, xOf(end) + half);
        ctx.fillRect(x0, padT, x1 - x0, plotH);
        runStart = null;
      }
    });

    // Mřížka a popisky osy Y
    ctx.font = "12px 'JetBrains Mono', monospace";
    ctx.textBaseline = "middle";
    ctx.textAlign = "right";
    ctx.lineWidth = 1;
    for (let v = lo; v <= hi; v += stepY) {
      const y = Math.round(yOf(v)) + 0.5;
      ctx.strokeStyle = col.grid;
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
      ctx.fillStyle = col.text;
      ctx.fillText(`${fmtNum(v)}°`, padL - 8, y);
    }

    // Limity mrazu a horka
    const limitLine = (v, color) => {
      if (v < lo || v > hi) return;
      const y = Math.round(yOf(v)) + 0.5;
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.7;
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
      ctx.restore();
    };
    limitLine(frostC, col.cold);
    limitLine(heatC, col.neg);

    // Křivka teploty, plynulá a bez překmitů
    ctx.beginPath();
    pts.forEach((p, i) => {
      const x = xOf(i), y = yOf(p.v);
      if (i === 0) { ctx.moveTo(x, y); return; }
      const px = xOf(i - 1), py = yOf(pts[i - 1].v);
      const mx = (px + x) / 2;
      ctx.bezierCurveTo(mx, py, mx, y, x, y);
    });
    ctx.strokeStyle = col.accent;
    ctx.lineWidth = 2;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.stroke();

    // Aktuální hodnota
    const last = pts.length - 1;
    ctx.fillStyle = col.card;
    ctx.beginPath(); ctx.arc(xOf(last), yOf(pts[last].v), 6, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = col.accent;
    ctx.beginPath(); ctx.arc(xOf(last), yOf(pts[last].v), 4, 0, Math.PI * 2); ctx.fill();

    // Popisky osy X (každé 4 hodiny, počítáno od teď)
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = col.text;
    const every = W < 560 ? 6 : 4;
    pts.forEach((p, i) => {
      if ((last - i) % every !== 0) return;
      if (i !== last && xOf(last) - xOf(i) < 56) return;
      const label = `${String(p.h).padStart(2, "0")}:00`;
      ctx.textAlign = i === last ? "right" : i === 0 ? "left" : "center";
      ctx.fillText(label, i === last ? W - padR : xOf(i), H - 8);
    });
  }

  function renderLogs(events) {
    const list = $("eventList");
    const filtered = (events || []).slice().reverse().filter((e) => state.logFilter === "ALL" || e.k === state.logFilter);
    if (!filtered.length) {
      list.innerHTML = `<div class="event-item"><span class="event-time">--:--</span><span></span><span class="event-msg muted">V tomto filtru zatím nejsou žádné události</span></div>`;
      return;
    }
    const labels = { D: "Dvířka", I: "Systém", W: "Varování", E: "Chyba" };
    list.innerHTML = filtered.map((e) => `
      <div class="event-item">
        <span class="event-time">${escapeHtml(e.t)}</span>
        <span class="event-badge ${labels[e.k] ? e.k : "I"}">${labels[e.k] || "Systém"}</span>
        <span class="event-msg">${escapeHtml(e.m)}</span>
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
    $("lblSunriseOff").textContent = fmtSigned(s.sunriseOffsetMin);
    $("inSunsetOff").value = s.sunsetOffsetMin ?? 20;
    $("lblSunsetOff").textContent = fmtSigned(s.sunsetOffsetMin);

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
      stack.push(`<div class="banner info"><span>🎮 Demo simulátor — připojte své Arduino v rozbalovací sekci dole</span><button onclick="window.__openConnDrawer()">Připojit</button></div>`);
    }
    if (d.rtcHealthy === false) {
      stack.push(`<div class="banner override"><span>⚠️ Modul RTC DS3231 neodpovídá (zkontrolujte drátky SDA/SCL) — běží záložní hodiny.</span></div>`);
    }
    if (d.alertFrost) {
      stack.push(`<div class="banner frost"><span>❄️ Mráz v kurníku: <b>${fmtTemp(d.temp)} °C</b> — zkontrolujte napáječku!</span></div>`);
    }
    if (d.alertHeat) {
      stack.push(`<div class="banner heat"><span>🔥 Horko v kurníku: <b>${fmtTemp(d.temp)} °C</b> — doporučujeme vyvětrat!</span></div>`);
    }
    if (d.manualOverride) {
      stack.push(`<div class="banner override"><span>✋ Ruční zásah aktivní (automatika převezme řízení při dalším čase).</span><button id="btnClearOverrideInline">Vrátit AUTO</button></div>`);
    }
    $("alertStack").innerHTML = stack.join("");
    const clearBtn = $("btnClearOverrideInline");
    if (clearBtn) clearBtn.onclick = () => sendAction("control", { action: "clear_override" });
  }

  function render(d) {
    renderBanners(d);
    updateCoopSVG(d);
    updateSolarArc(d);

    // Stav dvířek
    const ds = Number(d.doorState);
    const moving = ds === 1 || ds === 3;
    const chip = $("doorStatusChip");
    chip.textContent = DOOR_TEXT[ds] || d.doorStateText || "Neznámý stav";
    chip.className = "status-chip " + (ds === 2 ? "open" : moving ? "moving" : ds >= 4 ? "stopped" : "");
    const pct = Math.max(0, Math.min(100, Number(d.doorPercent) || 0));
    $("doorAngleChip").textContent = `${d.currentAngle ?? 0}°`;
    $("doorPctLabel").textContent = `${pct}%`;
    const fill = $("doorProgressFill");
    fill.style.width = `${pct}%`;
    if ($("doorRingFg")) {
      const circ = 2 * Math.PI * 21; // ~131.95
      $("doorRingFg").style.strokeDasharray = circ.toFixed(1);
      $("doorRingFg").style.strokeDashoffset = (circ * (1 - pct / 100)).toFixed(1);
    }

    // Režimy & hlavičky rozbalovacích oken
    document.querySelectorAll(".mode-btn").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.mode) === Number(d.mode));
    });
    const modeLabel = MODE_TEXT[d.mode] || d.modeText || "AUTO";
    $("activeModeTag").textContent = `Režim ${modeLabel}`;
    if ($("sumControl")) $("sumControl").textContent = modeLabel;
    if ($("fwVerLabel")) $("fwVerLabel").textContent = d.version ? `v${d.version} · Chytrý kurník` : "Chytrý kurník";

    // Rozvrh
    if ($("effScheduleSummary")) {
      $("effScheduleSummary").textContent = `${d.effOpen || "--:--"} → ${d.effClose || "--:--"}`;
    }

    // Teplota + barevný posuvník + 24h průměr
    $("tempVal").textContent = `${fmtTemp(d.temp)}°`;
    $("tempMinVal").textContent = fmtTemp(d.tempMin ?? d.temp);
    $("tempMaxVal").textContent = fmtTemp(d.tempMax ?? d.temp);
    if ($("tempBarDot")) {
      const tPos = Math.max(4, Math.min(96, ((Number(d.temp) + 5) / 40) * 100));
      $("tempBarDot").style.left = `${tPos.toFixed(1)}%`;
    }
    const tTag = $("tempTag");
    if (d.alertFrost) { tTag.className = "tag cold"; tTag.textContent = "MRÁZ"; }
    else if (d.alertHeat) { tTag.className = "tag hot"; tTag.textContent = "HORKO"; }
    else { tTag.className = "tag ok"; tTag.textContent = "OK"; }

    if ($("tempAvgVal")) {
      const hist = d.tempHistory || [];
      if (hist.length) {
        const avg = hist.reduce((acc, p) => acc + Number(p.v || 0), 0) / hist.length;
        $("tempAvgVal").textContent = `${avg.toFixed(1)}°C`;
      } else {
        $("tempAvgVal").textContent = `${fmtTemp(d.temp)}°C`;
      }
    }

    // Čas & RTC
    $("timeVal").textContent = d.time || "--:--";
    $("dateVal").textContent = fmtDate(d.date);
    $("dstTag").textContent = d.isDST ? "CEST" : "CET";
    if ($("rtcHealthBadge")) {
      $("rtcHealthBadge").textContent = d.rtcHealthy === false ? "Záloha" : "RTC OK";
      $("rtcHealthBadge").style.color = d.rtcHealthy === false ? "var(--amber)" : "var(--accent)";
    }

    // Síť Arduina + 4-sloupcový Wi-Fi indikátor & Cloud badge
    $("ipLabel").textContent = d.ip || "–";
    const rssi = Number(d.wifiRssi);
    $("rssiVal").textContent = rssi ? `${rssi} dBm` : "–";
    let barsOn = 0, barCls = "weak", qualTxt = "Wi-Fi signál";
    if (rssi) {
      if (rssi >= -58)      { barsOn = 4; barCls = "good"; qualTxt = "Výborný signál"; }
      else if (rssi >= -68) { barsOn = 3; barCls = "good"; qualTxt = "Dobrý signál"; }
      else if (rssi >= -78) { barsOn = 2; barCls = "mid";  qualTxt = "Střední signál"; }
      else                  { barsOn = 1; barCls = "weak"; qualTxt = "Slabý signál"; }
    }
    if ($("rssiQual")) $("rssiQual").textContent = qualTxt;
    if ($("wifiBars")) {
      $("wifiBars").className = `wifi-bars ${barCls}`;
      $("wifiBars").querySelectorAll("span").forEach((sp, idx) => sp.classList.toggle("on", idx < barsOn));
    }

    const cloud = $("cloudVal");
    cloud.textContent = d.cloudConnected ? "ONLINE" : "OFFLINE";
    cloud.style.color = d.cloudConnected ? "var(--accent)" : "var(--danger)";
    if ($("cloudBadgeBox")) {
      $("cloudBadgeBox").className = `ico-badge ${d.cloudConnected ? "green" : "red"}`;
    }
    $("cyclesVal").textContent = d.totalCycles ?? 0;
    $("uptimeVal").textContent = fmtUptime(d.uptimeSec);

    const sunStr = `${d.sunrise || "--:--"}–${d.sunset || "--:--"}`;
    if ($("sunBriefVal")) $("sunBriefVal").textContent = sunStr;
    if ($("sumSun")) $("sumSun").textContent = sunStr;
    if ($("sumHw") && d.settings) $("sumHw").textContent = `${d.settings.angleClosed ?? 0}°–${d.settings.angleOpen ?? 120}°`;
    if ($("sumLogs")) $("sumLogs").textContent = String((d.events || []).length);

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
      toast("Odemčeno, ovládání je povolené");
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
    const themeIcon = (t) => { $("btnTheme").innerHTML = icon(t === "dark" ? "sun" : "moon"); };
    themeIcon(savedTheme);
    $("btnTheme").onclick = () => {
      const cur = document.documentElement.getAttribute("data-theme");
      const next = cur === "dark" ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", next);
      localStorage.setItem("kurnik_theme", next);
      themeIcon(next);
      if (state.data) drawTempChart(state.data);
    };

    $("btnRefresh").onclick = () => { fetchStatus(); toast("Data obnovena"); };
    $("connPill").onclick = openConnDrawer;
    if ($("ipLabel")) {
      $("ipLabel").onclick = () => {
        const ip = $("ipLabel").textContent;
        if (ip && ip !== "--" && ip !== "–" && navigator.clipboard) {
          navigator.clipboard.writeText(ip).then(() => toast(`IP zkopírována: ${ip}`)).catch(() => {});
        }
      };
    }

    // Ovládací tlačítka dveří (v rozbalovacím okně)
    $("btnOpen").onclick = () => sendAction("control", { action: "open" });
    $("btnClose").onclick = () => sendAction("control", { action: "close" });
    $("btnStop").onclick = () => sendAction("control", { action: "stop" });
    $("btnSyncNtp").onclick = () => sendAction("control", { action: "sync" });
    $("btnResetMinMax").onclick = () => sendAction("control", { action: "reset_minmax" });
    $("btnTestCycle").onclick = () => sendAction("control", { action: "test" });
    $("btnToggleRelay").onclick = () => sendAction("control", { action: "toggle_relay" });
    if ($("btnTestNotify")) $("btnTestNotify").onclick = () => sendAction("test_notify", {});

    // Rychlé uložení rozvrhu z hlavní karty
    if ($("btnSaveQuickSchedule")) {
      $("btnSaveQuickSchedule").onclick = () => {
        const [oh, om] = $("inOpenTime").value.split(":").map(Number);
        const [ch, cm] = $("inCloseTime").value.split(":").map(Number);
        state.isEditingForm = false;
        sendAction("settings", {
          openHour: oh, openMinute: om,
          closeHour: ch, closeMinute: cm
        });
      };
    }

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
      if (!navigator.geolocation) { toast("Prohlížeč nepodporuje zjištění polohy", "err"); return; }
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          $("inLat").value = pos.coords.latitude.toFixed(4);
          $("inLon").value = pos.coords.longitude.toFixed(4);
          toast("Poloha načtena");
        },
        () => toast("Přístup k poloze byl zamítnut", "err")
      );
    };

    // Živé labely sliderů
    $("inSunriseOff").oninput = (e) => { $("lblSunriseOff").textContent = fmtSigned(e.target.value); };
    $("inSunsetOff").oninput = (e) => { $("lblSunsetOff").textContent = fmtSigned(e.target.value); };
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
        toast(`Připojení: ${card.querySelector(".conn-title").textContent}`);
      };
    });
    $("btnSaveFirebase").onclick = () => {
      const url = normalizeFbUrl($("inFbUrl").value);
      const key = $("inFbKey").value.trim();
      if (!url || !key) {
        toast("Vyplňte Database URL i tajný klíč", "err");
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
      toast("Připojuji přes Firebase");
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
