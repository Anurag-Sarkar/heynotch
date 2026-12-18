# How server/life_pack.json was made (props + activities). Editing the JSON directly is fine too.
# Run: python3 server/life_pack_make.py server/life_pack.json, then python3 firmware/notch/make_default_life.py
import json, sys

PAL = {"W": "#f4f1ff", "Y": "#ffe14d", "O": "#ffb347", "R": "#ff5a5a", "P": "#ff4fb3", "B": "#5fa0ff", "C": "#3cf2ff",
       "G": "#6cff8a", "N": "#b07a45", "K": "#6b7286", "L": "#c4cad8", "V": "#b9a0ff", "D": "#2fae5a"}
props = {}
def prop(name, rows, px=6):
    used = sorted({c for r in rows for c in r if c not in ". "})
    props[name] = {"px": px, "pal": {c: PAL[c] for c in used}, "rows": rows}

prop("book", ["BWWWWWWBWWWWWWB", "BWKKKKWBWKKKKWB", "BWWWWWWBWWWWWWB", "BWKKKWWBWKKKKWB", "BWWWWWWBWWWWWWB",
              "BWKKKKWBWKKKWWB", "BWWWWWWBWWWWWWB", "BBBBBBBBBBBBBBB"])
prop("book2", ["BWWWWWWBWWWWWWB", "BWKKKWWBWKKKWWB", "BWWWWWWBWWWWWWB", "BWKKKKWBWKKWWWB", "BWWWWWWBWWWWWWB",
               "BWKKWWWBWKKKKWB", "BWWWWWWBWWWWWWB", "BBBBBBBBBBBBBBB"])
prop("magnifier", ["..LLLL....", ".LCCCCL...", "LCCWCCCL..", "LCWCCCCL..", "LCCCCCCL..", ".LCCCCL...",
                   "..LLLLNN..", "......NN..", ".......NN.", "........NN"])
prop("bulb", ["..YYYY..", ".YYWWYY.", "YYWYYYYY", "YYYYYYYY", "YYYYYYYY", ".YYYYYY.", "..YYYY..", "..LLLL..",
              "..KKKK..", "...LL..."])
def ball(name, c):
    prop(name, ["..%s%s%s%s.." % (c, c, c, c), ".%s%sW%s%s%s." % (c, c, c, c, c), "%s%sW%s%s%s%s%s" % ((c,) * 2 + (c,) * 5),
                c * 8, c * 8, c * 8, "." + c * 6 + ".", ".." + c * 4 + ".."], 6)
ball("ball", "R"); ball("jugR", "R"); ball("jugB", "B"); ball("jugY", "Y")
prop("mug", ["WWWWWWWW..", "WNNNNNNW..", "WWWWWWWWWW", "WWWWWWWW.W", "WWWWWWWW.W", "WWWWWWWWWW", "WWWWWWWW..",
             ".WWWWWW..."])
prop("steam", [".L..L.", "L..L..", ".L..L.", "..L..L", ".L..L."], 4)
prop("fly", ["LL.LL", ".LKL.", ".KKK.", "..K.."], 4)
prop("bubble", ["..CCC..", ".C...C.", "C.W...C", "C.....C", "C.....C", ".C...C.", "..CCC.."], 6)
prop("hpband", ["........KKKKKKKKKKKKKKKKKKKKKKKK........", ".....KKK........................KKK.....",
                "...KK..............................KK...", "..K..................................K..",
                ".K....................................K.", "K......................................K"], 6)
prop("hpcup", [".RRRR.", "RRRRRR", "RRKKRR", "RRKKRR", "RRKKRR", "RRKKRR", "RRRRRR", ".RRRR."], 6)
prop("pad", [".VVVVVVVVVVVV.", "VVWVVVVVVVRVVV", "VWWWVVVVVVVVBV", "VVWVVVVVVGVVVV", "VVVVVVVVVVVVVV",
             "VVV........VVV", ".V..........V."], 6)
