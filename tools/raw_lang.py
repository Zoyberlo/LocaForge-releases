# Which language is a raw-scanned string in? (stdlib only; used by extract_unity.py's raw byte scan)
# The raw scan sees EVERY language a game ships, and its other languages used to fill the cap ahead of real
# source-language lines (bug #11, Chained Echoes). Two signals, both measured on labelled lines from Chained
# Echoes (Dialogue System fields), Valheim and PEAK (CSV columns) — see .agent/context/decisions.md:
#   1. label_lang()         — a language tag serialized right before the text (exact, when the game has one);
#   2. is_source_language() — common words + orthography, voted symmetrically (a guess; never drops on thin evidence).
import re

# Common words per language. A word listed under several languages counts for each of them, so the English
# list also carries English words that are function words elsewhere (die, war, son, pour, door, ten…): an
# English line containing them then ties instead of being out-voted. Single letters only count lowercase.
_WORDS = {
    "en": """the a an and or but if then than so as at by for from in into of on onto to with without within about
        above after against along among around before behind below between beyond during except inside near off out
        outside over past since through till toward towards under until up upon down i me my mine myself you your
        yours yourself he him his himself she her hers herself it its itself we us our ours ourselves they them their
        theirs themselves this that these those who whom whose what which where when why how is are was were be been
        being am do does did doing done have has had having will would shall should can could may might must not no
        nor yes yeah all any both each every few more most much many other some such only own same too very just also
        again still yet already even ever never always often here there now once soon today get got go going gone went
        come coming came know knew think let see saw seen look make made take took give gave tell told say said want
        need like feel find found try keep well oh okay ok hey hi hello please thank thanks sorry right wait stop help
        one two first last new old good great bad little big long don isn aren wasn weren won didn doesn couldn
        wouldn shouldn haven hasn hadn ll ve re
        die war bin hat man den um fast kind gift mist rat arm hand elf bald ward dank wand car son plus pour ma chat
        pain sale fin dire font lit comment sans tout encore con sin era real solo dice mi tan hay vale dove fine per
        pure sole lo far ago nos sim tu pan hem ben bent heel toe al op var men han kim door hoe pendant ten ale chi
        co com dig dos ed em er gut ha har hast ho hon hun io ki lass mach mam med met mia mon nog par sag ser sig
        ska sus ta tam ton tot van vi ya yo ai ali ciao dem dir fare hasta hola jest kan mir muss nada sera soy tack
        todo vamos aus mere bare til os deg meg mana dan ada""",
    "fr": """le la les un une des du de et est sont suis es êtes sommes ai as a avez avons ont je tu il elle nous vous
        ils elles on ce cet cette ces ça cela ceci qui que quoi quel quelle quels quelles où ne pas plus jamais rien
        mais ou donc car ni pour par sur sous dans avec sans chez vers entre depuis pendant avant après au aux à mon ma
        mes ton ta tes son sa ses notre nos votre vos leur leurs me te se lui moi toi eux très bien aussi encore déjà
        toujours ici là maintenant alors comme comment pourquoi quand si oui non merci bonjour salut voilà voici peut
        peux faut fait faire être avoir aller vais va allez allons vont veux veut voulez dois doit devez sais sait
        savez vois voir dit dire tout tous toute toutes autre autres même chose quelque peu beaucoup trop assez
        vraiment juste attendez attends regardez regarde viens venez serait était étais sera""",
    "de": """der die das den dem des ein eine einen einem einer eines kein keine keinen keinem keiner und oder aber doch
        denn sondern weil dass daß wenn als ob wie was wer wo wohin woher warum wann welche welcher welches ich du er
        sie es wir ihr mich dich sich uns euch mir dir ihm ihn ihnen mein meine meinen meinem meiner dein deine deinen
        deinem sein seine seinen seinem ihre ihren ihrem unser unsere euer eure ist bin bist sind seid war waren wird
        werden wirst wurde hat habe hab hast haben habt hatte kann kannst können muss musst müssen soll sollst sollen
        will willst wollen darf nicht nichts nie niemals noch schon nur auch sehr ganz gut gern gerne hier da dort
        jetzt dann heute mal ja nein bitte danke also so zu zum zur im in an am auf aus bei beim mit nach von vom vor
        über unter durch für gegen ohne um bis seit etwas alles alle viel viele mehr immer wieder wirklich vielleicht
        genau natürlich sicher genug lass lasst los komm kommt geh geht gibt gib mach macht machen sag sagt weiß
        weißt wissen sieh siehst einfach wäre würde könnte sollte möchte""",
    "es": """el la los las un una unos unas y o pero que qué de del al a en con sin por para sobre entre hasta desde es
        son soy eres somos está estás están estoy estamos era fue ser estar hay he has ha hemos han tengo tienes tiene
        tenemos yo tú tu él ella nosotros vosotros ellos ellas usted ustedes me te se nos os le les lo mi mis tus su
        sus nuestro nuestra este esta esto ese esa eso aquí allí ahí ya muy más menos también todo toda todos todas
        nada algo nunca siempre no sí si cuando donde dónde cómo como porque quién quien cuál gracias hola bien bueno
        vamos puedo puedes puede quiero quieres sé creo ahora entonces así aún todavía""",
    "it": """il lo la i gli le un uno una e ed o a ad ma che di del della dei delle al alla ai da dal dalla in nel nella con
        su sul sulla per tra fra è sono sei siamo siete ho hai ha abbiamo avete hanno io tu lui lei noi voi loro mi ti
        ci vi si ne mio mia tuo tua suo sua nostro questo questa quello quella qui qua lì là già molto più anche ancora
        tutto tutti niente nulla sempre mai non sì no se quando dove come perché cosa chi quale grazie ciao bene
        allora adesso ora posso puoi può voglio vuoi devo devi fare essere andiamo ecco proprio solo""",
    "pt": """o a os as um uma uns umas e ou mas que de do da dos das em no na nos nas ao à com sem por para pelo pela é
        são sou somos está estou estão era foi ser estar há tem tenho temos têm eu tu você vocês ele ela nós eles
        elas me te se lhe meu minha teu tua seu sua nosso nossa este esta isto esse essa isso aquele aqui ali aí já
        muito mais também tudo todos nada algo nunca sempre não sim quando onde como porque quem qual obrigado
        obrigada olá bem vamos posso pode quero sei agora então assim ainda for""",
    "pl": """i w z na do nie się to jest że co jak ale o a po od za dla tak czy już jestem jesteś jesteśmy są był
        była było mam masz ma mamy ja ty on ona ono my wy oni mnie mi cię ci go jej nas was mój moja twój twoja jego
        ten ta tego tej tu tam teraz tylko bardzo jeszcze wszystko nic nigdy zawsze dlaczego gdzie kiedy kto który
        dziękuję proszę cześć dobrze może muszę chcę wiem""",
    "nl": """de het een en of maar dat die dit deze is zijn ben bent was waren heb hebt heeft hebben ik jij je hij zij
        ze wij we jullie u mij me mijn jouw haar ons onze hun niet geen wel ook nog al nu hier daar er met van voor
        naar op in aan bij uit om tot over door wat wie waar waarom hoe wanneer ja nee dank bedankt alsjeblieft goed
        kan kun kunnen moet moeten wil wilt willen zal zullen gaan ga gaat kom komt laat weet zie echt heel veel
        meer alles iets niets altijd nooit misschien""",
    "tr": """bir ve bu şu o da de ki mi mı mu mü ne için ile gibi çok daha ama ben sen biz siz onlar var yok evet
        hayır değil şey her hiç nasıl neden nerede kim lütfen""",
    "sv": """och att det som en ett är jag du han hon vi ni de inte med på för av till om men så har var kan ska vill
        mig dig sig oss er här där nu ja nej tack vad varför hur också eller efter ut upp när bara mycket mer alla
        något ingen aldrig alltid""",
    "da": """og i at det er en et den til på med for af ikke der som de har jeg du han hun vi kan vil skal så men om
        fra var mig dig sig os her nu ja nej tak hvad hvor hvorfor hvordan også eller efter ud op når kun meget mere
        alle noget ingen aldrig altid""",
    "no": """og i å det er en et den til på med for av ikke som de har jeg du han hun vi kan vil skal så men om fra var
        meg deg seg oss her nå ja nei takk hva hvor hvorfor hvordan også eller etter ut opp når bare mye mer alle noe
        ingen aldri alltid""",
    "fi": """ja on ei se että en olen olet oli ovat minä sinä hän me te he mitä mikä kuka missä miksi kun jos mutta tai
        niin nyt vain myös kanssa tämä tuo sen sinun minun kiitos hyvä kyllä voi""",
    "id": """yang dan di ke dari ini itu aku kamu dia kita kami mereka tidak bukan ada akan sudah belum juga saja bisa
        harus untuk dengan pada apa siapa kenapa mengapa bagaimana mana kalau jika tapi tetapi atau lagi sangat memang
        ya hanya sekarang nanti bahwa karena oleh seperti sini sana terima kasih""",
}
_WORD_LANGS = {}
for _l, _ws in _WORDS.items():
    for _w in _ws.split():
        _WORD_LANGS.setdefault(_w, set()).add(_l)

