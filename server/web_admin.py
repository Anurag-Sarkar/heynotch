"""
A small settings page served by the Notch server:   http://localhost:8765/mcp
Add an MCP server, test it, pick which tools Haiku may use, turn it on or off.

Safety: by default the page only works from the computer running the server.
Set ADMIN_PIN in .env to also allow it from your phone or laptop on the same Wi-Fi.
"""

import os

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse
from pydantic import BaseModel

import config
import mcp_client
import mcp_store

router = APIRouter()


_PROXY_HEADERS = ("x-forwarded-for", "x-real-ip", "forwarded", "cf-connecting-ip", "cf-ray")
_bad_pins: dict[str, list[float]] = {}     # who typed a wrong PIN, and when (guessing a short PIN takes many tries)


def _who(request: Request) -> str:
    """The visitor's address: through a tunnel everyone arrives as 127.0.0.1, so use the address the tunnel reports."""
    return (request.headers.get("cf-connecting-ip") or request.headers.get("x-forwarded-for", "").split(",")[0].strip()
            or (request.client.host if request.client else "?"))


def _allowed(request: Request):
    import hmac
    import time
    pin = config.ADMIN_PIN
    sent = request.headers.get("x-admin-pin") or request.query_params.get("pin") or ""
    if pin and sent:
        who, now = _who(request), time.time()
        recent = [t for t in _bad_pins.get(who, []) if now - t < 300]
        if len(recent) >= 10:
            raise HTTPException(429, "Too many wrong PINs. Wait 5 minutes.")
        if hmac.compare_digest(sent.encode(), pin.encode()):
            return
        _bad_pins[who] = recent + [now]
        if len(_bad_pins) > 1000:                                    # don't grow forever
            _bad_pins.clear()
    proxied = any(h in request.headers for h in _PROXY_HEADERS)   # came from the internet through the tunnel
    if not pin and not proxied and request.client and request.client.host in ("127.0.0.1", "::1", "localhost"):
        return
    raise HTTPException(401, "Open this page on the server computer, or set ADMIN_PIN in .env and enter it.")


class TestBody(BaseModel):
    url: str
    token: str = ""
    name: str = ""


class SaveBody(BaseModel):
    name: str
    url: str
    token: str = ""
    tools: list[str] = []
    enabled: bool = True


@router.get("/api/mcp")
async def list_servers(request: Request):
    _allowed(request)
    from_env = {s["name"] for s in config.MCP_SERVERS}
    page = [{**{k: v for k, v in s.items() if k != "token"}, "has_token": bool(s.get("token")), "source": "page"}
            for s in mcp_store.load()]
    env = [{"name": s["name"], "url": s["url"], "tools": s["tools"], "enabled": True,
            "has_token": bool(s["token"]), "source": ".env"} for s in config.MCP_SERVERS
           if s["name"] not in {p["name"] for p in page}]
    for s in page + env:              # live connection status from Notch's own MCP connections
        conn = mcp_client._servers.get(s["name"])
        s["status"] = ("connected" if conn and conn.ready.is_set() else
                       f"not connected: {conn.error}" if conn and conn.error else
                       "connecting" if conn else "off")
    return {"servers": page + env, "env_names": sorted(from_env)}


@router.post("/api/mcp/test")
async def test_server(body: TestBody, request: Request):
    _allowed(request)
    token = body.token
    if not token and body.name:   # re-testing a saved server: use its stored token
        token = next((s.get("token", "") for s in mcp_store.load() if s["name"] == mcp_store.slug(body.name)), "")
    return await mcp_store.check(body.url, token)


@router.post("/api/mcp")
async def save_server(body: SaveBody, request: Request):
    _allowed(request)
    entry = mcp_store.upsert(body.name, body.url, body.token, body.tools, body.enabled)
    return {"saved": entry["name"]}


@router.delete("/api/mcp/{name}")
async def delete_server(name: str, request: Request):
    _allowed(request)
    mcp_store.remove(name)
    return {"removed": name}