prop("sheep", ["..WWWWWW..", ".WWWWWWWWK", "WWWWWWWWKK", "WWWWWWWWKW", ".WWWWWWWW.", "..K..K....", "..K..K...."], 6)
prop("fence", ["N...N...N...N", "NNNNNNNNNNNNN", "N...N...N...N", "NNNNNNNNNNNNN", "N...N...N...N"], 6)
prop("moon", ["..YYYY..", ".YYY....", "YYY.....", "YYY.....", "YYY.....", "YYY.....", ".YYY....", "..YYYY.."], 6)
prop("star", ["..Y..", ".YYY.", "YYYYY", ".YYY.", ".Y.Y."], 4)
prop("gear", ["...L.L...", ".LLLLLLL.", ".LL...LL.", "LL.....LL", ".L.....L.", "LL.....LL", ".LL...LL.", ".LLLLLLL.",
              "...L.L..."], 6)
prop("gear2", [".L.....L.", "LLLLLLLLL", ".LL...LL.", ".L.....L.", ".L.....L.", ".L.....L.", ".LL...LL.", "LLLLLLLLL",
               ".L.....L."], 6)
prop("cookie", ["..NNNNN..", ".NNKNNNN.", "NNNNNNKNN", "NKNNNNNNN", "NNNNKNNNN", "NNNNNNNKN", "NNKNNNNNN", ".NNNNKNN.",
                "..NNNNN.."], 6)
prop("cookie2", ["..NNN....", ".NNKN....", "NNNNNN...", "NKNNNNNN.", "NNNNKNNNN", "NNNNNNNKN", "NNKNNNNNN", ".NNNNKNN.",
                 "..NNNNN.."], 6)
prop("cookie3", [".........", ".........", ".........", "....NN...", "...NNKN..", "..NNNNNN.", ".NNKNNNN.", ".NNNNN...",
                 "..NN....."], 6)
prop("crumbs", ["N...N.", "..N...", "N..N.N"], 6)
prop("plant1", ["...G....", "..GGG...", "...G....", "OOOOOOOO", ".OOOOOO.", ".OOOOOO.", "..OOOO.."], 6)
prop("plant2", [".G...G..", "GGG.GGG.", ".GG.GG..", "...G....", "...G....", "OOOOOOOO", ".OOOOOO.", ".OOOOOO.", "..OOOO.."], 6)
prop("plant3", ["...PPP..", "..PPYPP.", "...PPP..", ".G..G.G.", "GGG.G.GG", ".GG.GGG.", "....G...", "OOOOOOOO", ".OOOOOO.",
                ".OOOOOO.", "..OOOO.."], 6)
prop("can", ["...BBB....", "..B...B...", "BBBBBBB..B", "BBBBBBB.B.", "BBBBBBBB..", "BBBBBBB...", ".BBBBB...."], 6)
prop("drop", [".C.", "CCC", "CCC", ".C."], 4)
canvas_base = ["NNNNNNNNNNNN", "{}", "{}", "{}", "{}", "{}", "{}", "NNNNNNNNNNNN", "..N......N..", ".N........N."]
def canvas(name, inner):
    rows, k = [], 0
    for r in canvas_base:
        if r == "{}": rows.append("N" + inner[k] + "N"); k += 1
        else: rows.append(r)
    prop(name, rows, 5)
canvas("canvas1", ["WWWWWWWWWW"] * 6)
canvas("canvas2", ["WWWWWWWYYW", "WWWWWWYYYY", "WWWWWWWYYW", "WWWWWWWWWW", "GGGWWWWWWW", "GGGGGWWWWW"])
canvas("canvas3", ["BBBBBBBYYB", "BBBBBBYYYY", "BBBBBBBYYB", "BBBBBGBBBB", "GGGBGGGBBB", "GGGGGGGGGG"])
prop("brush", ["..R", "..R", ".N.", ".N.", "N..", "N.."], 6)
prop("hat", ["..KKKKKK..", "..KKKKKK..", "..KKKKKK..", "..KKKKKK..", "..RRRRRR..", "..KKKKKK..", "KKKKKKKKKK"], 6)
prop("rabbit", [".W...W.", ".WP.PW.", ".WP.PW.", ".WWWWW.", "WWKWKWW", "WWWPWWW", ".WWWWW."], 6)
prop("wand", ["LLLLLLWW"], 6)
prop("tissue", ["..W.W...", ".WWWWW..", "WWWWWWW.", "LLLLLLLL", "L......L", "L......L", "LLLLLLLL"], 6)
prop("phone", ["LLLLLL", "LCCCCL", "LCCCCL", "LCCCCL", "LCCCCL", "LCCCCL", "LCCCCL", "LLLLLL", "LLWWLL", "LLLLLL"], 4)
prop("camera", ["...LLL......", "LLLLLLLLLLLL", "LLLLKKKKLLLL", "LLLKCCCCKLLL", "LLLKCWCCKLLL", "LLLKCCCCKLLL",
                "LLLLKKKKLLLL", "LLLLLLLLLLLL"], 6)