# Orthography only some languages use: (language, pattern, weight). A cue alone never drops a short string
# (Valheim's English text has Tettå and Jörmundling); it tips the vote when words are thin.
_CUES = [
    ("en", re.compile(r"(?i)(?:\wn['’]t|\w['’](?:re|ve|ll|d)|\bi['’]m)\b"), 1),   # don't, you're, I'm (not 's: German geht's)
    ("fr", re.compile(r"[  ][!?:;»]"), 2),                    # French typographic space: "Merci !"
    ("fr", re.compile(r"\w [!?](?:\s|$)"), 2),                          # …0 of 16 515 English lines have it
    ("fr", re.compile(r"(?i)\b(?:[cdjlmnst]|qu)['’][aeiouyhéèêàâîôû]"), 1),   # elision c'est, l'homme (weak: L'yehr)
    ("it", re.compile(r"(?i)\b(?:[dl]|un|dell|all|nell|sull|dall|quest|quell)['’][aeiouhèàì]"), 1),
    ("fr", re.compile(r"[çœ]"), 1), ("fr", re.compile(r"[«»]"), 1),
    ("de", re.compile(r"ß"), 2), ("de", re.compile(r"[äöüÄÖÜ]"), 1),
    ("es", re.compile(r"[ñ¿¡]"), 2),
    ("pt", re.compile(r"[ãõ]"), 2), ("pt", re.compile(r"ç"), 1),
    ("it", re.compile(r"[èìò]\b"), 1),
    ("pl", re.compile(r"[ąęłńśźżćŁŚŻŹ]"), 2),
    ("tr", re.compile(r"[ğşıİŞĞ]"), 2),
    ("sv", re.compile(r"[åÅ]"), 1), ("no", re.compile(r"[åÅæøÆØ]"), 1), ("da", re.compile(r"[åÅæøÆØ]"), 1),
    ("cs", re.compile(r"[ěřůĚŘŮ]"), 2),
    ("hu", re.compile(r"[őűŐŰ]"), 2),
    ("ro", re.compile(r"[ășțĂȘȚ]"), 2),
    ("vi", re.compile(r"[ạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹđĐ]"), 2),
]
_MARKUP = re.compile(r"<[^>]+>|\{[^{}]*\}|\[[^\[\]]*\]|%\w")         # tags and placeholders are not words
_STUTTER = re.compile(r"(?i)\b([^\W\d_]{1,3})-(?=\1)")               # "W-w-what", "D-Du", "C-C'est"
_WORD = re.compile(r"[^\W\d_]+(?:-[^\W\d_]+)*")                       # hyphenated compounds stay one token
_LATIN = {"en", "de", "fr", "es", "it", "pt", "pl", "tr", "nl", "sv", "cs", "ro", "hu", "ca", "vi", "da", "no",
          "fi", "nb", "id", "sk", "hr", "sl", "lt", "lv", "et"}

