/* ==========================================================================
   assistant.js
   Yemek asistanı: ölçü tablosu + sohbet kutusu + onay kartı. Arayüz, index.html'deki [data-assistant]
   kutusunun içine kurulur (kutu yoksa hiçbir şey yapmaz). Tüm metinler textContent ile yazılır.
   Anahtarlar, food-chat Edge Function'ındaki MEASURES listesiyle BİREBİR aynı olmalıdır:
   yemek_kasigi, tatli_kasigi, cay_kasigi, bardak, cay_bardagi, dilim, avuc, porsiyon, adet
========================================================================== */
(function (global) {
    "use strict";

    // Ölçü başına VARSAYILAN gram (genel ortalama). null = ürüne göre çok değişir;
    // bu durumda Gemini'nin estimated_grams tahmini kullanılır.
    var MEASURE_GRAMS = {
        yemek_kasigi: 15,
        tatli_kasigi: 10,
        cay_kasigi: 5,
        bardak: 200,
        cay_bardagi: 100,
        dilim: 30,
        avuc: 30,
        porsiyon: null,
        adet: null
    };

    // food-chat'ten gelen bir öğeden toplam gramı hesaplar.
    // item: { quantity: sayı|null, measure: anahtar|null, estimated_grams: sayı }
    function computeGrams(item) {
        var est = Number(item && item.estimated_grams);
        var qty = Number(item && item.quantity);
        var per = item && item.measure ? MEASURE_GRAMS[item.measure] : null;
        var grams = typeof per === "number" && qty > 0 ? qty * per : est;
        if (!isFinite(grams) || grams <= 0) {
            return null;
        }
        return Math.round(grams);
    }

    global.DiyetistanAssistant = { MEASURE_GRAMS: MEASURE_GRAMS, computeGrams: computeGrams };

    /* ---------------------------------------------------------------------- */
    var sb = global.DiyetistanSupabase;
    var root = global.document.querySelector("[data-assistant]");
    if (!sb || !sb.client || !root) {
        return;
    }

    var DAILY_LIMIT = 20;
    var LIMIT_KEY = "diyetistan.assistant.count";
    var MSG_MAX = 300;
    var GENERIC = "Şimdi kullanılamıyor. Daha sonra tekrar dene ya da elle ekle.";
    var MEALS = [
        ["sabah", "Kahvaltı"],
        ["ogle", "Öğle Yemeği"],
        ["aksam", "Akşam Yemeği"],
        ["ara_ogun", "Ara Öğün"]
    ];
    var NOTICE =
        "Yazdığın mesajlar yapay zekâ servisine (Google Gemini) gönderilir. Kişisel bilgi (ad, telefon, sağlık bilgisi vb.) yazma; yalnızca ne yediğini yaz.";

    var busy = false;
    var pending = null; // { rows: [...], mealSel, dateInput }

    function el(tag, cls, text) {
        var e = global.document.createElement(tag);
        if (cls) {
            e.className = cls;
        }
        if (text !== undefined) {
            e.textContent = text;
        }
        return e;
    }
    function app() {
        return global.DiyetistanApp;
    }
    function todayStr() {
        return global.DiyetistanUtil.today();
    }

    // Günlük mesaj limiti (yalnızca bu tarayıcıda; gün değişince sıfırlanır).
    function readCount() {
        try {
            var v = JSON.parse(global.localStorage.getItem(LIMIT_KEY) || "null");
            if (v && v.d === todayStr() && v.n >= 0) {
                return v.n;
            }
        } catch (e) {
            /* okunamadı: 0 say */
        }
        return 0;
    }
    function bumpCount() {
        try {
            global.localStorage.setItem(LIMIT_KEY, JSON.stringify({ d: todayStr(), n: readCount() + 1 }));
        } catch (e) {
            /* yazılamadı: sunucu tarafı zaten sınırlı */
        }
    }

    // Arayüz
    root.textContent = "";
    var log = el("div", "assistant-log");
    log.setAttribute("role", "log");
    log.setAttribute("aria-label", "Sohbet");
    root.appendChild(log);
    // Alt bölüm: uyarı mesajı, küçük not (Gemini uyarısı + kalan hak), yazma çubuğu.
    var statusEl = el("p", "field-hint", "");
    statusEl.setAttribute("role", "status");
    root.appendChild(statusEl);
    var note = el("div", "assistant-note");
    note.appendChild(el("p", "field-hint", NOTICE));
    var countEl = el("p", "field-hint", "");
    note.appendChild(countEl);
    root.appendChild(note);
    var composer = el("div", "assistant-composer");
    var input = el("textarea", "field-input");
    input.rows = 1;
    input.maxLength = MSG_MAX;
    input.placeholder = "Bugün ne yediniz?";
    input.setAttribute("aria-label", "Ne yedin?");
    var inputBox = el("div", "field");
    inputBox.appendChild(input);
    composer.appendChild(inputBox);
    var sendBtn = el("button", "button button--primary", "Gönder");
    sendBtn.type = "button";
    composer.appendChild(sendBtn);
    root.appendChild(composer);
    var cardBubble = null; // onay kartını taşıyan asistan balonu

    // Sohbet balonu: who = "user" (sağda) ya da "bot" (solda).
    function say(who, text) {
        var bubble = el("div", "assistant-msg assistant-msg--" + who, text);
        log.appendChild(bubble);
        log.scrollTop = log.scrollHeight;
        return bubble;
    }
    function showTyping() {
        var bubble = say("bot");
        bubble.classList.add("assistant-typing");
        bubble.setAttribute("aria-label", "Zigon AI yazıyor…");
        for (var i = 0; i < 3; i++) {
            bubble.appendChild(el("span"));
        }
        log.scrollTop = log.scrollHeight;
        return bubble;
    }
    function clearCard() {
        if (cardBubble) {
            cardBubble.remove();
            cardBubble = null;
        }
        pending = null;
    }
    function setStatus(text) {
        statusEl.textContent = text || "";
        countEl.textContent = remainingText();
    }
    function remainingText() {
        return "Bugün kalan mesaj hakkı: " + Math.max(0, DAILY_LIMIT - readCount()) + " / " + DAILY_LIMIT;
    }

    function callFoodChat(message) {
        return Promise.resolve(sb.client.functions.invoke("food-chat", { body: { message: message } })).then(
            function (res) {
                if (res && !res.error && res.data && res.data.ok === true && Array.isArray(res.data.items)) {
                    return { ok: true, data: res.data };
                }
                var err = res && res.error;
                if (err && err.context && typeof err.context.json === "function") {
                    return err.context.json().then(
                        function (j) {
                            return { ok: false, message: j && j.error ? String(j.error) : GENERIC };
                        },
                        function () {
                            return { ok: false, message: GENERIC };
                        }
                    );
                }
                return { ok: false, message: GENERIC };
            },
            function () {
                return { ok: false, message: "Sunucuya ulaşılamadı. İnternet bağlantını kontrol et." };
            }
        );
    }

    // Ürünün birimine göre varsayılan miktar: g/ml ise gram, adet ise (adet ölçüsüyse) adet sayısı, yoksa 1.
    function defaultAmount(item, product) {
        if (product.unit === "adet") {
            var q = Number(item.quantity);
            return item.measure === "adet" && q > 0 ? q : 1;
        }
        var g = computeGrams(item);
        return g === null ? product.amount : g;
    }

    function buildRow(item) {
        var box = el("div", "field");
        var candidates = app().searchFoods(item.name, 5);
        box.appendChild(el("p", "field-label", item.name));
        var row = { item: item, candidates: candidates, include: null, select: null, amount: null };
        if (!candidates.length) {
            box.appendChild(el("p", "field-hint", "Veritabanında bulunamadı; bu yemek eklenmeyecek. Elle ekleyebilirsin."));
            return { box: box, row: row };
        }
        var inc = el("input");
        inc.type = "checkbox";
        inc.checked = true;
        var incLabel = el("label", "field-hint");
        incLabel.appendChild(inc);
        incLabel.appendChild(global.document.createTextNode(" Ekle"));
        box.appendChild(incLabel);

        var sel = el("select", "field-input");
        sel.setAttribute("aria-label", item.name + " için ürün");
        candidates.forEach(function (p, i) {
            var o = el("option", "", p.name);
            o.value = String(i);
            sel.appendChild(o);
        });
        box.appendChild(sel);

        var amt = el("input", "field-input");
        amt.type = "number";
        amt.min = "0";
        amt.step = "any";
        amt.inputMode = "decimal";
        amt.setAttribute("aria-label", item.name + " miktarı");
        var unitEl = el("span", "field-hint", "");
        function sync() {
            var p = candidates[Number(sel.value)];
            amt.value = String(defaultAmount(item, p));
            unitEl.textContent = " " + p.unit;
        }
        sel.addEventListener("change", sync);
        sync();
        var amtWrap = el("div", "");
        amtWrap.appendChild(amt);
        amtWrap.appendChild(unitEl);
        box.appendChild(amtWrap);

        row.include = inc;
        row.select = sel;
        row.amount = amt;
        return { box: box, row: row };
    }

    function renderResult(data) {
        clearCard();
        if (!data.items.length) {
            say("bot", "Mesajda yemek bulamadım. Ne yediğini yazar mısın?");
            setStatus("");
            return;
        }
        var card = el("div", "assistant-card");
        var rows = [];
        data.items.forEach(function (item) {
            var b = buildRow(item);
            rows.push(b.row);
            card.appendChild(b.box);
        });

        var mealLabel = el("label", "field");
        mealLabel.appendChild(el("span", "field-label", "Öğün"));
        var mealSel = el("select", "field-input");
        var ph = el("option", "", "Öğün seç");
        ph.value = "";
        mealSel.appendChild(ph);
        MEALS.forEach(function (m) {
            var o = el("option", "", m[1]);
            o.value = m[0];
            mealSel.appendChild(o);
        });
        mealSel.value = data.meal || "";
        mealLabel.appendChild(mealSel);
        card.appendChild(mealLabel);

        var dateLabel = el("label", "field");
        dateLabel.appendChild(el("span", "field-label", "Tarih"));
        var dateInput = el("input", "field-input");
        dateInput.type = "date";
        dateInput.value = todayStr();
        dateLabel.appendChild(dateInput);
        card.appendChild(dateLabel);

        var ok = el("button", "button button--primary", "Onayla ve ekle");
        ok.type = "button";
        var cancel = el("button", "button button--secondary", "Vazgeç");
        cancel.type = "button";
        card.appendChild(ok);
        card.appendChild(cancel);
        pending = { rows: rows, mealSel: mealSel, dateInput: dateInput };
        ok.addEventListener("click", confirmAdd);
        cancel.addEventListener("click", function () {
            clearCard();
            setStatus("");
        });
        cardBubble = say("bot", "Kontrol et, gerekirse değiştir.");
        cardBubble.classList.add("assistant-msg--card");
        cardBubble.appendChild(card);
        // Uzun kartın başı görünsün.
        log.scrollTop += cardBubble.getBoundingClientRect().top - log.getBoundingClientRect().top;
        setStatus("");
    }

    function confirmAdd() {
        if (!pending) {
            return;
        }
        var meal = pending.mealSel.value;
        if (!meal) {
            setStatus("Önce öğünü seç.");
            pending.mealSel.focus();
            return;
        }
        var date = pending.dateInput.value;
        var todo = [];
        for (var i = 0; i < pending.rows.length; i++) {
            var r = pending.rows[i];
            if (!r.include || !r.include.checked) {
                continue;
            }
            var amount = Number(r.amount.value);
            if (!(amount > 0)) {
                setStatus("Miktarlar 0'dan büyük olmalı.");
                r.amount.focus();
                return;
            }
            todo.push({ productId: r.candidates[Number(r.select.value)].id, amount: amount, row: r });
        }
        if (!todo.length) {
            setStatus("Eklenecek yemek seçilmedi.");
            return;
        }
        for (var k = 0; k < todo.length; k++) {
            var res = app().addFoodToMeal(date, meal, todo[k]);
            if (!res.ok) {
                // Eklenenler tekrar onaylamada ikinci kez eklenmesin.
                todo.slice(0, k).forEach(function (done) {
                    done.row.include.checked = false;
                    done.row.include.disabled = true;
                });
                setStatus((k ? k + " yemek eklendi, sonra durdu: " : "") + res.error);
                return;
            }
        }
        clearCard();
        say("bot", todo.length + " yemek eklendi.");
        setStatus("");
    }

    // Enter gönderir, Shift+Enter alt satıra geçer; dokunmatik cihazda (telefon) Enter alt satıra geçer.
    input.addEventListener("keydown", function (e) {
        if (e.key !== "Enter" || e.shiftKey || e.isComposing || e.keyCode === 229) {
            return;
        }
        if (global.matchMedia && global.matchMedia("(pointer: coarse)").matches) {
            return;
        }
        e.preventDefault();
        if (!busy) {
            sendBtn.click();
        }
    });

    sendBtn.addEventListener("click", function () {
        if (busy) {
            return;
        }
        var message = input.value.trim();
        if (!message) {
            setStatus("Ne yediğini yaz.");
            input.focus();
            return;
        }
        if (readCount() >= DAILY_LIMIT) {
            setStatus("Bugünkü mesaj hakkın doldu. Yarın tekrar dene ya da elle ekle.");
            return;
        }
        if (!app() || typeof app().searchFoods !== "function") {
            setStatus(GENERIC);
            return;
        }
        busy = true;
        sendBtn.disabled = true;
        clearCard();
        say("user", message);
        input.value = "";
        setStatus("");
        var typing = showTyping();
        bumpCount();
        setStatus("");
        callFoodChat(message).then(function (r) {
            busy = false;
            sendBtn.disabled = false;
            typing.remove();
            if (!r.ok) {
                say("bot", r.message);
                // Tekrar denenebilsin diye mesajı geri koy (yeni bir şey yazılmadıysa).
                input.value = input.value || message;
                setStatus("");
                return;
            }
            renderResult(r.data);
        });
    });

    setStatus("");
})(window);