prop("flash", ["...W...", ".W.W.W.", "..WWW..", "WWWWWWW", "..WWW..", ".W.W.W.", "...W..."], 7)
prop("sun", ["Y...Y...Y", ".Y.....Y.", "...YYY...", "..YYYYY..", "Y.YYYYY.Y", "..YYYYY..", "...YYY...", ".Y.....Y.",
             "Y...Y...Y"], 6)
prop("cloud", ["....LLL.....", "..LLLLLLL...", ".LLLLLLLLLL.", "LLLLLLLLLLLL", "LLLLLLLLLLLL", ".LLLLLLLLLL."], 6)
prop("umbrella", ["....RRR....", "..RRRRRRR..", ".RRRRRRRRR.", "RRRRRRRRRRR", "R..R..R..R.", ".....N.....", ".....N.....",
                  ".....N.....", "...N.N.....", "....N......"], 6)
prop("rain", [".B", "BB", "BB"], 4)
prop("rod", ["N...........", ".N..........", "..N.........", "...N........", "....N.......", ".....N......",
             "......N.....", ".......N...."], 6)
prop("fish", [".OOOO...O", "OOWKOO.OO", "OOOOOOOOO", "OOOOOO.OO", ".OOOO...O"], 6)
prop("water", ["..BB....BB....BB..", "BB..BBBB..BBBB..BB"], 6)
for c in "RBY":
    prop("block" + c, [c * 5, c + "W" + c * 3, c * 5, c * 5, c * 5], 6)
prop("dumbbell", ["LL........LL", "LLL......LLL", "LLLLLLLLLLLL", "LLL......LLL", "LL........LL"], 6)
prop("thought", ["...WWWWWWWW...", ".WW........WW.", "W............W", "W............W", "W............W",
                 ".WW........WW.", "...WWWWWWWW...", "..........W...", "...........W.."], 6)
prop("pizza", ["OOOOOOOOO", ".YYRYYRY.", ".YYYYYYY.", "..YRYYY..", "...YYY...", "...YRY...", "....Y...."], 4)
prop("giftbox", ["RRRRYRRRR", "RRRRYRRRR", "RRRRYRRRR", "YYYYYYYYY", "RRRRYRRRR", "RRRRYRRRR", "RRRRYRRRR"], 6)
prop("giftlid", ["..YY.YY..", "...YYY...", "RRRRYRRRR", "RRRRYRRRR"], 6)
prop("clock", ["Y.......Y", ".WWWWWWW.", "WW..K..WW", "W...K...W", "W...K...W", "W.......W", "WW.....WW", ".WWWWWWW.",
               ".W.....W."], 6)
prop("clock2", ["Y.......Y", ".WWWWWWW.", "WW.....WW", "W.......W", "W...KKK.W", "W.......W", "WW.....WW", ".WWWWWWW.",
                ".W.....W."], 6)
prop("laptop", ["..LLLLLLLLLL..", "..LCCCCCCCCL..", "..LCWWCCWCCL..", "..LCCCCCCCCL..", "..LCWCWWCCCL..",
                "..LLLLLLLLLL..", "LLLLLLLLLLLLLL", ".LKLKLKLKLKLK."], 6)
prop("laptop2", ["..LLLLLLLLLL..", "..LCCCCCCCCL..", "..LCWWCWWCCL..", "..LCCCCCCCCL..", "..LCWWWCWCCL..",
                 "..LCCCCCCCCL..", "LLLLLLLLLLLLLL", ".LKLKLKLKLKLK."], 6)
prop("plane", ["W........", "WWW......", "WWWWWWWWW", "WWW..LL..", "W........"], 6)
prop("guitar", ["....LL", "....N.", "...N..", "...N..", "..N...", ".OOO..", "OOOOO.", "OOKOO.", "OOOOO.", ".OOO.."], 7)
prop("check", [".......G", "......GG", "G....GG.", "GG..GG..", ".GGGG...", "..GG...."], 6)

A = []
def act(name, steps, weight=1.0, cool=900, when="any", time="any"):
    A.append({"name": name, "weight": weight, "cool": cool, "when": when, "time": time, "steps": steps})