@router.get("/mcp", include_in_schema=False)
async def page():
    from fastapi.responses import RedirectResponse
    return RedirectResponse("/admin#apps", 302)            # replaced by the admin page


PAGE = """<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Notch · Connected apps</title>
<style>
  :root { --bg:#0f1115; --card:#181b22; --line:#2a2f3a; --text:#e8eaf0; --dim:#9aa3b2; --accent:#7cc4ff; --ok:#5fd38d; --bad:#ff7a7a; --warn:#ffcc66; }
  * { box-sizing:border-box } body { margin:0; font:15px/1.45 system-ui,-apple-system,Segoe UI,sans-serif; background:var(--bg); color:var(--text) }
  main { max-width:760px; margin:0 auto; padding:28px 18px 60px }
  h1 { font-size:22px; margin:0 0 4px } .sub { color:var(--dim); margin:0 0 24px }
  .card { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:16px; margin-bottom:14px }
  label { display:block; font-size:13px; color:var(--dim); margin:10px 0 4px }
  input[type=text], input[type=password] { width:100%; padding:9px 10px; border-radius:8px; border:1px solid var(--line); background:#0c0e12; color:var(--text); font:inherit }
  button { padding:8px 14px; border-radius:8px; border:1px solid var(--line); background:#222734; color:var(--text); font:inherit; cursor:pointer }
  button.primary { background:var(--accent); color:#06131f; border-color:var(--accent); font-weight:600 }
  button.danger { color:var(--bad) } button:disabled { opacity:.5; cursor:default }
  .row { display:flex; gap:8px; flex-wrap:wrap; align-items:center; margin-top:12px }
  .head { display:flex; justify-content:space-between; align-items:center; gap:10px }
  .name { font-weight:600; font-size:16px } .url { color:var(--dim); font-size:13px; word-break:break-all }
  .pill { font-size:12px; padding:2px 8px; border-radius:99px; border:1px solid var(--line); color:var(--dim) }
  .pill.on { color:var(--ok); border-color:var(--ok) }
  .msg { margin-top:10px; font-size:14px } .ok { color:var(--ok) } .bad { color:var(--bad) } .warn { color:var(--warn) }
  .tools { margin-top:10px; border-top:1px solid var(--line); padding-top:8px; max-height:280px; overflow:auto }
  .tool { display:flex; gap:8px; padding:5px 0; align-items:flex-start } .tool small { color:var(--dim); display:block }
  .tool input { margin-top:4px }
</style></head><body><main>
<h1>Connected apps</h1>
<p class="sub">MCP servers Notch's brain can use directly. Changes apply to the next thing you say.</p>

<div class="card">
  <div class="name">Add an app</div>
  <label>Name (what Notch calls it)</label><input id="n" type="text" placeholder="kokoon">
  <label>MCP server address</label><input id="u" type="text" placeholder="https://example.com/mcp">
  <label>Token (Bearer), if it needs one</label><input id="t" type="password" placeholder="leave empty if none">
  <div class="row"><button class="primary" id="testBtn">Check connection</button></div>
  <div id="result"></div>
</div>

<div id="list"></div>
</main>
<script>
let PIN = localStorage.getItem("notchPin") || "";
async function api(method, path, body) {
  const sent = PIN;
  const r = await fetch(path, { method, headers: { "Content-Type": "application/json", "X-Admin-Pin": PIN },
                                body: body ? JSON.stringify(body) : undefined });
  if (r.status === 401) {
    if (PIN && PIN !== sent) return api(method, path, body);   // another request already got the new PIN
    const p = (prompt("Enter the ADMIN_PIN from the server's .env") || "").trim();
    if (p) { PIN = p; localStorage.setItem("notchPin", p); return api(method, path, body); }
    throw new Error("Not allowed from this device");
  }
  return r.json();
}
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));

function toolsBox(tools, picked) {
  const all = !picked || picked.length === 0;
  return `<div class="tools">${tools.map(t => `<label class="tool"><input type="checkbox" value="${esc(t.name)}"
    ${all || picked.includes(t.name) ? "checked" : ""}><span>${esc(t.name)}<small>${esc(t.description)}</small></span></label>`).join("")}</div>`;
}
const pickedIn = el => [...el.querySelectorAll(".tools input:checked")].map(i => i.value);
const allIn = el => el.querySelectorAll(".tools input").length;

function showCheck(el, res, picked = null) {
  let h = "";
  if (res.ok) h += `<div class="msg ok">Connected: ${res.tools.length} tools found. Untick any Notch shouldn't use.</div>`;
  else h += `<div class="msg bad">Couldn't connect: ${esc(res.error)}</div>`;
  if (res.warning) h += `<div class="msg warn">Heads up: ${esc(res.warning)}</div>`;
  if (res.ok) h += toolsBox(res.tools, picked);
  el.innerHTML = h;
}

document.getElementById("testBtn").onclick = async () => {
  const name = n.value.trim(), url = u.value.trim(), token = t.value.trim(), box = document.getElementById("result");
  if (!name || !url) { box.innerHTML = `<div class="msg bad">Add a name and an address first.</div>`; return; }
  box.innerHTML = `<div class="msg">Checking…</div>`;
  const res = await api("POST", "/api/mcp/test", { url, token });
  showCheck(box, res);
  if (res.ok) {
    box.insertAdjacentHTML("beforeend", `<div class="row"><button class="primary" id="saveNew">Save and turn on</button></div>`);
    document.getElementById("saveNew").onclick = async () => {
      const picked = pickedIn(box);
      if (!picked.length) { alert("Pick at least one tool."); return; }
      await api("POST", "/api/mcp", { name, url, token, tools: picked.length === allIn(box) ? [] : picked, enabled: true });
      n.value = u.value = t.value = ""; box.innerHTML = `<div class="msg ok">Saved. Notch connects on the next thing you say.</div>`;
      load();
    };
  }
};

async function load() {
  const { servers } = await api("GET", "/api/mcp");
  const list = document.getElementById("list");
  if (!servers.length) { list.innerHTML = `<p class="sub">No apps connected yet.</p>`; return; }
  list.innerHTML = servers.map((s, i) => `
    <div class="card" data-i="${i}">
      <div class="head"><div><div class="name">${esc(s.name)}</div><div class="url">${esc(s.url)}</div></div>
        <span class="pill ${s.status === "connected" ? "on" : ""}">${s.enabled ? esc(s.status) : "Off"}${s.source === ".env" ? " · from .env" : ""}</span></div>
      <div class="msg" style="color:var(--dim)">${s.tools && s.tools.length ? "Allowed tools: " + s.tools.map(esc).join(", ") : "All tools allowed"}${s.has_token ? " · token saved" : ""}</div>
      <div class="row"><button data-act="reload">Reload tools</button></div>
      ${s.source === ".env" ? `<div class="msg" style="color:var(--dim)">Set in .env. Edit it there.</div>` : `
      <div class="row">
        <button data-act="check">Check & choose tools</button>
        <button data-act="toggle">${s.enabled ? "Turn off" : "Turn on"}</button>
        <button class="danger" data-act="remove">Remove</button>
      </div>`}
      <div class="out"></div>
    </div>`).join("");
  list.querySelectorAll(".card").forEach(card => {
    const s = servers[card.dataset.i], out = card.querySelector(".out");
    card.querySelectorAll("button[data-act]").forEach(b => b.onclick = async () => {
      if (b.dataset.act === "reload") { out.innerHTML = `<div class="msg">Reconnecting and fetching tools…</div>`;
        await api("POST", "/api/mcp/" + s.name + "/reload"); setTimeout(load, 3000); }
      if (b.dataset.act === "remove") { if (confirm(`Remove ${s.name}?`)) { await api("DELETE", "/api/mcp/" + s.name); load(); } }
      if (b.dataset.act === "toggle") { await api("POST", "/api/mcp", { name: s.name, url: s.url, tools: s.tools, enabled: !s.enabled }); load(); }
      if (b.dataset.act === "check") {
        out.innerHTML = `<div class="msg">Checking…</div>`;
        const res = await api("POST", "/api/mcp/test", { url: s.url, name: s.name });
        showCheck(out, res, s.tools);
        if (res.ok) {
          out.insertAdjacentHTML("beforeend", `<div class="row"><button class="primary">Save tool choice</button></div>`);
          out.querySelector("button.primary").onclick = async () => {
            const picked = pickedIn(out);
            if (!picked.length) { alert("Pick at least one tool, or use Turn off instead."); return; }
            await api("POST", "/api/mcp", { name: s.name, url: s.url, tools: picked.length === allIn(out) ? [] : picked, enabled: s.enabled });
            load();
          };
        }
      }
    });
  });
}
load();
</script></body></html>"""


