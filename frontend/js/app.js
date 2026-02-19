const API_BASE = "";

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

function setLoading(show) {
  $("#loading").style.display = show ? "flex" : "none";
}

async function api(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { "Content-Type": "application/json", ...options.headers },
    ...options,
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

/* ---------- lightweight in-memory cache (30 s TTL) ---------- */
const _cache = {};
const CACHE_TTL = 30_000; // 30 seconds

function cachedApi(path) {
  const now = Date.now();
  const entry = _cache[path];
  // Return cached promise if still fresh
  if (entry && now - entry.ts < CACHE_TTL) return entry.promise;
  // Otherwise fetch, store the promise, and cache the result
  const promise = api(path).then((data) => {
    _cache[path].data = data;
    return data;
  }).catch((err) => {
    delete _cache[path]; // evict on error so next call retries
    throw err;
  });
  _cache[path] = { promise, ts: now, data: null };
  return promise;
}

function invalidateCache(path) {
  if (path) delete _cache[path];
  else Object.keys(_cache).forEach((k) => delete _cache[k]);
}

/* ✅ FIXED — NO TIMEZONE CONVERSION */
function formatDateTime(date, time) {
  if (!date || !time) return "—";

  const [year, month, day] = date.split("-");
  let [hour, minute] = time.split(":");

  hour = parseInt(hour);
  const ampm = hour >= 12 ? "PM" : "AM";
  hour = hour % 12 || 12;

  return `${day}/${month}/${year}, ${hour}:${minute} ${ampm}`;
}

function formatDateOnly(d) {
  if (!d) return "—";
  const [year, month, day] = d.split("-");
  return `${day}/${month}/${year}`;
}

function escapeHtml(s) {
  if (!s) return "";
  const div = document.createElement("div");
  div.textContent = s;
  return div.innerHTML;
}

function normalizeAppointment(a) {
  // Support multiple possible payload shapes from backend
  const result = Object.assign({}, a);

  // If API returns a combined datetime like 2026-02-21T05:30:00
  const dt = a.datetime || a.date_time || a.dateTime || a.appointment_datetime;
  if (dt && typeof dt === "string" && dt.includes("T")) {
    const [d, t] = dt.split("T");
    result._date = d;
    // strip timezone or milliseconds
    result._time = t.split("+")[0].split(".")[0];
  } else {
    result._date = a.appointment_date || a.date || a._date || null;
    result._time = a.appointment_time || a.time || a._time || null;
  }

  result._purpose = a.purpose || a.reason || a.description || "";

  return result;
}

/* ---------------- DASHBOARD ---------------- */
async function loadDashboard() {
  // Use lightweight local skeletons rather than global overlay for perceived speed
  try {
    const t0 = performance.now();
    // show skeletons
    $("#stat-users").classList.add("skeleton");
    $("#stat-appointments").classList.add("skeleton");
    $("#stat-booked").classList.add("skeleton");
    $("#stat-cancelled").classList.add("skeleton");
    const pills = $("#status-pills");
    pills.innerHTML = `<div class="skeleton-block skeleton" style="width:180px;height:18px;border-radius:8px"></div>`;

    const stats = await cachedApi("/stats");
    const t1 = performance.now();
    console.log(`loadDashboard: ${Math.round(t1 - t0)}ms`);

    $("#stat-users").classList.remove("skeleton");
    $("#stat-appointments").classList.remove("skeleton");
    $("#stat-booked").classList.remove("skeleton");
    $("#stat-cancelled").classList.remove("skeleton");

    $("#stat-users").textContent = stats.total_users;
    $("#stat-appointments").textContent = stats.total_appointments;
    $("#stat-booked").textContent = stats.booked;
    $("#stat-cancelled").textContent = stats.cancelled;

    pills.innerHTML = "";
    if (stats.booked)
      pills.innerHTML += `<span class="status-pill booked">Scheduled: ${stats.booked}</span>`;

    if (stats.cancelled)
      pills.innerHTML += `<span class="status-pill cancelled">Cancelled: ${stats.cancelled}</span>`;

    if (!stats.booked && !stats.cancelled)
      pills.innerHTML = `<span class="empty-state">No appointments yet</span>`;
  } catch (err) {
    console.error(err);
    $("#stat-users").classList.remove("skeleton");
    $("#stat-users").textContent = "Error";
  }
}

/* ---------------- APPOINTMENTS ---------------- */

let currentStatus = "all";

async function loadAppointments() {
  // Use local skeleton instead of global overlay for faster perceived load
  try {
    const t0 = performance.now();
    const statusParam = currentStatus === "all" ? "" : `?status=${currentStatus}`;
    const list = $("#appointments-list");
    $("#appointments-count").textContent = "—";

    // show a few skeleton appointment blocks
    list.innerHTML = Array.from({ length: 3 })
      .map(() => `<div class="appt-skeleton"><div style="height:14px;width:120px" class="skeleton skeleton-block"></div><div style="height:12px;width:60%" class="skeleton skeleton-block"></div><div style="height:12px;width:40%" class="skeleton skeleton-block"></div></div>`)
      .join("");

    const appointments = await cachedApi(`/appointments${statusParam}`);
    const t1 = performance.now();
    console.log(`loadAppointments: ${Math.round(t1 - t0)}ms`);

    $("#appointments-count").textContent = appointments.length;

    if (!appointments.length) {
      list.innerHTML = `<div class="empty-state"><p>No appointments found.</p></div>`;
      return;
    }

    list.innerHTML = appointments
      .map((aRaw) => {
        const a = normalizeAppointment(aRaw);
        return `
      <div class="appointment-card">
        <div class="appointment-header">
          <span class="appointment-id">APT-${a.id}</span>
        </div>
        <div class="appointment-body">
          <div class="appointment-row"><span class="label">Member:</span> ${escapeHtml(a.user_name || a.name || "—")}</div>
          <div class="appointment-row"><span class="label">Date/Time:</span> ${formatDateTime(a._date, a._time)}</div>
          <div class="appointment-row"><span class="label">Reason:</span> ${escapeHtml(a._purpose || "-")}</div>
          <span class="status-pill ${a.status ? a.status.toLowerCase() : "unknown"}">${a.status || "—"}</span>
        </div>
        ${(a.status || "").toUpperCase() === "BOOKED"
            ? `<div class="appointment-actions">
                <button class="btn btn-danger" onclick="cancelAppointmentFromList(${a.id})">Cancel</button>
               </div>`
            : ""
          }
      </div>`;
      })
      .join("");
  } catch (e) {
    console.error(e);
    $("#appointments-list").innerHTML = `<div class="empty-state"><p>Failed to load appointments.</p></div>`;
  }
}

async function cancelAppointmentFromList(id) {
  if (!confirm("Cancel this appointment?")) return;

  setLoading(true);
  try {
    await api(`/cancel/${id}`, { method: "PUT" });
    // Invalidate caches so fresh data is fetched after mutation
    invalidateCache();
    loadAppointments();
  } finally {
    setLoading(false);
  }
}

/* ---------------- FILTER TABS ---------------- */

function initFilterTabs() {
  $$(".filter-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      $$(".filter-tab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      currentStatus = btn.dataset.status;
      loadAppointments();
    });
  });
}