def S(t, **kw): d = {"t": t}; d.update(kw); return d
def show(t, id, img, x, y, px=None, how="pop", **kw):
    if y >= 140: y += 14                      # under the mouth, not on it
    o = {"id": id, "img": img, "x": x, "y": y, "in": how}
    if px: o["px"] = px
    return S(t, show=o, **kw)
def move(t, id, x, y, ms, ease="inout", arc=0, **kw):
    if 140 <= y < 230: y += 14
    o = {"id": id, "x": x, "y": y, "ms": ms, "ease": ease}
    if arc: o["arc"] = arc
    return S(t, move=o, **kw)
def img(t, id, im, **kw): return S(t, img={"id": id, "img": im}, **kw)
def bob(t, id, amp, ms): return S(t, bob={"id": id, "amp": amp, "ms": ms})
def hide(t, id="*", how="pop", **kw): return S(t, hide={"id": id, "out": how}, **kw)

# 1. research: a book and a magnifying glass, then an idea
act("research", [
    S(0, mood="curious", ms=9000), show(0, "b", "book", 0, 165, sound="pop"),
    show(300, "m", "magnifier", -70, 150, 4), S(600, look=[0, -14], lookMs=6500),
    move(800, "m", 40, 150, 1400), S(800, track="m"),
    move(2300, "m", -50, 168, 1300), img(2300, "b", "book2", sound="page"),
    move(3700, "m", 30, 146, 1200), S(5000, track="", mood="thinking", ms=1800), hide(5000, "m"),
    show(6600, "i", "bulb", 0, -168, 5, "drop", sound="ding", mood="joy", ms=2400, gesture="perk"),
    S(6800, say="just read something fascinating"), hide(8800)], weight=1.2, cool=900, time="day")
# 2. juggling three balls, and one gets away
j = [S(0, mood="excited", ms=8000), show(0, "a", "jugR", -70, 170), show(150, "b", "jugB", 0, 170), show(300, "c", "jugY", 70, 170),
     S(500, track="b")]
pos = {"a": -70, "b": 0, "c": 70}
t = 600
for k in range(3):
    j.append(move(t, "a", 70, 170, 800, "linear", 190, sound="tick")); j.append(move(t + 400, "b", 0, 170, 800, "linear", 230))
    j.append(move(t + 800, "c", -70, 170, 800, "linear", 190, sound="tick"))
    j.append(move(t + 1200, "a", -70, 170, 800, "linear", 190)); j.append(move(t + 1600, "c", 70, 170, 800, "linear", 190, sound="tick"))
    t += 2000
j += [move(t, "b", 150, 260, 900, "in", 160, sound="whoosh"), S(t + 300, track="", mood="shy", ms=1500, sound="oops"),
      hide(t + 1200), S(t + 1400, mood="joy", ms=1500, anim="Squint smile")]
act("juggle", j, cool=1200)
# 3. playing with a ball
act("play ball", [
    show(0, "b", "ball", -150, 160, how="drop", sound="boing"), S(300, track="b", mood="excited", ms=7000),
    move(700, "b", -50, 160, 500, "linear", 70, sound="boing"), move(1200, "b", 50, 160, 500, "linear", 60, sound="boing"),
    move(1700, "b", 150, 160, 500, "linear", 50, sound="boing"), move(2400, "b", 40, 160, 600, "linear", 80, sound="boing"),
    move(3000, "b", -80, 160, 600, "linear", 60, sound="boing"), move(3800, "b", 320, 175, 900, "in", sound="whoosh"),
    S(4600, track="", mood="sad", ms=1600, sound="aww"), show(5800, "b", "ball", -320, 160, how="none"),
    move(5800, "b", -60, 160, 900, "out", 60, sound="boing"), S(6000, track="b", mood="joy", ms=2000, gesture="wiggle"),
    S(7200, track=""), hide(7400)], weight=1.1, cool=700)
# 4. reading a book quietly
rb = [S(0, mood="content", ms=10000), show(0, "b", "book", 0, 165, how="fade")]
t = 400
for k in range(3):
    rb += [S(t, look=[-10, -14], lookMs=900), S(t + 900, look=[10, -14], lookMs=900), S(t + 1800, look=[-10, -16], lookMs=900),
           img(t + 2700, "b", "book2" if k % 2 == 0 else "book", sound="page")]
    t += 3000