# ---------------- activity / debug page ----------------

import activity     # noqa: E402
import claude_jobs  # noqa: E402
import hub          # noqa: E402


@router.get("/api/activity")
async def activity_feed(request: Request, since: float = 0):
    _allowed(request)
    apps = [{"name": s.name, "ready": s.ready.is_set(), "error": s.error, "tools": len(s.tools)}
            for s in mcp_client._servers.values()]
    jobs = [{"id": i, "task": j["task"][:120], "status": j["status"]} for i, j in claude_jobs.jobs.items()]
    return {"items": [e for e in activity.recent if e["t"] > since],
            "status": {"device": bool(hub.clients), "apps": apps, "vad": activity.status.get("vad"), "jobs": jobs[-8:],
                       "cost": activity.status.get("cost", "nothing yet")}}


@router.get("/api/claude_jobs/{job_id}")
async def claude_job_log(job_id: int, request: Request):
    _allowed(request)
    try:
        with open(os.path.join(claude_jobs.WORKDIR, f"job_{job_id}.log"), encoding="utf-8") as f:
            return {"text": f.read()}
    except OSError:
        j = claude_jobs.jobs.get(job_id)
        return {"text": f"Job {job_id}: {j['status'] if j else 'not found'} (no log yet)"}


@router.get("/activity", include_in_schema=False)
async def activity_page():
    from fastapi.responses import RedirectResponse
    return RedirectResponse("/admin#activity", 302)        # replaced by the admin page


