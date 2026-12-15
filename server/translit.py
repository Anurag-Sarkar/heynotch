"""
Hindi in Devanagari -> Hindi in plain Latin letters, the way people type Hinglish ("मैं ठीक हूँ" -> "main theek hoon").

Soniox writes Hindi in Devanagari. Before it, Sarvam's "translit" mode gave Latin letters, and Haiku, the website and
the logs are used to that, so speech-to-text output goes through latin() (config.STT_MODE = "translit", the default).
English words and anything that isn't Devanagari pass through unchanged.

How: each letter has a Latin spelling; the vowel every consonant carries ("a") is dropped at the end of a word and in
the middle where Hindi drops it too (karana -> karna, samajhana -> samajhna); long vowels get the usual Hinglish
spellings (ii -> ee, uu -> oo at the end of a word). Not a dictionary: rare words may come out a little odd.
"""

import re

_CONS = {
    "क": "k", "ख": "kh", "ग": "g", "घ": "gh", "ङ": "n",
    "च": "ch", "छ": "chh", "ज": "j", "झ": "jh", "ञ": "n",
    "ट": "t", "ठ": "th", "ड": "d", "ढ": "dh", "ण": "n",
    "त": "t", "थ": "th", "द": "d", "ध": "dh", "न": "n",
    "प": "p", "फ": "ph", "ब": "b", "भ": "bh", "म": "m",
    "य": "y", "र": "r", "ल": "l", "व": "v", "श": "sh", "ष": "sh", "स": "s", "ह": "h",
    "ळ": "l",
}
_NUKTA_CONS = {"क": "q", "ख": "kh", "ग": "gh", "ज": "z", "फ": "f", "ड": "r", "ढ": "rh", "य": "y"}
_PRECOMPOSED = {"क़": "क़", "ख़": "ख़", "ग़": "ग़", "ज़": "ज़", "ड़": "ड़", "ढ़": "ढ़",
                "फ़": "फ़", "य़": "य़"}
_VOWELS = {"अ": "a", "आ": "aa", "इ": "i", "ई": "ee", "उ": "u", "ऊ": "oo", "ऋ": "ri", "ए": "e", "ऐ": "ai",
           "ओ": "o", "औ": "au", "ऑ": "o", "ऍ": "e"}
_SIGNS = {"ा": "aa", "ि": "i", "ी": "ee", "ु": "u", "ू": "oo", "ृ": "ri",
          "े": "e", "ै": "ai", "ो": "o", "ौ": "au", "ॉ": "o", "ॅ": "e"}
_VIRAMA, _NUKTA = "्", "़"
_NASAL = {"ं": "n", "ँ": "n"}          # anusvara, chandrabindu
_DIGITS = {chr(0x0966 + i): str(i) for i in range(10)}
_PUNCT = {"।": ".", "॥": "."}
_DEVA = re.compile(r"[ऀ-ॿ]")
_WORD = re.compile(r"[ऀ-ॿ]+")

# a few very common words whose everyday Hinglish spelling the rules don't reach
_COMMON = {"मैं": "main", "में": "mein", "हैं": "hain", "है": "hai", "हूँ": "hoon", "हूं": "hoon", "यह": "yeh",
           "वह": "voh", "कि": "ki", "क्या": "kya", "नहीं": "nahi", "हाँ": "haan", "हां": "haan", "भी": "bhi",
           "तो": "to", "और": "aur", "कर": "kar", "रहा": "raha", "रही": "rahi", "रहे": "rahe", "कुछ": "kuch",
           "बहुत": "bahut", "अच्छा": "accha", "ठीक": "theek", "एक": "ek", "अब": "ab", "सब": "sab", "कब": "kab",
           "जब": "jab", "तब": "tab", "मुझे": "mujhe", "तुम": "tum", "आप": "aap", "हम": "hum", "क्यों": "kyon",
           "कैसे": "kaise", "कहाँ": "kahan", "कहां": "kahan", "यार": "yaar", "बस": "bas", "मत": "mat"}


def _syllables(word: str) -> list:
    """[(consonants, vowel, nasal, inherent)] - inherent = the vowel is the unwritten "a"."""
    for k, v in _PRECOMPOSED.items():
        word = word.replace(k, v)
    out, i, n = [], 0, len(word)
    while i < n:
        ch = word[i]
        if ch in _CONS:
            cons = []
            while i < n and word[i] in _CONS:
                c = word[i]
                lat = _CONS[c]
                if i + 1 < n and word[i + 1] == _NUKTA:
                    lat = _NUKTA_CONS.get(c, lat)
                    i += 1
                cons.append(lat)
                i += 1
                if i < n and word[i] == _VIRAMA:          # half letter: the next consonant joins it
                    i += 1
                    if i < n and word[i] in _CONS:
                        continue
                    out.append(("".join(cons), "", "", False))
                    cons = None
                    break
                break
            if cons is None:
                continue
            vowel, inherent = "a", True
            if i < n and word[i] in _SIGNS:
                vowel, inherent = _SIGNS[word[i]], False
                i += 1
            nasal = ""
            if i < n and word[i] in _NASAL:
                nasal = "n"
                i += 1
            out.append(("".join(cons), vowel, nasal, inherent))
        elif ch in _VOWELS:
            i += 1
            nasal = ""
            if i < n and word[i] in _NASAL:
                nasal = "n"
                i += 1
            out.append(("", _VOWELS[ch], nasal, False))
        else:
            i += 1                                      # a stray sign: skip it
    return out


def _word(word: str) -> str:
    if word in _COMMON:
        return _COMMON[word]
    syl = _syllables(word)
    if not syl:
        return ""
    keep = [True] * len(syl)
    # the unwritten "a" goes at the end of a word (kamal, not kamala)...
    if len(syl) > 1 and syl[-1][3] and not syl[-1][2]:
        keep[-1] = False
    # ...and between a vowel and a consonant that has a vowel after it (karana -> karna)
    for j in range(len(syl) - 2, 0, -1):           # right to left, like Hindi itself (samajhna)
        if syl[j][3] and not syl[j][2] and keep[j - 1] and syl[j - 1][1] and syl[j + 1][0] and syl[j + 1][1] \
                and keep[j + 1]:
            keep[j] = False
    s = []
    for j, (c, v, nas, _) in enumerate(syl):
        s.append(c + (v if keep[j] else "") + nas)
    w = "".join(s)
    w = re.sub(r"aa$", "a", w)                           # ka, raha, accha: a final long a is written a
    if sum(1 for j, x in enumerate(syl) if keep[j] and x[1]) > 1:
        w = w.replace("aa", "a")                          # dilana, bahar, batao (one syllable keeps it: kaam, yaad)
    return w


def latin(text: str) -> str:
    """Devanagari words in `text` -> Latin letters. Text without Devanagari comes back unchanged."""
    if not text or not _DEVA.search(text):
        return text
    for k, v in {**_DIGITS, **_PUNCT}.items():
        text = text.replace(k, v)
    return _WORD.sub(lambda m: _word(m.group(0)), text)