/* ---------------- INIT ---------------- */

document.addEventListener("DOMContentLoaded", () => {
  initFilterTabs();
  initNavigation();

  // Prefetch ALL data sources in parallel so every page is instant
  cachedApi("/stats");
  cachedApi("/appointments");
  cachedApi("/users");

  // show page based on hash (default dashboard)
  const pageFromHash = location.hash.replace("#", "") || "dashboard";
  showPage(pageFromHash);

  initAssistantChatLazy();
});

function initAssistantChatLazy() {
  const toggle = document.getElementById("chat-toggle");
  if (!toggle) return;
  const lazyOpen = function () {
    toggle.removeEventListener("click", lazyOpen);
    initAssistantChat();
    // open once after full init
    setTimeout(() => toggle.click(), 10);
  };
  toggle.addEventListener("click", lazyOpen);
}

/* ---------------- NAVIGATION / MEMBERS ---------------- */
function initNavigation() {
  // nav links
  $$(".nav-link").forEach((link) => {
    link.addEventListener("click", (e) => {
      e.preventDefault();
      const page = link.dataset.page || (link.getAttribute("href") || "").replace("#", "") || "dashboard";
      location.hash = page;
      showPage(page);
    });
  });

  window.addEventListener("hashchange", () => {
    const page = location.hash.replace("#", "") || "dashboard";
    showPage(page);
  });
}