def lang_scores(s):
    """({lang: word hits}, {lang: cue weight}, word count) for s."""
    t = _STUTTER.sub("", _MARKUP.sub(" ", s))
    words = _WORD.findall(t)
    hits, cues = {}, {}
    for w in words:
        if len(w) == 1 and w.isupper():
            if w == "I": hits["en"] = hits.get("en", 0) + 1          # the English pronoun
            continue                                                 # "Press E", "Y Button": key names
        for lang in _WORD_LANGS.get(w.lower(), ()):
            hits[lang] = hits.get(lang, 0) + 1
    for lang, rx, wt in _CUES:
        if rx.search(t): cues[lang] = cues.get(lang, 0) + wt
    return hits, cues, len(words)

_CYRL_SOURCES = {"uk", "bg", "sr", "mk", "be", "kk", "mn", "ky", "tg", "tt", "ba"}   # never "ru": no Russian source

def is_source_language(s, source):
    """False only when s is evidently in ANOTHER language than the source. Unknown → True (keep): a lost source
    line is worse than an extra foreign one."""
    letters = [c for c in _MARKUP.sub(" ", s) if c.isalpha()]       # <color=#36E0D2> is not the line's script
    if not letters: return True
    src = lang_base(source) or (source or "en").lower()[:2]
    if src not in _LATIN:                                            # non-Latin source → don't guess its own script, but
        # a Cyrillic line is no Japanese / Chinese / Korean game's source text: it was Russian slipping into the UI group,
        # Fungus, DS / TextTable base text (inventory 20 #5; never Russian). A Cyrillic source (uk, bg…) keeps it.
        if src not in _CYRL_SOURCES and sum(1 for c in letters if "\u0400" <= c <= "\u04ff") > len(letters) * 0.5: return False
        return True
    if sum(1 for c in letters if ord(c) > 0x024F) > len(letters) * 0.30: return False   # Cyrillic/CJK/Thai… text
    hits, cues, nw = lang_scores(s)
    own = hits.get(src, 0) + cues.get(src, 0)
    for lang in set(hits) | set(cues):
        if lang == src: continue
        w = hits.get(lang, 0); other = w + cues.get(lang, 0)
        if other <= own: continue
        if src in _WORDS:
            if other >= 2 or (nw <= 3 and w >= 1): return False      # one foreign WORD settles only a short string
        elif other >= 2 and other * 3 >= nw: return False            # no word list for the source: need more
    if src == "en":
        if "ß" in s: return False
        acc = sum(1 for c in letters if ord(c) > 0x7F)
        if acc >= 2 and acc > len(letters) * 0.15: return False      # Été, Générique — one accent is a name: Tettå
    return True