rb += [hide(t, how="fade", fx="sparkle"), S(t + 200, mood="happy", ms=1500)]
act("read a book", rb, cool=1200)
# 5. a cup of coffee
act("coffee", [
    show(0, "m", "mug", 70, 165), show(200, "s", "steam", 70, 118, how="fade"), bob(200, "s", 5, 1200), S(0, mood="content", ms=6000),
    move(1500, "m", 20, 128, 700), move(1500, "s", 20, 82, 700), S(2200, sound="slurp", mood="joy", ms=1500),
    move(2900, "m", 70, 165, 700), move(2900, "s", 70, 118, 700), S(3600, sound="ahh", fx="sparkle"),
    move(4800, "m", 20, 128, 700), move(4800, "s", 20, 82, 700), S(5500, sound="slurp"),
    move(6200, "m", 70, 165, 700), move(6200, "s", 70, 118, 700), hide(7200, how="fade")], cool=1800, time="day")
# 6. catching a fly
fly = [show(0, "f", "fly", -170, -110, how="fade", sound="buzz"), S(200, track="f", mood="suspicious", ms=6500)]
path = [(-40, -175, 900), (120, -90, 800), (40, -160, 700), (-120, -40, 800), (70, -25, 700), (150, -140, 800), (0, -120, 700)]
t = 300
for x, y, ms in path:
    fly.append(move(t, "f", x, y, ms, "inout", 30, sound="buzz" if t % 2 else "")); t += ms
fly = [s for s in fly if s.get("sound", "x") != ""]
fly += [S(t, gesture="perk", sound="chomp", mood="smug", ms=2000), hide(t, "f"), S(t + 100, track=""),
        S(t + 900, anim="Squint smile")]
act("catch a fly", fly, cool=1200)
# 7. blowing bubbles
bb = [S(0, mood="love", ms=7500)]
for k, (x0, x1, d) in enumerate([(-60, -100, 3400), (20, 40, 3000), (80, 130, 2800), (-20, -40, 3200), (50, 90, 2900)]):
    id = "b%d" % k; t0 = k * 700
    bb += [show(t0, id, "bubble", x0, 195, how="fade", sound="bubble"), bob(t0, id, 7, 900),
           move(t0 + 100, id, x1, -150 - 20 * (k % 2), d, "out"), hide(t0 + d + 100, id, sound="pop")]
bb += [S(800, track="b1"), S(3800, track="b3"), S(6400, track="", mood="joy", ms=1500)]
act("bubbles", bb, cool=900)
# 8. headphones on, bopping along
hp = [show(0, "h", "hpband", 0, -122, how="drop"), show(200, "l", "hpcup", -180, -5), show(200, "r", "hpcup", 180, -5),
      S(300, mood="content", ms=9000, sound="hum")]
for k in range(10):
    hp.append(S(600 + k * 650, gesture="nod" if k % 2 == 0 else "", fx="notes" if k % 3 == 0 else ""))
hp = [{kk: vv for kk, vv in s.items() if vv != ""} for s in hp]
hp += [S(4200, sound="hum"), hide(7600), S(7800, mood="happy", ms=1500)]
act("headphones", hp, weight=.8, cool=1500)
# 9-10. a video game: winning, and losing
def game(name, win):
    g = [show(0, "p", "pad", 0, 168), S(0, mood="squint", ms=7000), S(300, look=[0, -6], lookMs=5000)]
    for k in range(8):
        g.append(S(500 + k * 600, sound="beeps" if k % 3 == 0 else "click", look=[(-12 if k % 2 else 12), -4], lookMs=600))
    g.append(S(2800, gesture="perk"))
    if win: g += [S(5400, sound="tada", mood="joy", ms=2500, fx="confetti", gesture="wiggle")]
    else: g += [S(5400, sound="aww", mood="sad", ms=2500, anim="Shake no")]
    g += [hide(7300)]
    act(name, g, weight=.6, cool=2400, when="present")
game("video game (win)", True); game("video game (lose)", False)
# 11. counting sheep at night
cs = [show(0, "f", "fence", 0, 178), S(0, mood="sleepy", ms=12000)]
for k in range(3):
    t0 = 400 + k * 2600
    cs += [show(t0, "s%d" % k, "sheep", -220, 158, how="none"), S(t0, track="s%d" % k),
           move(t0 + 50, "s%d" % k, 220, 158, 2200, "linear", 70 + 10 * k), S(t0 + 1100, sound="boing", vol=.5),
           hide(t0 + 2300, "s%d" % k, how="none")]