/* ---------------- ASSISTANT CHAT ---------------- */
function initAssistantChat() {
  const toggle = document.getElementById("chat-toggle");
  const panel = document.getElementById("chat-panel");
  const messages = document.getElementById("chat-messages");
  const sendBtn = document.getElementById("chat-send");
  const bottomInput = document.getElementById("chat-input");
  const setIdentityBtn = document.getElementById("chat-set-identity");
  const nameInput = document.getElementById("chat-name");
  const dobInput = document.getElementById("chat-dob");

  if (!toggle || !panel) return;

  let conversation_history = [];
  // conversation history

  toggle.addEventListener("click", () => {
    panel.hidden = !panel.hidden;
    // animate open/close by toggling class
    if (!panel.hidden) panel.classList.add("open");
    else panel.classList.remove("open");
    if (!panel.hidden) {
      // focus the bottom input
      const bottomInput = document.querySelectorAll("#chat-input")[1];
      if (bottomInput) bottomInput.focus();
    }
  });

  // handle Lookup (name + dob) to request DB lookup
  setIdentityBtn.addEventListener("click", async () => {
    const name = (nameInput.value || "").trim();
    const dob = (dobInput.value || "").trim();
    if (!name || !dob) {
      appendMessage("Assistant", "Please provide both name and date of birth (YYYY-MM-DD).", "assistant");
      return;
    }

    // show user identity in chat
    appendMessage("You", `${name} • ${dob}`, "user");

    // send lookup request to backend with user_identity
    try {
      const payload = { message: `Lookup appointments for ${name}`, conversation_history, user_identity: { name, dateofbirth: dob } };
      const res = await api("/assistant/chat", {
        method: "POST",
        body: JSON.stringify(payload),
      });

      const assistantText = res.response || "";
      appendMessage("Assistant", assistantText, "assistant");

      // if structured user_data present, render appointments in panel (below messages)
      if (res.user_data && res.user_data.found) {
        const ud = res.user_data;
        const block = document.createElement("div");
        block.className = "chat-assistant-data";
        block.style.padding = "0.5rem";
        block.innerHTML = `<strong>Appointments (${ud.total_appointments})</strong>`;
        if (ud.total_appointments > 0) {
          ud.appointments.forEach((a) => {
            const li = document.createElement("div");
            li.style.marginTop = "0.5rem";
            li.innerHTML = `ID: ${a.id} — ${a.date} ${a.time} — ${a.purpose} — ${a.status}`;
            block.appendChild(li);
          });
        }
        messages.appendChild(block);
        messages.scrollTop = messages.scrollHeight;
      }
    } catch (err) {
      appendMessage("Assistant", "Lookup failed.", "assistant");
      console.error(err);
    }
  });

  // send from the input

  // send from the input
  if (sendBtn) {
    sendBtn.addEventListener("click", async () => {
      await handleSend(bottomInput, conversation_history, messages);
    });
  }

  if (bottomInput) {
    bottomInput.addEventListener("keydown", async (e) => {
      if (e.key === "Enter") await handleSend(bottomInput, conversation_history, messages);
    });
  }

  function appendMessage(author, text, cls) {
    const el = document.createElement("div");
    el.className = `chat-msg ${cls}`;
    el.innerHTML = `<div class="chat-author">${escapeHtml(author)}</div><div class="chat-text">${escapeHtml(text)}</div>`;
    messages.appendChild(el);
    messages.scrollTop = messages.scrollHeight;
  }

  async function handleSend(inputEl, history, messagesEl) {
    const text = (inputEl.value || "").trim();
    if (!text) return;

    // push user message
    history.push({ role: "user", content: text });
    appendMessage("You", text, "user");
    inputEl.value = "";

    // send to backend
    try {
      const payload = { message: text, conversation_history: history };
      const res = await api("/assistant/chat", {
        method: "POST",
        body: JSON.stringify(payload),
      });

      const assistantText = res.response || (res.data && res.data.response) || "No response";
      appendMessage("Assistant", assistantText, "assistant");

      // if structured user_data present, render appointments in panel (below messages)
      if (res.user_data && res.user_data.found) {
        const ud = res.user_data;
        const block = document.createElement("div");
        block.className = "chat-assistant-data";
        block.style.padding = "0.5rem";
        block.style.marginTop = "0.5rem";
        block.style.background = "#f0f9ff";
        block.style.borderLeft = "3px solid #0ea5e9";
        block.innerHTML = `<strong style="color:#0284c7">📋 Appointments (${ud.total_appointments})</strong>`;
        if (ud.total_appointments > 0) {
          ud.appointments.forEach((a) => {
            const li = document.createElement("div");
            li.style.marginTop = "0.5rem";
            li.style.fontSize = "0.85rem";
            li.style.padding = "0.5rem";
            li.style.background = "#fff";
            li.style.borderRadius = "4px";
            li.innerHTML = `<div><strong>ID:</strong> ${a.id}</div><div><strong>Date/Time:</strong> ${a.date} ${a.time}</div><div><strong>Purpose:</strong> ${a.purpose}</div><div><strong>Status:</strong> ${a.status}</div>`;
            block.appendChild(li);
          });
        }
        messages.appendChild(block);
        messages.scrollTop = messages.scrollHeight;
      }

      // update local conversation history with assistant reply
      if (res.conversation_history) {
        conversation_history = res.conversation_history;
      } else {
        history.push({ role: "assistant", content: assistantText });
      }
    } catch (err) {
      appendMessage("Assistant", "Failed to reach assistant.", "assistant");
      console.error(err);
    }
  }
}

