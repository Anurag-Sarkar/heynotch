"""
Notch's control website:  http://localhost:8765/
Overview, conversation history, live activity, connected apps, settings and memory in one place.
Same access rule as the other pages: this computer only, or anywhere on your Wi-Fi with ADMIN_PIN.
"""

import re
import time

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, Response

import activity
import brain
import config
import hub
import mcp_client
import desktop_bridge
import memory
import os
import recordings
import settings
import voices
import volume
from web_admin import _allowed

router = APIRouter()
STARTED = time.time()


@router.get("/", include_in_schema=False)
async def home():
    """The old control website was replaced by the admin page (/admin, server/admin/). Its HTML (PANEL) stays below
    for reference; its APIs are what the admin page uses."""
    from fastapi.responses import RedirectResponse
    return RedirectResponse("/admin", 302)


@router.get("/api/panel/overview")
async def overview(request: Request):
    _allowed(request)
    errors = [e for e in activity.recent if e["kind"] == "error"][-5:]
    return {
        "device": bool(hub.clients),
        "uptime_min": round((time.time() - STARTED) / 60),
        "apps": [{"name": s.name, "ready": s.ready.is_set(), "error": s.error, "tools": sorted(s.tools)}
                 for s in mcp_client._servers.values()] + desktop_bridge.panel_apps(),
        "vad": activity.status.get("vad"),
        "cost": activity.status.get("cost", "nothing yet"),
        "voice": config.INWORLD_VOICE, "stt": f"{config.STT_PROVIDER} / {config.STT_MODE}",
        "brain": config.HAIKU_MODEL,
        "errors": errors,
    }


@router.get("/api/panel/history")
async def history(request: Request):
    _allowed(request)
    out = []
    for m in brain.history[-80:]:
        text = m["content"] if isinstance(m["content"], str) else str(m["content"])
        emo, clean = brain.split_emotion(text) if m["role"] == "assistant" else ("", text)
        if m["role"] == "assistant":
            clean = re.sub(r"\[[a-z][a-z ]{0,60}\]\s*", "", clean)     # hide voice directions like [excited]
        out.append({"role": m["role"], "text": clean, "emotion": emo})
    return {"items": out}


@router.get("/api/panel/memory")
async def get_memory(request: Request):
    _allowed(request)
    raw = open(memory.MEM_PATH, encoding="utf-8").read() if os.path.exists(memory.MEM_PATH) else ""
    return {"life": memory.render(), "notes": memory.list_notes(), "life_md": raw, "notes_raw": memory.raw_notes()}


@router.post("/api/panel/memory")
async def set_memory(request: Request):
    """Edit what Notch knows about you / the remember list, straight from the website."""
    _allowed(request)
    body = await request.json()
    memory.save_raw(body.get("life_md"), body.get("notes_raw"))
    activity.log("session", "memory edited on the website")
    return {"ok": True}


@router.get("/api/panel/settings")
async def get_settings(request: Request):
    _allowed(request)
    return {"settings": settings.current()}


@router.post("/api/panel/settings")
async def set_settings(request: Request):
    _allowed(request)
    body = await request.json()
    try:
        done = settings.update(body)
    except (ValueError, TypeError) as e:
        return {"ok": False, "error": str(e)}
    activity.log("session", f"settings changed on the website: {done}")
    return {"ok": True, "saved": done}


@router.get("/api/panel/voices")
async def list_voices(request: Request, all: int = 0):
    _allowed(request)
    return {"voices": await voices.available(everything=bool(all)), "current": config.INWORLD_VOICE}


@router.get("/api/panel/voices/preview")
async def preview_voice(request: Request, voice: str, text: str = ""):
    """A short sample in that voice, played in your browser (nothing changes on Notch)."""
    _allowed(request)
    import tts
    from audio_dsp import pcm_to_wav
    engine = tts.get(config.TTS_PROVIDER)
    sample = text.strip()[:200] or f"Hi {config.USER_NAME}, I'm Notch. This is how I'd sound as {voice}."
    try:
        pcm = await engine.synthesize(sample, config.TTS_SAMPLE_RATE, voice=voice)
    except Exception as e:
        return Response(str(e), status_code=502)
    return Response(pcm_to_wav(pcm, config.TTS_SAMPLE_RATE), media_type="audio/wav")


@router.get("/api/panel/volume")
async def get_volume(request: Request):
    _allowed(request)
    return volume.info()


@router.post("/api/panel/volume")
async def set_volume(request: Request):
    """{level: 1-10} or {step: +1 / -1}; {test: true} makes Notch say a few words at the current volume."""
    _allowed(request)
    body = await request.json()
    if body.get("level") is not None or body.get("step"):
        v = volume.set_level(body["level"]) if body.get("level") is not None else volume.step(body["step"])
        activity.log("session", f"volume {v['level']}/{v['levels']} (website)")
    if body.get("test"):
        volume.test()
    return volume.info()


@router.post("/api/panel/say")
async def say(request: Request):
    """Make Notch say something (handy for testing the voice and volume)."""
    _allowed(request)
    text = str((await request.json()).get("text", "")).strip()[:300]
    if text:
        await hub.notify(text, "happy")
    return {"ok": bool(text)}


@router.get("/api/panel/last/{which}.wav")
async def last_audio(which: str, request: Request):
    """The last thing you said: raw from the mic, or cleaned (what speech-to-text got)."""
    _allowed(request)
    name = {"raw": "debug/raw_utterance.wav", "clean": "debug/last_utterance.wav"}.get(which)
    try:
        with open(name, "rb") as f:
            return Response(f.read(), media_type="audio/wav", headers={"Cache-Control": "no-store"})
    except (OSError, TypeError):
        return Response("nothing recorded yet", status_code=404)


@router.get("/api/panel/recordings")
async def list_recordings(request: Request):
    _allowed(request)
    return {"items": list(reversed(recordings.load()))}


@router.get("/api/panel/recordings/{rid}/{kind}.wav")
async def get_recording(rid: str, kind: str, request: Request):
    _allowed(request)
    p = recordings.path(rid, kind)
    if not p:
        return Response("not found", status_code=404)
    with open(p, "rb") as f:
        return Response(f.read(), media_type="audio/wav")


@router.post("/api/mcp/{name}/reload")
async def reload_app(name: str, request: Request):
    """Reconnect to an app and fetch its tool list again (after you added tools to it)."""
    _allowed(request)
    mcp_client.reload(None if name == "all" else name)
    activity.log("session", f"reloading app connection: {name}")
    return {"ok": True}