# ── language labels ────────────────────────────────────────────────────────────────────────────────────
_ALIAS = {"jp": "ja", "kr": "ko", "cn": "zh", "tw": "zh", "br": "pt", "nb": "no", "latam": "es", "gr": "el",
          "cz": "cs", "dk": "da", "ua": "uk", "se": "sv"}
_CODES = {"en", "fr", "de", "es", "it", "pt", "pl", "ru", "uk", "ja", "ko", "zh", "tr", "nl", "sv", "da", "no",
          "fi", "cs", "hu", "ro", "el", "th", "vi", "ar", "id", "he", "bg", "sk", "ca"}
_NAMES = {"english": "en", "french": "fr", "german": "de", "spanish": "es", "italian": "it", "portuguese": "pt",
          "brazilian": "pt", "polish": "pl", "russian": "ru", "ukrainian": "uk", "japanese": "ja", "korean": "ko",
          "chinese": "zh", "schinese": "zh", "tchinese": "zh", "turkish": "tr", "dutch": "nl", "swedish": "sv",
          "danish": "da", "norwegian": "no", "finnish": "fi", "czech": "cs", "hungarian": "hu", "romanian": "ro",
          "greek": "el", "thai": "th", "vietnamese": "vi", "arabic": "ar", "indonesian": "id", "deutsch": "de",
          "français": "fr", "francais": "fr", "español": "es", "espanol": "es", "italiano": "it",
          "português": "pt", "portugues": "pt", "polski": "pl",
          # a CSV header may name its language in that language (unity_common.NATIVE_NAMES): "Русский" must read as ru
          "русский": "ru", "українська": "uk", "日本語": "ja", "中文": "zh", "简体中文": "zh", "繁體中文": "zh", "繁体中文": "zh",
          "한국어": "ko", "magyar": "hu", "čeština": "cs", "cestina": "cs", "türkçe": "tr", "turkce": "tr",
          "nederlands": "nl", "svenska": "sv", "suomi": "fi", "dansk": "da", "norsk": "no", "română": "ro", "romana": "ro",
          "ελληνικά": "el", "ภาษาไทย": "th", "tiếng việt": "vi", "العربية": "ar", "bulgarian": "bg"}
_CODE_FORM = re.compile(r"[a-z]{2,5}(?:[-_][a-z0-9]{2,4}){0,2}")       # fr, pt-br, zh_hans, es-419

_SCRIPTS = (("ko", re.compile(r"[\uAC00-\uD7AF]")), ("ja", re.compile(r"[\u3040-\u30FF]")),
            ("zh", re.compile(r"[\u3400-\u9FFF]")), ("ru", re.compile(r"[\u0400-\u04FF]")),
            ("th", re.compile(r"[\u0E00-\u0E7F]")), ("ar", re.compile(r"[\u0600-\u06FF]")))

def guess_lang(s):
    """The language s is evidently written in, or None: by script, else the Latin language with the most word/cue
    evidence (≥ 2, no tie). For counting a path's languages — not for dropping a single line (is_source_language)."""
    for code, rx in _SCRIPTS:
        if rx.search(s): return code
    hits, cues, _ = lang_scores(s)
    score = {l: hits.get(l, 0) + cues.get(l, 0) for l in set(hits) | set(cues)}
    if not score: return None
    best = sorted(score.items(), key=lambda kv: -kv[1])
    if best[0][1] < 2 or (len(best) > 1 and best[1][1] == best[0][1]): return None
    return best[0][0]