function showPage(page) {
  $$(".page").forEach((p) => p.classList.remove("active"));
  const el = document.getElementById(`${page}-page`);
  if (el) el.classList.add("active");

  // update nav active
  $$(".nav-link").forEach((n) => n.classList.toggle("active", n.dataset.page === page));

  // trigger page-specific loads
  if (page === "dashboard") loadDashboard();
  if (page === "appointments") loadAppointments();
  if (page === "members") loadMembers();
}

async function loadMembers() {
  // Use local skeletons to avoid blocking the whole UI
  try {
    const t0 = performance.now();
    const list = $("#members-list");
    const count = $("#members-count");
    count.textContent = `Members (—)`;

    // show a few skeleton member cards while loading
    list.innerHTML = Array.from({ length: 4 })
      .map(() => `<div class="member-card appt-skeleton"><div style="height:12px;width:48px" class="skeleton"></div><div style="margin-left:12px"><div style="height:12px;width:140px" class="skeleton skeleton-block"></div><div style="height:10px;width:80px;margin-top:6px" class="skeleton skeleton-block"></div></div></div>`)
      .join("");

    const users = await cachedApi("/users");
    const t1 = performance.now();
    console.log(`loadMembers: ${Math.round(t1 - t0)}ms`);

    count.textContent = `Members (${users.length})`;

    if (!users.length) {
      list.innerHTML = `<div class="empty-state"><p>No members found.</p></div>`;
      return;
    }

    list.innerHTML = users
      .map(
        (u) => `
      <a href="#member-${u.id}" class="member-card" data-id="${u.id}">
        <div class="member-card-left">
          <div class="member-avatar">${escapeHtml((u.name || "").charAt(0).toUpperCase())}</div>
          <div class="member-info">
            <h3>${escapeHtml(u.name)}</h3>
            <span>${formatDateOnly(u.dateofbirth)}</span>
          </div>
        </div>
        <div class="member-card-right">
          <span class="member-stats">View</span>
        </div>
      </a>
    `
      )
      .join("");

    // attach click handlers
    $$(".member-card").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.preventDefault();
        const id = el.dataset.id;
        history.replaceState(null, "", `#member-${id}`);
        showMemberDetail(id);
      });
    });
  } catch (err) {
    console.error(err);
    $("#members-list").innerHTML = `<div class="empty-state"><p>Failed to load members.</p></div>`;
  }
}

async function showMemberDetail(id) {
  setLoading(true);
  try {
    const user = await api(`/users/${id}`);
    // switch to member detail page
    $$(".page").forEach((p) => p.classList.remove("active"));
    document.getElementById("member-detail-page").classList.add("active");

    // populate profile
    const profile = $("#member-profile");
    profile.innerHTML = `
      <div class="profile-header">
        <div class="profile-avatar">${escapeHtml((user.name || "").charAt(0).toUpperCase())}</div>
        <div class="profile-details">
          <h2>${escapeHtml(user.name)}</h2>
          <div class="profile-meta">DOB: ${formatDateOnly(user.dateofbirth)}</div>
        </div>
      </div>
    `;

    // appointments
    const appts = user.appointments || [];
    $("#member-appointments-count").textContent = appts.length;
    const apptList = $("#member-appointments-list");
    if (!appts.length) {
      apptList.innerHTML = `<div class="empty-state"><p>No appointments for this member.</p></div>`;
    } else {
      apptList.innerHTML = appts
        .map((a) => {
          const n = normalizeAppointment(a);
          return `
            <div class="appointment-card">
              <div class="appointment-header">
                <span class="appointment-id">APT-${a.id}</span>
                <span class="status-pill ${a.status.toLowerCase()}">${a.status}</span>
              </div>
              <div class="appointment-body">
                <div class="appointment-row"><span class="label">Date/Time:</span> ${formatDateTime(n._date, n._time)}</div>
                <div class="appointment-row"><span class="label">Reason:</span> ${escapeHtml(n._purpose || "-")}</div>
              </div>
            </div>
          `;
        })
        .join("");
    }

    // back link
    $("#back-to-members").addEventListener("click", (e) => {
      e.preventDefault();
      history.replaceState(null, "", "#members");
      showPage("members");
    });
  } catch (err) {
    console.error(err);
    document.getElementById("member-profile").innerHTML = `<div class="empty-state"><p>Failed to load member.</p></div>`;
  } finally {
    setLoading(false);
  }
}