PANEL = """<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Notch</title>
<style>
 :root{--bg:#0f1115;--card:#171a21;--line:#262b36;--text:#e6e8ee;--dim:#8a91a3;--ok:#4cc38a;--bad:#ff6b6b;--warn:#f5b84a;--acc:#9b8cff}
 *{box-sizing:border-box} body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 -apple-system,Segoe UI,Roboto,sans-serif}
 header{display:flex;align-items:center;gap:14px;padding:12px 18px;border-bottom:1px solid var(--line);position:sticky;top:0;background:var(--bg);z-index:5;flex-wrap:wrap}
 .logo{display:flex;align-items:center;gap:8px;font-weight:700;font-size:16px}
 .eyes{display:flex;gap:4px}.eyes i{width:12px;height:16px;background:var(--text);border-radius:6px;display:block;animation:blink 5s infinite}
 @keyframes blink{0%,96%,100%{transform:scaleY(1)}98%{transform:scaleY(.1)}}
 nav{display:flex;gap:4px;flex-wrap:wrap} nav button{background:none;border:0;color:var(--dim);padding:6px 12px;border-radius:8px;cursor:pointer;font-size:14px}
 nav button.on{background:var(--card);color:var(--text)} .dot{width:8px;height:8px;border-radius:50%;display:inline-block;margin-right:6px}
 main{padding:18px;max-width:1100px;margin:0 auto} section{display:none} section.on{display:block}
 .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}
 .card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px}
 .card h3{margin:0 0 6px;font-size:12px;font-weight:600;color:var(--dim);text-transform:uppercase;letter-spacing:.04em}
 .big{font-size:18px;font-weight:600} .dim{color:var(--dim)} .ok{color:var(--ok)} .bad{color:var(--bad)} .warn{color:var(--warn)}
 .row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:10px}
 input,select,textarea{background:#0f1218;color:var(--text);border:1px solid var(--line);border-radius:8px;padding:7px 10px;font:inherit}
 button.b{background:#232837;color:var(--text);border:1px solid var(--line);border-radius:8px;padding:7px 12px;cursor:pointer;font:inherit}
 button.p{background:var(--acc);color:#111;border:0;font-weight:600}
 .chat{display:flex;flex-direction:column;gap:8px} .msg{max-width:78%;padding:8px 12px;border-radius:14px;white-space:pre-wrap;word-break:break-word}
 .user{align-self:flex-end;background:#25324d} .assistant{align-self:flex-start;background:var(--card);border:1px solid var(--line)}
 .emo{font-size:11px;color:var(--dim);display:block;margin-bottom:2px}
 iframe{width:100%;height:calc(100vh - 120px);border:1px solid var(--line);border-radius:12px;background:var(--bg)}
 .set{display:grid;grid-template-columns:minmax(180px,1fr) 2fr;gap:10px 16px;align-items:center}
 .set label{color:var(--dim)} pre{white-space:pre-wrap;margin:0;font:13px/1.5 ui-monospace,Menlo,monospace}
 .tools{font-size:12px;color:var(--dim);margin-top:6px;max-height:110px;overflow:auto}
 .vlist{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:8px;margin-top:10px}
 .v{border:1px solid var(--line);border-radius:10px;padding:8px 10px;display:flex;flex-direction:column;gap:6px}
 .v.cur{border-color:var(--acc)} .v .d{font-size:12px;color:var(--dim);min-height:16px}
 .err{font:12px ui-monospace,Menlo,monospace;color:var(--bad);margin-top:4px}
 .vol{display:flex;align-items:center;gap:10px;flex-wrap:wrap} .vbtn{width:36px;height:36px;padding:0;font-size:20px;line-height:1}
 .vbar{display:flex;gap:4px;align-items:flex-end} .vbar i{display:block;width:16px;border-radius:4px;background:#2a3040;cursor:pointer}
 .vbar i.on{background:var(--acc)} .vbar i:hover{outline:1px solid var(--dim)}
</style></head><body>
<header>
 <div class="logo"><span class="eyes"><i></i><i></i></span>Notch</div>
 <nav id="nav">
  <button data-s="overview" class="on">Overview</button><button data-s="chat">Conversation</button>
  <button data-s="recordings">Recordings</button><button data-s="activity">Activity</button><button data-s="apps">Apps</button>
  <button data-s="settings">Settings</button><button data-s="lab">Lab</button><button data-s="wake">Wake</button><button data-s="voiceid">Voice ID</button><button data-s="memory">Memory</button>
 </nav>
 <span class="dim" id="hdr"></span>
</header>
<main>
<section id="overview" class="on">
 <div class="grid" id="ov"></div>
 <div class="card" style="margin-top:12px"><h3>Volume</h3>
  <div class="vol"><button class="b vbtn" onclick="vol({step:-1})" title="Quieter" aria-label="Quieter">&minus;</button>
   <div class="vbar" id="vbar"></div>
   <button class="b vbtn" onclick="vol({step:1})" title="Louder" aria-label="Louder">+</button>
   <b id="vlvl"></b><span class="dim" id="vdb"></span>
   <span class="dim">Notch says a few words at the new level. Also in the apps, and by voice: "louder".</span></div></div>
 <div class="card" style="margin-top:12px"><h3>Make Notch say something</h3>
  <div class="row"><input id="sayText" style="flex:1;min-width:220px" placeholder="e.g. Testing one two three">
  <button class="b p" onclick="say()">Say it</button></div></div>
 <div class="card" style="margin-top:12px"><h3>Last thing you said</h3>
  <div class="row" style="margin-top:0"><span class="dim">From the mic:</span><audio id="aRaw" controls preload="none"></audio>
  <span class="dim">Cleaned (sent to speech-to-text):</span><audio id="aClean" controls preload="none"></audio>
  <button class="b" onclick="loadLast()">Refresh</button></div></div>
 <div class="card" style="margin-top:12px"><h3>Recent errors</h3><div id="errs" class="dim">None</div></div>
</section>
<section id="chat"><div class="row" style="margin:0 0 12px"><button class="b" onclick="loadChat()">Refresh</button>
 <span class="dim">What Notch heard and said (last 40 exchanges). Tool details are on the Activity tab.</span></div>
 <div class="chat" id="chatList"></div></section>
<section id="recordings"><div class="row" style="margin:0 0 12px"><button class="b" onclick="loadRecs()">Refresh</button>
 <span class="dim">The last things you said (newest first): what the mic sent, and what speech-to-text got after clean-up.</span></div>
 <div id="recList"></div></section>
<section id="activity"><iframe data-src="/activity"></iframe></section>
<section id="apps"><div class="row" style="margin:0 0 12px">
 <button class="b" onclick="reloadApp('all')">Reload all apps (fetch new tools)</button><span class="dim" id="relMsg"></span></div>
 <iframe data-src="/mcp"></iframe></section>
<section id="settings">
 <div class="card" style="margin-bottom:12px"><h3>Voice</h3>
  <div class="row" style="margin-top:0">
   <label class="dim">Voice type <select id="fGender" onchange="showVoices()"><option value="">Any</option><option value="male">Male</option><option value="female">Female</option></select></label>
   <label class="dim">Accent <select id="fAccent" onchange="showVoices()"><option value="">Any</option></select></label>
   <label class="dim">Model <select id="fModel" onchange="setVoiceOpt('voice_model', this.value)">
     <option value="inworld-tts-2-flash">TTS-2 Flash (fastest)</option><option value="inworld-tts-2">TTS-2 (most expressive)</option></select></label>
   <label class="dim">Speed <input type="range" id="fSpeed" min="0.7" max="1.5" step="0.05" style="width:140px"
     oninput="$('fSpeedV').textContent=(+this.value).toFixed(2)+'x'" onchange="setVoiceOpt('speed', this.value)">
     <b id="fSpeedV"></b></label>
  </div>
  <div class="row"><input id="pvText" style="flex:1;min-width:220px" placeholder="Preview sentence (optional), e.g. Ooh nice, fifty prints done!">
   <label class="dim"><input type="checkbox" id="allVoices" onchange="loadVoices()"> all English voices (not just favourites)</label>
   <span id="vCount" class="dim"></span></div>
  <div id="voiceList" class="vlist"></div></div>
 <div class="card"><div class="set" id="setForm"></div>
 <div class="row"><button class="b p" onclick="saveSettings()">Save</button><span id="setMsg" class="dim"></span></div></div>
 <p class="dim">Saved settings apply straight away (no restart) and are kept in data/settings.json. Voice and
 volume can also be changed by talking to Notch: "change your voice to Dennis", "louder".</p></section>
<section id="lab">
 <div class="card"><h3>Audio lab: tune the clean-up on a real recording</h3>
  <p class="dim" style="margin:0 0 8px">Talk to Notch (or hold the button and say a test sentence), then pick that recording here.
   Every change re-processes it instantly; play it, compare the numbers, or transcribe both. "Apply to Notch" saves the knobs.</p>
  <div class="row" style="margin-top:0"><select id="labRec" style="flex:1;min-width:240px" onchange="labRun()"></select>
   <button class="b" onclick="labLoadRecs()">↻ Newest recordings</button></div>
 </div>
 <div class="grid" style="margin-top:12px;grid-template-columns:minmax(260px,1fr) 2fr">
  <div class="card"><h3>Knobs</h3><div id="labKnobs"></div>
   <div class="row"><button class="b" onclick="labReset()">Current Notch settings</button>
    <button class="b p" onclick="labApply()">Apply to Notch</button></div><div id="labMsg" class="dim" style="margin-top:6px"></div></div>
  <div class="card"><h3>Result</h3>
   <div class="row" style="margin-top:0"><button class="b" onclick="labPlay('raw')">▶ Mic (raw)</button>
    <button class="b p" onclick="labPlay('out')">▶ Processed</button><button class="b" onclick="labAB()">⇄ A/B while playing</button>
    <button class="b" onclick="labStop()">■</button><span id="labTime" class="dim"></span></div>
   <canvas id="labCanvas" height="140" style="width:100%;margin-top:10px;background:#0f1218;border-radius:8px"></canvas>
   <div class="dim" style="font-size:12px">loudness over time: <span style="color:#8a91a3">grey = mic</span>, <span style="color:#9b8cff">purple = processed</span></div>
   <table id="labTable" style="width:100%;margin-top:10px;font-size:13px;border-collapse:collapse"></table>
   <div class="row"><button class="b" onclick="labTranscribe()">Transcribe both</button><span id="labSttMsg" class="dim"></span></div>
   <div id="labStt"></div>
  </div>
 </div>
</section>
<section id="wake">
 <div class="card"><h3>Wake word test</h3>
  <p class="dim" style="margin:0 0 8px">Say "Hey Notch" (or let the TV play) and watch. The purple line is how sure the chip is that it heard
   "Hey Notch"; it wakes when it crosses the dashed line. Grey is how loud the mic is. Below: every wake, and what happened next.</p>
  <div class="row" style="margin-top:0"><button class="b p" id="wkBtn" onclick="wakeToggle()">Start live scores</button>
   <span id="wkNow" class="dim"></span></div>
  <canvas id="wkCanvas" height="170" style="width:100%;margin-top:10px;background:#0f1218;border-radius:8px"></canvas>
 </div>
 <div class="card" style="margin-top:12px"><h3>Wakes</h3><div id="wkEvents" class="dim">none yet</div></div>
 <div class="card" style="margin-top:12px"><h3>Review: clips saved as noise automatically <span id="wkRevCount" class="dim"></span></h3>
  <p class="dim" style="margin:0 0 8px">When Notch wakes up and the voice isn't yours, the start of that clip lands here. Play each one:
   <b>Noise</b> files it with your noise clips, <b>It was me</b> moves it to your "Hey Notch" clips (you said it and didn't carry on),
   <b>Remove</b> keeps it out of training (moved to review/removed, not deleted). Anything still here is exported as noise.</p>
  <div id="wkReview" class="dim">nothing to review</div></div>
 <div class="card" style="margin-top:12px"><h3>Would these words count as "Hey Notch"?</h3>
  <div class="row" style="margin-top:0"><input id="wkText" style="flex:1" placeholder='e.g. hey nach add a task'>
   <button class="b" onclick="wakeCheck()">Check</button></div><div id="wkCheck" style="margin-top:6px"></div></div>
</section>
<section id="voiceid">
 <div class="card"><h3>Voice ID: Notch answers only you</h3>
  <p class="dim" style="margin:0 0 8px">Tick 5-10 recordings where ONLY you are talking (different times of day, near and a bit further away are best),
   then press "This is me". Every recording then gets a score: how much it sounds like you (you are usually 0.6-0.8, other people 0-0.3).
   Anything below the threshold gets no answer. Talk to Notch first if the list is short: it keeps your last 30 sentences.</p>
  <div class="row" style="margin-top:0"><button class="b p" onclick="vidEnroll()">This is me (add ticked)</button>
   <button class="b" onclick="vidLoad()">Refresh</button><button class="b" onclick="vidClear()">Forget my voice</button>
   <span id="vidMsg" class="dim"></span></div>
  <div id="vidStatus" class="dim" style="margin-top:6px"></div>
 </div>
 <div class="card" style="margin-top:12px"><h3>Learned automatically <span id="vidAutoCount" class="dim"></span></h3>
  <p class="dim" style="margin:0 0 8px"><b class="ok">best</b> = very sure it's you, already in use. <b style="color:#e0b341">medium</b> = fairly sure, NOT used until you keep it.
   Listen (▶) and remove anything that isn't only you. Checked once a day is plenty.</p>
  <div class="row" style="margin-top:0"><button class="b p" onclick="vidReview('keep','all')">Keep all unchecked</button>
   <button class="b" onclick="vidReview('keep')">Keep ticked</button><button class="b" onclick="vidReview('remove')">Remove ticked</button></div>
  <div id="vidAuto" class="dim" style="margin-top:8px">-</div>
 </div>
 <div class="card" style="margin-top:12px"><h3>Recordings</h3><div id="vidList" class="dim">loading...</div></div>
</section>
<section id="memory"><div class="grid" style="grid-template-columns:1fr 1fr">
 <div class="card"><h3>What Notch knows about you</h3>
  <p class="dim" style="margin:0 0 6px">Edit freely: "## Section" headings, one "- fact" per line. Notch reads this before every answer.</p>
  <textarea id="memLife" rows="22" style="width:100%;font-family:ui-monospace,monospace;font-size:12.5px"></textarea></div>
 <div class="card"><h3>Things you asked it to remember</h3>
  <p class="dim" style="margin:0 0 6px">One item per line. Delete a line to remove it.</p>
  <textarea id="memNotes" rows="22" style="width:100%;font-family:ui-monospace,monospace;font-size:12.5px"></textarea></div></div>
 <div class="row"><button class="b p" onclick="saveMemory()">Save memory</button><button class="b" onclick="loadMemory()">Undo changes</button>
  <span id="memMsg" class="dim"></span></div></section>
</main>
<script>
let PIN = localStorage.getItem('notchPin') || '', PIN_REFUSED = false;
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
async function api(method, path, body){
  const sent = PIN;
  const r = await fetch(path, {method, headers:{'Content-Type':'application/json','x-admin-pin':PIN}, body: body ? JSON.stringify(body) : undefined});
  if (r.status === 401){
    // several panels load at once: if another one already got a new PIN, just retry with it (one prompt, not one each)
    if (PIN && PIN !== sent) return api(method, path, body);
    if (PIN_REFUSED) throw new Error('Admin PIN needed: reload the page to enter it');
    PIN = (prompt("Enter the ADMIN_PIN from the server's .env") || '').trim();
    localStorage.setItem('notchPin', PIN);
    if (!PIN) { PIN_REFUSED = true; throw new Error('Admin PIN needed: reload the page to enter it'); }   // cancelled or blocked: stop, don't loop
    return api(method, path, body);
  }
  return r.json();
}
function show(name){
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.s === name));
  document.querySelectorAll('section').forEach(s => s.classList.toggle('on', s.id === name));
  const f = document.querySelector('#' + name + ' iframe'); if (f && !f.src) f.src = f.dataset.src;
  if (name === 'chat') loadChat(); if (name === 'recordings') loadRecs(); if (name === 'settings') { loadSettings(); loadVoices(); } if (name === 'memory') loadMemory(); if (name === 'lab') labOpen(); if (name === 'wake') wakeOpen(); if (name === 'voiceid') vidLoad();
  location.hash = name;
}
$('nav').onclick = e => { if (e.target.dataset.s) show(e.target.dataset.s); };
function card(title, body){ return '<div class="card"><h3>' + title + '</h3>' + body + '</div>'; }
async function loadOverview(){
  try {
    const o = await api('GET', '/api/panel/overview');
    $('hdr').innerHTML = '<span class="dot" style="background:' + (o.device ? 'var(--ok)' : 'var(--bad)') + '"></span>' + (o.device ? 'Notch online' : 'Notch offline');
    let h = card('Device', '<div class="big ' + (o.device ? 'ok">Connected' : 'bad">Not connected') + '</div><div class="dim">server up ' + o.uptime_min + ' min</div>');
    h += card('Cost today (estimate)', '<div class="big">' + esc(o.cost.split(' (')[0]) + '</div><div class="dim">' + esc((o.cost.split(' (')[1] || '').replace(')', '')) + '</div>');
    h += card('Voice', '<div class="big">' + esc(o.voice) + '</div><div class="dim">hearing: ' + esc(o.stt) + '<br>voice detector: ' + esc(o.vad) + '<br>brain: ' + esc(o.brain) + '</div>');
    for (const a of o.apps) h += card('App · ' + esc(a.name), '<div class="big ' + (a.ready ? 'ok">' + a.tools.length + ' tools' : 'bad">Offline') + '</div>' +
       (a.error ? '<div class="err">' + esc(a.error) + '</div>' : '') + '<div class="tools">' + a.tools.map(t => esc(t.split('__').pop())).join(', ') + '</div>' +
       '<div class="row"><button class="b" onclick="reloadApp(\\'' + esc(a.name) + '\\')">Reload tools</button></div>');
    $('ov').innerHTML = h;
    $('errs').innerHTML = o.errors.length ? o.errors.map(e => '<div class="err">' + esc(e.time + '  ' + e.text) + '</div>').join('') : 'None';
  } catch(e){ $('hdr').textContent = 'server not reachable'; }
}
async function reloadApp(name){
  await api('POST', '/api/mcp/' + encodeURIComponent(name) + '/reload');
  if ($('relMsg')) $('relMsg').textContent = 'Reconnecting… new tools show up in a few seconds.';
  setTimeout(() => { loadOverview(); const f = document.querySelector('#apps iframe'); if (f.src) f.contentWindow.location.reload(); }, 3000);
}
async function say(){ const t = $('sayText').value.trim(); if (t) { await api('POST', '/api/panel/say', {text: t}); $('sayText').value = ''; } }
async function loadChat(){
  const d = await api('GET', '/api/panel/history');
  $('chatList').innerHTML = d.items.map(m => '<div class="msg ' + m.role + '">' + (m.emotion ? '<span class="emo">' + esc(m.emotion) + '</span>' : '') + esc(m.text) + '</div>').join('') || '<p class="dim">Nothing yet.</p>';
  window.scrollTo(0, document.body.scrollHeight);
}
let SETTINGS = {};
async function loadSettings(){
  const [s, v] = await Promise.all([api('GET', '/api/panel/settings'), api('GET', '/api/panel/voices')]);
  SETTINGS = s.settings; let h = '', grp = '';
  for (const [k, f] of Object.entries(SETTINGS)){
    if (f.group && f.group !== grp){ grp = f.group; h += '<h3 style="grid-column:1/-1;margin:16px 0 4px;border-top:1px solid #262b36;padding-top:12px">' + esc(grp) + '</h3>'; }
    let input;
    if (k === 'voice' && v.voices.length) input = '<select id="s_' + k + '">' + v.voices.map(x => '<option' + (x.id === f.value ? ' selected' : '') + ' title="' + esc(x.desc) + '">' + esc(x.id) + '</option>').join('') + '</select>';
    else if (f.choices) input = '<select id="s_' + k + '">' + f.choices.map(c => '<option' + (c === f.value ? ' selected' : '') + '>' + c + '</option>').join('') + '</select>';
    else if (f.type === 'bool') input = '<input type="checkbox" id="s_' + k + '"' + (f.value ? ' checked' : '') + '>';
    else if (k === 'vocab') input = '<textarea id="s_' + k + '" rows="3" placeholder="Kokoon (cocoon, cucumber), KL-P01, Anurag">' + esc(f.value) + '</textarea>';
    else input = '<input id="s_' + k + '" value="' + esc(f.value) + '"' + (f.type !== 'str' ? ' type="number" step="any"' : '') + '>';
    h += '<label for="s_' + k + '">' + esc(f.label) + '</label><div>' + input + '</div>';
  }
  $('setForm').innerHTML = h;
}
let AUDIO = null;
let VOICES = {voices: [], current: ''};
async function loadVoices(){
  const all = $('allVoices').checked ? 1 : 0;
  const [v, st] = await Promise.all([api('GET', '/api/panel/voices?all=' + all), api('GET', '/api/panel/settings')]);
  VOICES = v;
  const accents = [...new Set(v.voices.map(x => x.accent || 'Not stated'))].sort();
  const keep = $('fAccent').value;
  $('fAccent').innerHTML = '<option value="">Any</option>' + accents.map(a => '<option' + (a === keep ? ' selected' : '') + '>' + esc(a) + '</option>').join('');
  $('fModel').value = st.settings.voice_model.value;
  $('fSpeed').value = st.settings.speed.value; $('fSpeedV').textContent = (+st.settings.speed.value).toFixed(2) + 'x';
  showVoices();
}
function showVoices(){
  const g = $('fGender').value, a = $('fAccent').value, v = VOICES;
  const list = v.voices.filter(x => (!g || x.gender === g) && (!a || (x.accent || 'Not stated') === a));
  $('vCount').textContent = list.length + ' of ' + v.voices.length + ' voices';
  $('voiceList').innerHTML = list.map(x => '<div class="v' + (x.id === v.current ? ' cur' : '') + '"><b>' + esc(x.id) +
    (x.id === v.current ? ' <span class="dim">(current)</span>' : '') + '</b>' +
    '<div class="d">' + esc([x.gender, x.accent !== 'Not stated' ? x.accent : '', x.age].filter(Boolean).join(' · ')) + '</div>' +
    '<div class="d">' + esc(x.desc) + '</div>' +
    '<div class="row" style="margin-top:0"><button class="b" data-pv="' + esc(x.id) + '">Preview</button>' +
    (x.id === v.current ? '' : '<button class="b p" data-use="' + esc(x.id) + '">Use</button>') + '</div></div>').join('') ||
    '<p class="dim">No voices match. Tick "all English voices" or loosen the filters.</p>';
}
async function setVoiceOpt(key, value){
  const r = await api('POST', '/api/panel/settings', {[key]: value});
  if (!r.ok) alert(r.error); loadSettings(); loadOverview();
}
$('voiceList') && ($('voiceList').onclick = async e => {
  const pv = e.target.dataset.pv, use = e.target.dataset.use;
  if (pv){
    e.target.textContent = 'Loading…';
    const r = await fetch('/api/panel/voices/preview?voice=' + encodeURIComponent(pv) + '&text=' + encodeURIComponent($('pvText').value),
                          {headers: {'x-admin-pin': PIN}});
    e.target.textContent = 'Preview';
    if (!r.ok){ alert('Preview failed: ' + await r.text()); return; }
    if (AUDIO) AUDIO.pause();
    AUDIO = new Audio(URL.createObjectURL(await r.blob())); AUDIO.play();
  }
  if (use){ await api('POST', '/api/panel/settings', {voice: use}); VOICES.current = use; showVoices(); loadSettings(); loadOverview(); }
});
async function saveSettings(){
  const body = {};
  for (const [k, f] of Object.entries(SETTINGS)){
    const el = $('s_' + k); if (!el) continue;
    const val = f.type === 'bool' ? el.checked : el.value;
    if (String(val) !== String(f.value)) body[k] = val;
  }
  if (!Object.keys(body).length){ $('setMsg').textContent = 'Nothing changed.'; return; }
  const r = await api('POST', '/api/panel/settings', body);
  $('setMsg').innerHTML = r.ok ? '<span class="ok">Saved.</span>' : '<span class="bad">' + esc(r.error) + '</span>';
  loadSettings(); loadOverview();
}
async function loadRecs(){
  const d = await api('GET', '/api/panel/recordings');
  $('recList').innerHTML = d.items.map(r => '<div class="card" style="margin-bottom:10px"><div class="row" style="margin-top:0;justify-content:space-between">' +
    '<b>' + esc(r.text || '(nothing heard)') + '</b><span class="dim">' + esc(r.date + ' ' + r.time) + ' · ' + r.seconds + ' s' + (r.note ? ' · ' + esc(r.note) : '') + '</span></div>' +
    '<div class="row"><button class="b" data-play="/api/panel/recordings/' + r.id + '/raw.wav">▶ What the mic sent</button>' +
    '<button class="b" data-play="/api/panel/recordings/' + r.id + '/clean.wav">▶ After clean-up</button></div></div>').join('') ||
    '<p class="dim">Nothing yet. Talk to Notch and refresh.</p>';
}
$('recList').onclick = async e => {
  const src = e.target.dataset.play; if (!src) return;
  const r = await fetch(src, {headers:{'x-admin-pin':PIN}});
  if (!r.ok) { alert('Recording not found'); return; }
  if (AUDIO) AUDIO.pause();
  AUDIO = new Audio(URL.createObjectURL(await r.blob())); AUDIO.play();
};
const LAB_KNOBS = [
  {k:'hpf', label:'Cut rumble below (Hz)', min:0, max:300, step:10, help:'fans, desk thumps; 0 = off'},
  {k:'lpf', label:'Cut hiss above (Hz)', min:0, max:8000, step:250, help:'0 = off'},
  {k:'gate', label:'Silence quiet parts', min:0, max:0.2, step:0.01, help:'0 = off; can chop soft words'},
  {k:'noise', label:'Noise removal', options:['off','rnnoise','deepfilter']},
  {k:'keep', label:'Original kept after noise removal', min:0, max:0.5, step:0.05, help:'more = more natural, less clean'},
  {k:'dereverb', label:'Room echo removal', options:['off','light','strong']},
  {k:'clarity', label:'Consonant boost (dB)', min:0, max:12, step:1, help:'clearer t/k/s'},
  {k:'level', label:'Voice loudness after clean-up (dBFS)', min:-30, max:-6, step:1, help:'-14 = loud, -20 = the old level'},
];
let LAB = {params:{}, res:null, audio:{}, playing:null, timer:null};
function labKnobsHtml(){
  $('labKnobs').innerHTML = LAB_KNOBS.map(o => '<div style="margin-bottom:10px"><div class="row" style="margin:0;justify-content:space-between"><span>' + o.label +
    '</span><b id="lv_' + o.k + '"></b></div>' + (o.options ?
      '<select id="lk_' + o.k + '" style="width:100%">' + o.options.map(x => '<option>' + x + '</option>').join('') + '</select>' :
      '<input type="range" id="lk_' + o.k + '" min="' + o.min + '" max="' + o.max + '" step="' + o.step + '" style="width:100%">') +
    (o.help ? '<div class="dim" style="font-size:11px">' + o.help + '</div>' : '') + '</div>').join('');
  for (const o of LAB_KNOBS){
    const el = $('lk_' + o.k);
    el.oninput = () => { LAB.params[o.k] = o.options ? el.value : +el.value; labShowVals(); clearTimeout(LAB.timer); LAB.timer = setTimeout(labRun, 350); };
    el.onchange = el.oninput;
  }
}
function labShowVals(){ for (const o of LAB_KNOBS){ $('lk_' + o.k).value = LAB.params[o.k]; $('lv_' + o.k).textContent = LAB.params[o.k]; } }
async function labReset(){ LAB.params = await api('GET', '/api/lab/defaults'); labShowVals(); labRun(); }
async function labLoadRecs(){
  const d = await api('GET', '/api/panel/recordings');
  $('labRec').innerHTML = d.items.map(r => '<option value="' + r.id + '">' + esc(r.time + ' · ' + r.seconds + 's · ' + (r.text || '(nothing heard)')) + '</option>').join('') ||
    '<option value="">No recordings yet - talk to Notch first</option>';
  labRun();
}
async function labRun(){
  const rid = $('labRec').value; if (!rid) return;
  $('labTime').textContent = 'processing…';
  const r = await api('POST', '/api/lab/process', {rid, params: LAB.params});
  if (!r.ok){ $('labTime').textContent = r.error; return; }
  LAB.res = r;
  const wasPlaying = LAB.playing, pos = wasPlaying ? LAB.audio[wasPlaying].currentTime : 0;
  labStop();
  for (const w of ['raw','out']){ LAB.audio[w] = new Audio('data:audio/wav;base64,' + r[w + '_wav']); }
  $('labTime').textContent = 'took ' + (r.timing.filters + r.timing.cleanup) + ' ms (filters ' + r.timing.filters + ', clean-up ' + r.timing.cleanup + ')';
  const row = (name, key, unit, better) => {
    const a = r.raw[key], b = r.out[key], diff = b - a;
    const good = better === 'up' ? diff > 0.5 : better === 'down' ? diff < -0.5 : false;
    return '<tr><td class="dim" style="padding:3px 0">' + name + '</td><td>' + a + unit + '</td><td><b style="color:' + (good ? 'var(--ok)' : 'inherit') + '">' + b + unit + '</b></td></tr>';
  };
  $('labTable').innerHTML = '<tr><th></th><th style="text-align:left" class="dim">mic</th><th style="text-align:left" class="dim">processed</th></tr>' +
    row('Background noise', 'noise_db', ' dB', 'down') + row('Voice level', 'voice_db', ' dB', '') +
    row('Voice above noise', 'gap_db', ' dB', 'up') + row('Consonant range (1-3 kHz vs 300-1000 Hz)', 'highs_db', ' dB', 'up') +
    row('Loudest point', 'peak_db', ' dBFS', '') + row('Clipped samples', 'clipped', '', 'down');
  labDraw();
  if (wasPlaying){ LAB.audio[wasPlaying].currentTime = pos; labPlay(wasPlaying, true); }
}
function labDraw(){
  const c = $('labCanvas'), g = c.getContext('2d'); c.width = c.clientWidth;
  g.clearRect(0, 0, c.width, c.height);
  const line = (env, color) => { g.strokeStyle = color; g.lineWidth = 1.5; g.beginPath();
    env.forEach((v, i) => { const x = i / Math.max(1, env.length - 1) * c.width, y = c.height - (v + 80) / 80 * c.height;
      i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke(); };
  g.fillStyle = '#262b36'; for (const db of [-60, -40, -20]){ const y = c.height - (db + 80) / 80 * c.height; g.fillRect(0, y, c.width, 1); g.fillText(db + ' dB', 4, y - 2); }
  line(LAB.res.raw.envelope, '#8a91a3'); line(LAB.res.out.envelope, '#9b8cff');
}
function labPlay(w, keep){ if (!LAB.res) return; if (!keep) labStop(); LAB.playing = w; if (!keep) LAB.audio[w].currentTime = 0; LAB.audio[w].play(); LAB.audio[w].onended = () => { LAB.playing = null; }; }
function labStop(){ for (const w of ['raw','out']) if (LAB.audio[w]) LAB.audio[w].pause(); LAB.playing = null; }
function labAB(){ if (!LAB.playing) { labPlay('raw'); return; } const from = LAB.playing, to = from === 'raw' ? 'out' : 'raw', t = LAB.audio[from].currentTime;
  LAB.audio[from].pause(); LAB.audio[to].currentTime = t; LAB.playing = to; LAB.audio[to].play(); $('labTime').textContent = 'now playing: ' + (to === 'raw' ? 'mic' : 'processed'); }
async function labTranscribe(){
  const rid = $('labRec').value; if (!rid) return;
  $('labSttMsg').textContent = 'sending both to speech-to-text…';
  const r = await api('POST', '/api/lab/transcribe', {rid, params: LAB.params});
  $('labSttMsg').textContent = '';
  $('labStt').innerHTML = r.ok ? '<div class="msg assistant" style="max-width:100%;margin-top:8px"><span class="emo">mic · ' + r.raw.ms + ' ms</span>' + esc(r.raw.text) + '</div>' +
    '<div class="msg user" style="max-width:100%;margin-top:6px;align-self:auto"><span class="emo">processed · ' + r.out.ms + ' ms</span>' + esc(r.out.text) + '</div>' : esc(r.error);
}
async function labApply(){
  const r = await api('POST', '/api/lab/apply', {params: LAB.params});
  $('labMsg').innerHTML = r.ok ? '<span class="ok">Saved. Notch uses these from the next thing you say.</span>' : '<span class="bad">' + esc(r.error) + '</span>';
}
let LAB_READY = false;
async function labOpen(){ if (!LAB_READY){ labKnobsHtml(); LAB_READY = true; LAB.params = await api('GET', '/api/lab/defaults'); labShowVals(); } labLoadRecs(); }
let WK = {on:false, timer:null, since:0, pts:[], th:0.9};
async function wakeToggle(){
  const r = await api('POST', '/api/wake/stream', {on: !WK.on});
  if (!r.ok){ $('wkNow').textContent = r.error; return; }
  WK.on = r.streaming; $('wkBtn').textContent = WK.on ? 'Stop live scores' : 'Start live scores';
  if (!WK.on) $('wkNow').textContent = 'stopped';
}
async function wakePoll(){
  if (!document.getElementById('wake').classList.contains('on')){
    if (WK.on) wakeToggle();                      // left the tab: stop the chip streaming
    WK.timer = null; return;
  }
  try {
    const d = await api('GET', '/api/wake/state?since=' + WK.since);
    for (const s of d.scores){ WK.pts.push(s); WK.since = Math.max(WK.since, s.ts); if (s.th) WK.th = s.th; }
    const cut = Date.now() / 1000 - 30; WK.pts = WK.pts.filter(p => p.ts > cut);
    const last = WK.pts[WK.pts.length - 1];
    if (WK.on && last) $('wkNow').textContent = 'score ' + last.score.toFixed(2) + ' · loudness ' + last.db + ' dB' + (last.listening ? '' : ' · not listening (busy)');
    if (!d.connected) $('wkNow').textContent = 'Notch is not connected';
    wakeDraw(); wakeEvents(d.events);
  } catch(e){}
  WK.timer = setTimeout(wakePoll, 400);
}
function wakeDraw(){
  const c = $('wkCanvas'), g = c.getContext('2d'); c.width = c.clientWidth; const W = c.width, H = c.height;
  g.clearRect(0, 0, W, H); const now = Date.now() / 1000, x = t => W - (now - t) / 30 * W;
  g.setLineDash([5, 4]); g.strokeStyle = '#d9a84a'; g.beginPath(); g.moveTo(0, H - WK.th * H); g.lineTo(W, H - WK.th * H); g.stroke(); g.setLineDash([]);
  g.fillStyle = '#8a91a3'; g.fillText('wakes above ' + WK.th.toFixed(2), 4, H - WK.th * H - 3);
  const line = (val, color) => { g.strokeStyle = color; g.lineWidth = 1.5; g.beginPath(); WK.pts.forEach((p, i) => { const y = H - val(p) * H; i ? g.lineTo(x(p.ts), y) : g.moveTo(x(p.ts), y); }); g.stroke(); };
  line(p => Math.max(0, (p.db + 80) / 80), '#5b6273'); line(p => p.score, '#9b8cff');
}
function wakeEvents(ev){
  if (!ev.length){ $('wkEvents').textContent = 'none yet - say "Hey Notch"'; return; }
  $('wkEvents').innerHTML = '<table style="width:100%;font-size:13px;border-collapse:collapse"><tr class="dim"><th align="left">time</th><th align="left">sure</th><th align="left">loud</th><th align="left">chip</th><th align="left">heard</th><th align="left">server decided</th><th></th></tr>' +
    ev.map(e => '<tr style="border-top:1px solid #262b36"><td>' + e.t + '</td><td>' + (e.score ?? '') + '</td><td>' + (e.db ?? '') + ' dB</td><td>' +
      (e.device === 'ok' ? '<span class="ok">woke</span>' : '<span class="bad">' + esc(e.device) + '</span>') + '</td><td>' + esc(e.heard ?? (e.device === 'ok' ? '…' : '')) +
      '</td><td>' + esc(e.verdict ?? (e.device === 'ok' ? 'waiting…' : '')) + '</td><td>' + (e.rid ? '<button class="b" data-rid="' + e.rid + '" onclick="wakePlay(this.dataset.rid)">▶</button>' : '') + '</td></tr>').join('') + '</table>';
}
async function wakeCheck(){
  const r = await api('POST', '/api/wake/check', {text: $('wkText').value});
  $('wkCheck').innerHTML = r.found ? '<span class="ok">Yes, counts as "Hey Notch".</span> ' + (r.rest ? 'Question: <b>' + esc(r.rest) + '</b>' : '(nothing after it: waits for your question)') :
    '<span class="bad">No "Hey Notch" found</span> - the server would let Haiku decide if it was meant for Notch.';
}
async function wakePlay(rid){
  const r = await fetch('/api/panel/recordings/' + rid + '/raw.wav', {headers:{'x-admin-pin':PIN}});
  if (!r.ok) { alert('Recording not found (only the last 30 are kept)'); return; }
  if (AUDIO) AUDIO.pause();
  AUDIO = new Audio(URL.createObjectURL(await r.blob())); AUDIO.play();
}
function wakeOpen(){ if (!WK.timer) wakePoll(); wakeReview(); }
async function wakeReview(){
  const d = await api('GET', '/api/wake/review');
  const items = d.items || [];
  $('wkRevCount').textContent = items.length ? '(' + items.length + ')' : '';
  if (!items.length){ $('wkReview').textContent = 'nothing to review'; return; }
  const when = t => new Date(t * 1000).toLocaleString([], {day:'numeric', month:'short', hour:'2-digit', minute:'2-digit'});
  $('wkReview').innerHTML = '<table style="width:100%;font-size:13px;border-collapse:collapse"><tr class="dim"><th align="left">when</th><th align="left">heard after it</th><th align="left">voice</th><th></th></tr>' +
    items.map(i => '<tr style="border-top:1px solid #262b36"><td style="white-space:nowrap">' + when(i.t) + '</td><td>' + esc(i.heard || '(nothing understood)') +
      '</td><td>' + (i.score == null ? '' : Number(i.score).toFixed(2)) + '</td><td style="white-space:nowrap">' +
      '<button class="b" data-n="' + esc(i.name) + '" onclick="wakeRevPlay(this.dataset.n)">&#9654;</button> ' +
      '<button class="b" data-n="' + esc(i.name) + '" data-to="noise" onclick="wakeRevSort(this)">Noise</button> ' +
      '<button class="b" data-n="' + esc(i.name) + '" data-to="positive" onclick="wakeRevSort(this)">It was me</button> ' +
      '<button class="b" data-n="' + esc(i.name) + '" data-to="remove" onclick="wakeRevSort(this)">Remove</button></td></tr>').join('') + '</table>';
}
async function wakeRevPlay(n){
  const r = await fetch('/api/wake/review/' + encodeURIComponent(n) + '.wav', {headers:{'x-admin-pin':PIN}});
  if (!r.ok) { alert('That clip is gone'); wakeReview(); return; }
  if (AUDIO) AUDIO.pause();
  AUDIO = new Audio(URL.createObjectURL(await r.blob())); AUDIO.play();
}
async function wakeRevSort(b){
  b.disabled = true;
  const r = await api('POST', '/api/wake/review/' + encodeURIComponent(b.dataset.n), {to: b.dataset.to});
  if (!r.ok) alert(r.error || 'That did not work');
  wakeReview();
}
let VID = {threshold: 0.45};
async function vidLoad(){
  $('vidList').textContent = 'scoring...';
  const d = await api('GET', '/api/voiceid/state');
  VID.threshold = d.threshold;
  vidAutoRender(d);
  $('vidStatus').innerHTML = (d.enrolled ? '<span class="ok">Your voice: ' + d.enrolled + ' samples saved.</span>' : '<span class="bad">No voice saved yet - tick your recordings and press "This is me".</span>') +
    ' Mode: <b>' + esc(d.mode) + '</b>, threshold <b>' + d.threshold + '</b> (change in Settings - Voice ID). Model: ' + esc(d.status);
  if (!d.items.length){ $('vidList').textContent = 'No recordings yet - talk to Notch first.'; return; }
  $('vidList').innerHTML = '<table style="width:100%;font-size:13px;border-collapse:collapse"><tr class="dim"><th></th><th align="left">time</th><th align="left">what it heard</th><th align="left">sounds like you</th><th></th></tr>' +
    d.items.map(r => {
      const s = r.score, ok = s === null || s === undefined ? '' : (s >= d.threshold ? 'ok' : 'bad');
      const shown = s === null || s === undefined ? (d.enrolled ? 'too short' : '-') : s.toFixed(2);
      return '<tr style="border-top:1px solid #262b36"><td><input type="checkbox" class="vidPick" value="' + r.id + '"></td><td>' + esc(r.time) + '</td><td>' + esc(r.text || '(nothing heard)') +
        ' <span class="dim">' + r.seconds + 's</span></td><td><span class="' + ok + '">' + shown + '</span></td><td><button class="b" data-rid="' + r.id + '" onclick="wakePlay(this.dataset.rid)">▶</button></td></tr>';
    }).join('') + '</table>';
}
function vidAutoRender(d){
  const a = d.auto || [], todo = a.filter(x => !x.reviewed).length;
  $('vidAutoCount').textContent = a.length ? '(' + todo + ' to check)' : '';
  if (!d.auto_on){ $('vidAuto').textContent = 'Auto-learning is off (Settings - Voice ID).'; return; }
  if (!a.length){ $('vidAuto').textContent = 'Nothing learned yet. It adds sentences it is sure are you (best above ' + d.best + ', medium above ' + d.medium + ').'; return; }
  $('vidAuto').innerHTML = '<table style="width:100%;font-size:13px;border-collapse:collapse"><tr class="dim"><th></th><th align="left">when</th><th align="left">what you said</th><th align="left">level</th><th align="left">status</th><th></th></tr>' +
    a.map(x => '<tr style="border-top:1px solid #262b36"><td><input type="checkbox" class="vidAutoPick" value="' + x.id + '"></td><td>' + esc(x.day.slice(5) + ' ' + x.time) + '</td><td>' + esc(x.text || '') + ' <span class="dim">' + x.secs + 's</span></td>' +
      '<td>' + (x.tier === 'best' ? '<span class="ok">best</span>' : '<span style="color:#e0b341">medium</span>') + ' <span class="dim">' + x.score.toFixed(2) + '</span></td>' +
      '<td>' + (x.reviewed ? '<span class="dim">checked</span>' : (x.status === 'kept' ? 'in use - check' : '<b>waiting for you</b>')) + '</td>' +
      '<td><button class="b" data-sid="' + x.id + '" onclick="vidPlaySample(this.dataset.sid)">▶</button></td></tr>').join('') + '</table>';
}
async function vidPlaySample(sid){
  const r = await fetch('/api/voiceid/sample/' + sid + '.wav', {headers:{'x-admin-pin':PIN}});
  if (!r.ok) { alert('Sample audio not found'); return; }
  if (AUDIO) AUDIO.pause();
  AUDIO = new Audio(URL.createObjectURL(await r.blob())); AUDIO.play();
}
async function vidReview(action, ids){
  if (!ids) ids = [...document.querySelectorAll('.vidAutoPick:checked')].map(c => c.value);
  if (Array.isArray(ids) && !ids.length){ alert('Tick some samples first.'); return; }
  if (action === 'remove' && !confirm('Remove ' + ids.length + ' sample(s)?')) return;
  await api('POST', '/api/voiceid/review', {action, ids}); vidLoad();
}
async function vidEnroll(){
  const rids = [...document.querySelectorAll('.vidPick:checked')].map(c => c.value);
  if (!rids.length){ $('vidMsg').textContent = 'Tick some recordings first.'; return; }
  $('vidMsg').textContent = 'learning your voice (the first time it downloads a 26 MB model)...';
  const r = await api('POST', '/api/voiceid/enroll', {rids});
  $('vidMsg').innerHTML = r.ok ? '<span class="ok">Added ' + r.added + ' samples' + (r.skipped ? ' (' + r.skipped + ' too short)' : '') + '.</span>' : '<span class="bad">Nothing added: ' + esc(r.status) + '</span>';
  vidLoad();
}
async function vidClear(){
  if (!confirm('Forget your voice profile?')) return;
  await api('POST', '/api/voiceid/clear'); vidLoad();
}
async function loadMemory(){ const m = await api('GET', '/api/panel/memory'); $('memLife').value = m.life_md || ''; $('memNotes').value = m.notes_raw || ''; $('memMsg').textContent = ''; }
async function saveMemory(){
  const r = await api('POST', '/api/panel/memory', {life_md: $('memLife').value, notes_raw: $('memNotes').value});
  $('memMsg').innerHTML = r.ok ? '<span class="ok">Saved. Notch uses it from the next answer.</span>' : '<span class="bad">Not saved</span>';
}
async function loadLast(){
  for (const [id, w] of [['aRaw','raw'],['aClean','clean']]){
    const r = await fetch('/api/panel/last/' + w + '.wav?t=' + Date.now(), {headers:{'x-admin-pin':PIN}});
    if (r.ok) $(id).src = URL.createObjectURL(await r.blob());
  }
}
let volTest = null;
function drawVol(v) {
  if (!v || !v.levels) return;
  $('vbar').innerHTML = Array.from({length: v.levels}, (_, i) =>
    `<i class="${i < v.level ? 'on' : ''}" style="height:${12 + i * 2.4}px" title="${i + 1}" onclick="vol({level:${i + 1}})"></i>`).join('');
  $('vlvl').textContent = `${v.level} / ${v.levels}`;
  $('vdb').textContent = `(${v.db > 0 ? '+' : ''}${Math.round(v.db)} dB)`;
}
async function vol(body) {
  drawVol(await api('POST', '/api/panel/volume', body));
  clearTimeout(volTest);                     // after you stop clicking: Notch says a few words at that level
  volTest = setTimeout(() => api('POST', '/api/panel/volume', {test: true}), 700);
}
async function loadVol() { try { drawVol(await api('GET', '/api/panel/volume')); } catch (e) {} }
loadOverview(); loadLast(); loadVol(); setInterval(loadOverview, 4000); setInterval(loadVol, 8000);
if (location.hash) show(location.hash.slice(1));
</script></body></html>"""