cs += [S(8400, track="", anim="Yawn", sound="snore", fx="zzz"), hide(10500, how="fade")]
act("count sheep", cs, cool=3600, time="night")
# 12. stargazing
sg = [show(0, "m", "moon", -120, -150, how="fade"), S(0, mood="content", ms=9000, look=[5, 20], lookMs=7000)]
for k, (x, y) in enumerate([(30, -185), (100, -150), (160, -95), (-40, -195), (60, -120)]):
    sg += [show(500 + k * 500, "s%d" % k, "star", x, y, how="fade"), bob(500 + k * 500, "s%d" % k, 3, 700 + 150 * k)]
sg += [S(3000, fx="sparkle", sound="sparkle"), S(5500, mood="love", ms=2500), hide(8200, how="fade")]
act("stargaze", sg, cool=3600, time="night")
# 13. a puzzle: gears turning, then an idea
pz = [S(0, mood="thinking", ms=6000), show(0, "g", "gear", -32, -168), show(0, "h", "gear2", 32, -168)]
for k in range(12):
    pz += [img(300 + k * 300, "g", "gear2" if k % 2 == 0 else "gear"), img(300 + k * 300, "h", "gear" if k % 2 == 0 else "gear2", sound="tick" if k % 2 else "")]
pz = [{kk: vv for kk, vv in s.items() if vv != ""} for s in pz]
pz += [hide(4000), show(4200, "i", "bulb", 0, -168, how="drop", sound="ding", mood="joy", ms=2200, gesture="perk"), hide(6200)]
act("solve a puzzle", pz, cool=1200)
# 14. a snack
act("snack", [
    show(0, "c", "cookie", 0, 168), S(0, mood="love", ms=3000), S(300, look=[0, -12], lookMs=4000),
    img(1200, "c", "cookie2", sound="chomp"), img(2400, "c", "cookie3", sound="chomp"),
    hide(3600, "c", how="none", sound="chomp"), show(3600, "k", "crumbs", 0, 175, how="fade"),
    S(3800, mood="joy", ms=1800, gesture="wiggle"), hide(5400, how="fade")], cool=2400)
# 15. watering a plant
wp = [show(0, "p", "plant1", -40, 160), show(200, "c", "can", 110, 110), S(0, mood="content", ms=8000),
      move(600, "c", 40, 105, 800), S(600, track="p")]
for k in range(3):
    t0 = 1500 + k * 450
    wp += [show(t0, "d%d" % k, "drop", 20, 125, how="none"), move(t0, "d%d" % k, -30, 140, 400, "in"), hide(t0 + 420, "d%d" % k, how="none", sound="bubble")]
wp += [img(3000, "p", "plant2", fx="sparkle"), move(3200, "c", 110, 110, 700), img(4300, "p", "plant3", sound="tada", mood="joy", ms=2500),
       S(4400, track=""), hide(6800)]
act("water a plant", wp, cool=3600, time="day")
# 16. painting
pt = [show(0, "v", "canvas1", 40, 160, 4), show(200, "b", "brush", -40, 140), S(0, mood="squint", ms=6000), S(300, track="b")]
for k, (x, y) in enumerate([(10, 140), (50, 150), (30, 165), (70, 145), (20, 155), (60, 168)]):
    pt.append(move(500 + k * 500, "b", x, y, 400, sound="click"))
pt += [img(1500, "v", "canvas2"), img(3300, "v", "canvas3"), move(3800, "b", -60, 140, 500), S(4200, track="", mood="smug", ms=2200, sound="tada", fx="sparkle"),
       hide(6200)]
act("paint", pt, cool=2400)
# 17. a magic trick
act("magic trick", [
    show(0, "h", "hat", 0, 172), show(300, "w", "wand", 80, 120), S(0, mood="smug", ms=3000),
    move(900, "w", 30, 140, 400), S(1300, sound="zap", fx="sparkle"), move(1300, "w", 80, 120, 400),
    show(1900, "r", "rabbit", 0, 160, how="none"), move(1900, "r", 0, 110, 600, "out", sound="tada"),
    S(2100, mood="joy", ms=2200, fx="confetti"), S(2300, track="r"), move(3600, "r", 0, 160, 500, "in"), hide(4100, "r", how="none"),
    S(4100, track=""), hide(4600)], weight=.8, cool=3600)