ACTIVITY_PAGE = """<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Notch · Activity</title>
<style>
 :root{--bg:#0f1115;--card:#171a21;--line:#262b36;--text:#e6e8ee;--dim:#8a91a3;--ok:#4cc38a;--bad:#ff6b6b;--warn:#f5b84a;--you:#7aa7ff;--notch:#c49bff;--tool:#5cc8d6}
 *{box-sizing:border-box} body{margin:0;background:var(--bg);color:var(--text);font:14px/1.45 -apple-system,Segoe UI,Roboto,sans-serif}
 header{position:sticky;top:0;background:var(--bg);border-bottom:1px solid var(--line);padding:12px 16px;z-index:2}
 h1{font-size:16px;margin:0 0 8px} .chips{display:flex;flex-wrap:wrap;gap:6px}
 .chip{border:1px solid var(--line);border-radius:999px;padding:2px 10px;font-size:12px;color:var(--dim);cursor:default}
 .chip b{font-weight:600} .ok b{color:var(--ok)} .bad b{color:var(--bad)} .run b{color:var(--warn)}
 .chip.job{cursor:pointer} .bar{display:flex;gap:8px;margin-top:8px;align-items:center;color:var(--dim);font-size:12px}
 .bar label{display:flex;gap:4px;align-items:center} button{background:var(--card);color:var(--text);border:1px solid var(--line);border-radius:6px;padding:3px 10px;cursor:pointer}
 main{padding:8px 16px 40px} .row{display:grid;grid-template-columns:64px 70px 1fr;gap:8px;padding:5px 0;border-bottom:1px solid var(--line);font-family:ui-monospace,Menlo,monospace;font-size:12.5px}
 .t{color:var(--dim)} .k{font-weight:600} .x{white-space:pre-wrap;word-break:break-word}
 .heard .k{color:var(--you)} .notch .k,.notify .k{color:var(--notch)} .tool .k,.result .k{color:var(--tool)}
 .cost .k{color:var(--dim)} .cost .x{color:var(--dim)} .error{background:#2a1416} .error .k{color:var(--bad)} .warn .k,.ignored .k{color:var(--warn)} .claude .k{color:var(--ok)} .session .k{color:var(--dim)}
 .turn{border-top:2px solid #333a48} dialog{background:var(--card);color:var(--text);border:1px solid var(--line);border-radius:10px;max-width:90vw;width:760px}
 dialog pre{white-space:pre-wrap;max-height:70vh;overflow:auto;font-size:12.5px}
</style></head><body>
<header>
 <h1>Notch · what's happening</h1>
 <div class="chips" id="status"></div>
 <div class="bar"><label><input type="checkbox" id="results" checked> tool results</label>
  <label><input type="checkbox" id="follow" checked> follow newest</label>
  <button onclick="document.getElementById('list').innerHTML='';">clear view</button>
  <span id="err"></span></div>
</header>
<main id="list"></main>
<dialog id="dlg"><pre id="dlgtext"></pre><button onclick="dlg.close()">close</button></dialog>
<script>
let since = 0, pin = localStorage.getItem('notchPin') || '';
const list = document.getElementById('list');
const esc = s => s.replace(/[&<>]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
async function get(url){
  const r = await fetch(url, {headers: pin ? {'x-admin-pin': pin} : {}});
  if (r.status === 401){ pin = prompt("Enter the ADMIN_PIN from the server's .env") || ''; localStorage.setItem('notchPin', pin); throw new Error('pin'); }
  return r.json();
}
function chip(cls, label, value, title, click){
  const c = document.createElement('span'); c.className = 'chip ' + cls; c.title = title || '';
  c.innerHTML = label + ': <b>' + esc(String(value)) + '</b>'; if (click){ c.classList.add('job'); c.onclick = click; }
  return c;
}
async function showJob(id){ const j = await get('/api/claude_jobs/' + id); dlgtext.textContent = j.text; dlg.showModal(); }
function render(s){
  const box = document.getElementById('status'); box.innerHTML = '';
  box.append(chip(s.device ? 'ok' : 'bad', 'device', s.device ? 'connected' : 'not connected'));
  box.append(chip(String(s.vad).startsWith('silero') ? 'ok' : 'run', 'voice detector', s.vad));
  box.append(chip('', 'Haiku', s.cost, 'Estimated from token counts; the Claude Console has the exact bill'));
  for (const a of s.apps) box.append(chip(a.ready ? 'ok' : 'bad', a.name, a.ready ? a.tools + ' tools' : 'offline', a.error));
  for (const j of s.jobs) box.append(chip(j.status === 'done' ? 'ok' : j.status === 'running' ? 'run' : 'bad',
                                         'Claude job #' + j.id, j.status, j.task + ' (click for the full report)', () => showJob(j.id)));
}
async function tick(){
  try{
    const d = await get('/api/activity?since=' + since);
    document.getElementById('err').textContent = '';
    render(d.status);
    for (const e of d.items){
      since = Math.max(since, e.t);
      if (e.kind === 'result' && !document.getElementById('results').checked) continue;
      const row = document.createElement('div'); row.className = 'row ' + e.kind + (e.kind === 'heard' ? ' turn' : '');
      row.innerHTML = '<span class="t">' + e.time + '</span><span class="k">' + e.kind + '</span><span class="x">' + esc(e.text) + '</span>';
      list.append(row);
    }
    if (d.items.length && document.getElementById('follow').checked) window.scrollTo(0, document.body.scrollHeight);
  }catch(e){ document.getElementById('err').textContent = e.message === 'pin' ? '' : 'server not reachable'; }
}
tick(); setInterval(tick, 1500);
</script></body></html>"""
