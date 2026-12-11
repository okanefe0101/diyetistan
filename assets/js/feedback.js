/* ==========================================================================
   feedback.js
   Ayarlar > "Öneri Gönder" kartı. Her kullanıcıda çalışır.
   Tabloya doğrudan erişmez: yalnızca rpc('submit_feedback', { p_kind, p_message }) çağrılır.
   Metinler textContent ile yazılır (HTML çalışmaz). Gönderirken düğme kilitlenir.
   Başarı mesajı toast olarak çıkar; hatalar kart içinde (feedback-status) gösterilir.
========================================================================== */
(function (global) {
    "use strict";

    var sb = global.DiyetistanSupabase;
    var root = global.document.querySelector("[data-feedback]");
    if (!sb || !sb.client || !root) {
        return;
    }

    var MAX = 1000;
    var GENERIC = "Öneri gönderilemedi. Lütfen daha sonra tekrar dene.";
    // Sunucunun kullanıcıya gösterilebilir Türkçe mesaj döndürdüğü hata kodları.
    var KNOWN = { "28000": true, "22023": true, P0001: true };

    var kindEl = root.querySelector("[data-feedback-kind]");
    var msgEl = root.querySelector("[data-feedback-message]");
    var countEl = root.querySelector("[data-feedback-count]");
    var statusEl = root.querySelector("[data-feedback-status]");
    var sendBtn = root.querySelector("[data-feedback-send]");
    var sending = false;

    function updateCount() {
        countEl.textContent = msgEl.value.length + " / " + MAX;
    }

    function setStatus(text, isError) {
        statusEl.textContent = text || "";
        statusEl.hidden = !text;
        statusEl.classList.toggle("feedback-status--error", !!isError);
    }

    // Başarı bildirimi: uygulamadaki toast görünümüyle aynı işaretleme (app.js içindeki toast dışarıya açık değil).
    function toast(message) {
        var area = global.document.querySelector(".toast-area");
        if (!area) {
            return;
        }
        var SVG_NS = "http://www.w3.org/2000/svg";
        var node = global.document.createElement("div");
        node.className = "toast toast--success";
        node.setAttribute("role", "status");
        var svg = global.document.createElementNS(SVG_NS, "svg");
        svg.setAttribute("class", "toast-icon icon");
        svg.setAttribute("aria-hidden", "true");
        var use = global.document.createElementNS(SVG_NS, "use");
        use.setAttribute("href", "assets/icons/sprite.svg?v=2#hi-checkmark-circle-02");
        svg.appendChild(use);
        node.appendChild(svg);
        var p = global.document.createElement("p");
        p.className = "toast-message";
        p.textContent = message;
        node.appendChild(p);
        area.appendChild(node);
        global.setTimeout(function () {
            node.remove();
        }, 3500);
    }

    function lock(on) {
        sending = on;
        sendBtn.disabled = on;
        kindEl.disabled = on;
        msgEl.disabled = on;
    }

    function errorText(err) {
        if (err && KNOWN[String(err.code)] && err.message) {
            return String(err.message);
        }
        return GENERIC;
    }

    function send() {
        if (sending) {
            return;
        }
        var message = msgEl.value.trim();
        if (!message) {
            setStatus("Mesaj boş olamaz.", true);
            return;
        }
        if (message.length > MAX) {
            setStatus("Mesaj en çok " + MAX + " karakter olabilir.", true);
            return;
        }
        lock(true);
        setStatus("", false);
        var done = false;
        function finish(text, isError, clear) {
            if (done) {
                return;
            }
            done = true;
            lock(false);
            if (clear) {
                msgEl.value = "";
                updateCount();
            }
            if (isError) {
                setStatus(text, true);
            } else {
                // Başarıda kart içinde yazı kalmaz, mesaj toast olarak gösterilir.
                setStatus("", false);
                toast(text);
            }
        }
        try {
            sb.client.rpc("submit_feedback", { p_kind: kindEl.value, p_message: message }).then(
                function (res) {
                    if (res && res.error) {
                        finish(errorText(res.error), true, false);
                        return;
                    }
                    finish("Teşekkürler, mesajın iletildi.", false, true);
                },
                function () {
                    finish(GENERIC, true, false);
                }
            );
        } catch (e) {
            finish(GENERIC, true, false);
        }
    }

    msgEl.addEventListener("input", function () {
        updateCount();
        if (!statusEl.hidden) {
            setStatus("", false);
        }
    });
    sendBtn.addEventListener("click", send);
    updateCount();
})(window);