# 18. a sneeze, with a tissue
act("sneeze", [
    show(0, "t", "tissue", 110, 165), S(0, mood="squint", ms=2000, sound="ahh", look=[0, 10], lookMs=1200),
    S(900, sound="ahh"), S(1700, sound="choo", gesture="nod", mood="surprised", ms=500, fx="sweat"),
    move(2300, "t", 0, 118, 500), move(3000, "t", 110, 165, 500), S(3200, mood="happy", ms=1500, anim="Double blink"),
    hide(4200)], weight=.5, cool=3600)
# 19. a phone call
act("phone call", [
    show(0, "p", "phone", 150, 150), S(0, sound="ring", mood="surprised", ms=900), S(900, sound="ring"),
    move(1500, "p", 192, -20, 600), S(2100, mood="happy", ms=5000, look=[18, 0], lookMs=4500),
    S(2400, sound="bubble"), S(2900, sound="bubble"), S(3500, sound="yay", mood="joy", ms=1500), S(4300, sound="bubble"),
    S(5000, sound="bubble"), move(5600, "p", 150, 150, 600), S(6200, sound="click"), hide(6400)], weight=.6, cool=3600)
# 20. a selfie
act("selfie", [
    show(0, "c", "camera", 0, 165), S(0, mood="happy", ms=4000, look=[0, -10], lookMs=1500),
    S(900, anim="Squint smile"), S(1700, sound="shutter"), show(1700, "f", "flash", 0, 165, how="pop"), hide(2000, "f", how="fade"),
    S(2100, mood="joy", ms=2000, fx="sparkle"), hide(3800)], weight=.7, cool=3600, when="present", time="day")
# 21. the weather changes
act("weather", [
    show(0, "s", "sun", -90, -160), S(0, mood="happy", ms=2500, look=[-8, 18], lookMs=2000),
    show(1200, "c", "cloud", 150, -150, how="fade"), move(1300, "c", -70, -155, 1600), S(2900, mood="sad", ms=2000),
    show(3000, "r1", "rain", -90, -120, how="none"), move(3000, "r1", -95, 180, 900, "in"),
    show(3300, "r2", "rain", -50, -120, how="none"), move(3300, "r2", -55, 180, 900, "in"),
    show(3600, "r3", "rain", -110, -120, how="none"), move(3600, "r3", -115, 180, 900, "in"),
    show(3800, "u", "umbrella", 0, -138, how="drop", mood="smug", ms=2500), hide(4200, "r1", how="none"), hide(4500, "r2", how="none"),
    hide(4800, "r3", how="none"), move(5200, "c", 170, -150, 1500), S(6600, mood="joy", ms=2000), hide(6800, "u"),
    hide(8000, how="fade")], weight=.7, cool=3600, time="day")
# 22. fishing
act("fishing", [
    show(0, "w", "water", 0, 190, how="fade"), show(0, "r", "rod", -110, 115), S(0, mood="content", ms=4000, look=[0, -12], lookMs=4000),
    bob(400, "w", 2, 900), S(2500, mood="surprised", ms=700), show(2600, "f", "fish", 50, 205, how="none"),
    move(2600, "f", 50, 130, 600, "out", 50, sound="splash"), S(2700, track="f", mood="joy", ms=2000),
    move(3500, "f", 70, 205, 600, "in"), hide(4100, "f", how="none", sound="splash"), S(4200, track="", anim="Squint smile"),
    hide(5600, how="fade")], cool=2400)
# 23. building blocks
act("build blocks", [
    S(0, mood="squint", ms=4000), show(0, "a", "blockR", 0, 185, how="drop", sound="drum"),
    show(800, "b", "blockB", 0, 155, how="drop", sound="drum"), show(1600, "c", "blockY", 0, 125, how="drop", sound="drum"),
    S(2200, mood="smug", ms=1200), bob(2600, "c", 3, 300), move(3400, "c", 110, 200, 600, "in", sound="oops"),
    S(3500, mood="confused", ms=1500), hide(4600), S(4800, mood="happy", ms=1200)], cool=1800)
# 24. a little workout
wo = [show(0, "d", "dumbbell", 0, 172), S(0, mood="squint", ms=5000)]
for k in range(4):
    wo += [move(400 + k * 900, "d", 0, 125, 400, "out", sound="drum"), move(800 + k * 900, "d", 0, 172, 400, "in"), S(400 + k * 900, gesture="nod")]