def lang_base(code):
    """Base language of a code or name: "pt-BR" → "pt", "jp" → "ja", "zh_Hans" → "zh", "English" → "en"."""
    t = re.sub(r"\s*\(.*\)$", "", (code or "").strip().lower())     # "Español (España)" → "español"
    if t in _NAMES: return _NAMES[t]
    if not _CODE_FORM.fullmatch(t): return None
    b = t.replace("_", "-").split("-")[0]
    b = _ALIAS.get(b, b)
    return b if b in _CODES else None

def label_lang(s):
    """Base language a short serialized LABEL names, else None: "fr", "pt-BR", "French", or a Dialogue System field
    title ending in a code ("Menu Text fr"). The raw scan trusts a label only once it tags many strings."""
    if not s or len(s) > 32 or "\n" in s: return None
    parts = s.strip().split(" ")
    if len(parts) > 3: return None
    return lang_base(parts[-1])

# ── the source language a reader takes ────────────────────────────────────────────────────────────────────
# LocaForge never works with Russian (src/translate/russian.mjs, the author's rule): never a source. The same test as
# isRussian there: ru in any form, rus, "Russian", a display name ("Russian (Russia)", "Русский"); slashes ignored.
# Also its name in other languages a header may use (Russia, Russe, Russo, Ruso, Russisch, Russkij, Rusia, Rosyjski,
# Російська) and a compact ruRU (inventory 20).
# as src/translate/russian.mjs (inventory 36: its name in more languages and scripts, a code cut by . : @ +)
_RUSSIAN = re.compile(r"^(?:ru|rus|russian|russia|russe|russo|ruso|rus[aă]|russisch|russisk|russki[jy]?|ruski|rusia|rusça|rusko"
                      r"|ru[sš]tina|rosyjski|orosz|ryska|venäjä|русск\w*|руск\w*|рус|росій\w*|俄[语語文]|ロシア語?|러시아어?)"
                      r"(?:[-_.:@+\s(].*)?$", re.I)
_RUSSIAN_COMPACT = re.compile(r"^ru[A-Z]{2}$")
_RUSSIAN_RU = re.compile(r"^ru[-_.]?ru$", re.I)

def is_russian(code):
    s = re.sub(r"[\\/]", "", str(code or "")).strip()
    return bool(_RUSSIAN.match(s) or _RUSSIAN_COMPACT.match(s) or _RUSSIAN_RU.match(s))

def pick_language(codes, source, prefer_english=False):
    """The language a reader takes as the source, of its own `codes` (codes or names, in the reader's order — I2 columns,
    CSV headers, Unity Localization locales sorted): the requested one (exactly, then by base: en ↔ en-US), else English,
    else the first that isn't Russian — nor Ukrainian, the target, while another is there; None when only Russian is
    there (nothing is read). `prefer_english` = the request
    was the server's guess, not the user's pick (extract_unity --auto-source): English first — the game having English
    is what the guess lacked (Moonlighter was asked for "zh" because of a video's name, its I2 has en-US). Never Russian."""
    cs = [c for c in codes if isinstance(c, str) and c.strip() and not is_russian(c)]
    if not cs: return None
    norm = lambda c: c.strip().lower().replace("_", "-")
    want, wb = norm(source or "en"), lang_base(source or "en")
    req = None
    if not is_russian(source):
        req = next((c for c in cs if norm(c) == want), None) or next((c for c in cs if wb and lang_base(c) == wb), None)
    english = next((c for c in cs if lang_base(c) == "en"), None)
    first = next((c for c in cs if lang_base(c) != "uk"), cs[0])
    return (english or req or first) if prefer_english else (req or english or first)

_CYR = re.compile(r"[Ѐ-ӿ]")
_RU_ONLY = re.compile(r"[ыэъёЫЭЪЁ]")
_UK_ONLY = re.compile(r"[іїєґІЇЄҐ]")

def russian_texts(texts):
    """Are these texts — one table's or database's base text, whose language no code names — Russian? Cyrillic in most
    of them, and over all of them letters only Russian has (ы э ъ ё) far outnumber those only Ukrainian has (і ї є ґ).
    Judged on the set: one short line ("Пока") has neither."""
    texts = [t for t in texts if isinstance(t, str) and t.strip()]
    cyr = [t for t in texts if _CYR.search(t)]
    if not texts or len(cyr) * 2 < len(texts): return False
    joined = "".join(cyr)
    ru, uk = len(_RU_ONLY.findall(joined)), len(_UK_ONLY.findall(joined))
    return ru > 0 and ru >= 5 * uk
