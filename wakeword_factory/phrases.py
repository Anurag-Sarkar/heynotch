"""
What the synthetic voices say.

POSITIVE   "Hey Notch" in many ways (English voices) and in Devanagari (Hindi voices, so it gets the Indian accent).
NEAR_MISS  things that SOUND close and must NOT wake Notch (the most useful negatives).
SENTENCES  ordinary talk - English, Hinglish, Hindi - generated from templates so there are thousands of different ones.
"""

import random

POSITIVE_EN = [
    "hey notch", "hey notch", "hey notch", "hey, notch", "hey notch!", "hey notch?", "hey notch.",
    "hey, notch!", "heyy notch", "hey notch...", "Hey Notch", "hey notch,",
]
POSITIVE_HI = ["हे नॉच", "हे नॉच!", "हेय नॉच", "हे, नॉच", "हे नॉच?"]

NEAR_MISS_EN = [
    "hey", "notch", "hey not much", "hey scotch", "hey watch", "hey match", "hey nacho", "hey nachos",
    "hey notion", "hey nautch", "hey nick", "hey notes", "a notch", "the notch", "hey bot", "hey not now",
    "hey nash", "hey north", "hey norm", "hey mitch", "hey natasha", "hey not yet", "hey note", "notch it",
    "top notch", "hey latch", "hey patch", "hey batch", "hey noche", "hey knotted", "hey not sure",
    "hey, not me", "hey siri", "hey google", "alexa", "hey there", "hey man", "hey nora", "hey noah",
    "hey nidhi", "hey rohan", "hey anurag", "hey coach", "hey roach", "hey notice", "hey nothing",
    "hey not bad", "hey not here", "hey nachiket", "hey nancy", "hey neha", "hey nitin", "hey naughty",
    "a notch higher", "one notch", "notch up", "hey, what's up", "hey buddy", "hey bro", "hey listen",
    "hey look", "hey wait", "hey stop", "hey you", "hey, not again", "nachos please", "hey, natch",
    "hay notch", "hey nutch", "hey knock", "hey knob", "hey nod", "hey lodge", "hey dodge", "hey botch",
]
NEAR_MISS_HI = [
    "हे", "नाच", "हे नाच", "अरे नाच", "हे मैच", "नोट", "हे नोट", "नॉट", "हे बच्चा", "हे भगवान", "अच्छा",
    "हाँ", "नहीं", "चलो", "हे राम", "अरे यार", "नाचो", "नाच गाना", "हे नाचो", "अरे नॉट", "हे मच", "हेलो",
]

# ---------------------------------------------------------------- ordinary talk
_EN_START = ["I think", "so basically", "you know", "honestly", "wait", "okay so", "listen", "actually", "yeah",
             "no no", "by the way", "anyway", "look", "hmm", "right", "well"]
_EN_SUBJ = ["the printer", "my phone", "the meeting", "the client", "your brother", "this laptop", "the order",
            "dinner", "the train", "my manager", "the shipment", "the movie", "the match", "this design",
            "the kids", "our team", "the guy from the shop", "the weather", "my mom", "the delivery"]
_EN_PRED = ["is running late", "was really good", "needs to be fixed", "should be done by tonight",
            "didn't work again", "is on the table", "costs too much", "will start at seven",
            "is not answering", "looks amazing", "broke yesterday", "came early today",
            "has to be checked", "got cancelled", "is almost finished", "needs more filament",
            "was so boring", "is in the other room", "keeps making that noise", "is waiting outside"]
_EN_END = ["", "", "right?", "you know?", "I guess", "for sure", "let's see", "trust me", "no idea", "okay?"]

_HG_START = ["yaar", "arre", "bhai", "dekho", "sun na", "acha", "matlab", "haan toh", "chal", "accha suno", "pata hai"]
_HG_MID = ["kal meeting hai", "khana ready hai", "printer phir se ruk gaya", "order abhi tak nahi aaya",
           "main thoda late ho jaunga", "woh client bahut irritate kar raha hai", "aaj bahut garmi hai",
           "match dekha kya", "chai banao na", "kaam khatam karke aata hoon", "phone charge pe laga do",
           "mujhe neend aa rahi hai", "kal subah jaldi uthna hai", "yeh design achha lag raha hai",
           "paisa transfer kar diya", "TV band kar do", "bahar baarish ho rahi hai", "woh file bhej do",
           "shaam ko market chalenge", "abhi busy hoon"]
_HG_END = ["", "na", "yaar", "theek hai", "samjhe", "bas", "pakka", "chalo"]

_HI_START = ["अरे", "सुनो", "देखो", "अच्छा", "हाँ तो", "यार", "चलो", "मतलब"]
_HI_MID = ["कल मीटिंग है", "खाना तैयार है", "मैं थोड़ा लेट हो जाऊंगा", "आज बहुत गर्मी है", "चाय बना दो",
           "फोन चार्ज पर लगा दो", "मुझे नींद आ रही है", "बाहर बारिश हो रही है", "शाम को बाज़ार चलेंगे",
           "अभी काम चल रहा है", "वो फाइल भेज दो", "टीवी बंद कर दो", "बच्चे स्कूल गए", "कल सुबह जल्दी उठना है",
           "दाल में नमक कम है", "गाड़ी बाहर खड़ी है", "मैच शुरू हो गया", "पैसे भेज दिए"]
_HI_END = ["", "ना", "यार", "ठीक है", "समझे", "बस", "पक्का"]


def sentence_en(rng: random.Random) -> str:
    s = f"{rng.choice(_EN_START)} {rng.choice(_EN_SUBJ)} {rng.choice(_EN_PRED)} {rng.choice(_EN_END)}".strip()
    if rng.random() < 0.3:
        s += f", and {rng.choice(_EN_SUBJ)} {rng.choice(_EN_PRED)}"
    return s


def sentence_hinglish(rng: random.Random) -> str:
    return f"{rng.choice(_HG_START)} {rng.choice(_HG_MID)} {rng.choice(_HG_END)}".strip()


def sentence_hi(rng: random.Random) -> str:
    return f"{rng.choice(_HI_START)} {rng.choice(_HI_MID)} {rng.choice(_HI_END)}".strip()