wo += [S(4200, fx="sweat", mood="joy", ms=2000, sound="yay"), hide(5600)]
act("workout", wo, weight=.6, cool=3600, time="day")
# 25. meditating
act("meditate", [
    S(0, mood="content", ms=9000, look=[0, 8], lookMs=8000, sound="om"), S(2500, fx="sparkle"),
    S(4500, sound="om"), S(6500, fx="sparkle"), S(8500, anim="Double blink")], weight=.6, cool=3600)
# 26. dreaming of food
act("dream of pizza", [
    show(0, "t", "thought", 95, -150, how="fade"), show(500, "p", "pizza", 95, -155, how="pop", sound="pop"),
    S(0, mood="love", ms=5000, look=[20, 16], lookMs=4500), bob(600, "p", 4, 900), S(1500, fx="hearts"),
    S(2500, sound="slurp"), hide(4500, how="fade"), S(4700, mood="happy", ms=1200)], cool=2400)
# 27. a present
act("present", [
    show(0, "b", "giftbox", 0, 172), show(0, "l", "giftlid", 0, 141), S(0, mood="curious", ms=2500, look=[0, -12], lookMs=2500),
    S(900, gesture="shake"), move(2200, "l", 90, 60, 600, "out", 70, sound="pop"), S(2300, fx="confetti", sound="tada", mood="joy", ms=2500),
    show(2400, "s", "star", 0, 120, 8, sound="sparkle"), bob(2600, "s", 5, 800), hide(5200)], weight=.5, cool=7200, when="present")
# 28. the alarm clock
act("alarm clock", [
    show(0, "c", "clock", 120, -150), bob(0, "c", 3, 140), S(0, sound="ring", mood="surprised", ms=900, gesture="perk"),
    img(300, "c", "clock2"), S(700, sound="ring"), img(900, "c", "clock"), S(1400, sound="ring"),
    bob(1800, "c", 0, 500), S(1900, sound="click", mood="smug", ms=1500), S(3000, mood="sleepy", ms=1500, anim="Yawn"),
    hide(4500)], weight=.5, cool=7200, time="day")
# 29. typing on a laptop
tp = [show(0, "l", "laptop", 0, 168), S(0, mood="squint", ms=7000, look=[0, -10], lookMs=6000)]
for k in range(14):
    tp.append(S(300 + k * 330, sound="tick" if k % 3 else "click"))
    if k % 4 == 3: tp.append(img(300 + k * 330, "l", "laptop2" if (k // 4) % 2 == 0 else "laptop"))
tp += [show(5200, "k", "check", 0, 110, sound="ding", mood="joy", ms=2000), hide(6800)]
act("typing", tp, cool=1800, when="present", time="day")
# 30. a paper plane
act("paper plane", [
    show(0, "p", "plane", -180, 140), S(0, mood="excited", ms=4000), S(200, track="p"),
    move(500, "p", 180, -140, 2300, "out", 90, sound="whoosh"), S(2900, track="", mood="joy", ms=1500, fx="sparkle"),
    hide(3000, "p", how="fade")], cool=1800)
# 31. playing the guitar
gt = [show(0, "g", "guitar", 70, 150), S(0, mood="joy", ms=7000), bob(0, "g", 3, 600)]
for k in range(4):
    gt += [S(400 + k * 1400, sound="hum" if k in (0, 2) else "", fx="notes", gesture="nod")]
gt = [{kk: vv for kk, vv in s.items() if vv != ""} for s in gt]
gt += [S(6200, sound="tada", fx="confetti"), hide(7200)]
act("guitar", gt, weight=.8, cool=2400)
# 32. a little self check (it's a robot after all)
act("self check", [
    S(0, mood="squint", ms=4000, fx="scan", sound="beeps"), S(900, sound="beep"), S(1300, fx="glitch", sound="zap"),
    S(1600, mood="surprised", ms=800), S(2300, sound="beeps"), show(2600, "k", "check", 0, 150, sound="ding", mood="joy", ms=1800),
    hide(4200)], weight=.6, cool=3600)

pack = {"format": "notch-life", "version": 1, "props": props, "activities": A}
out = json.dumps(pack, separators=(",", ":"))
open(sys.argv[1], "w").write(json.dumps(pack, indent=1, separators=(",", ": ")) + "\n")
print(f"{len(A)} activities, {len(props)} props, {len(out)} bytes compact")
