/* ==========================================================================
   friends.js
   "Arkadaşlar" sayfası. Her kullanıcıda çalışır. Bölümü (data-page-section="friends") ve menü
   bağlantısını kendisi kurar (menüde Raporlar ile Ayarlar arasına).
   Tablolara doğrudan erişmez: yalnızca rpc() çağrılır (list_friends_overview, send_friend_request,
   respond_friend_request, cancel_friend_request, remove_friend). Asıl güvenlik veritabanındadır.
   Sunucu cevabı { ok, code, message, status, id } biçimindedir; message doğrudan gösterilir.
   Kullanıcıdan gelen tüm metinler textContent ile yazılır (innerHTML kullanılmaz).
   Yeni istek göstergesi: menüde "Arkadaşlar" yanında bekleyen gelen istek sayısı, mobilde menü düğmesinde nokta.
   Sayı count_incoming_requests() ile alınır: açılışta, 60 sn'de bir (sekme görünürken), sekmeye dönünce
   ve Arkadaşlar listesi her yüklendiğinde tazelenir. Hata olursa eski sayı kalır.
   Sayfa açılınca (bölüm görünür olunca) liste sunucudan tazelenir; app.js render() yalnızca çizer.
   Paylaşım (6. adım): çevrimiçi durumu için tek genel anahtar (varsayılan kapalı). Kapalıysa kimseye görünmez,
   açıksa tüm arkadaşlara görünür; kişi bazlı ayar yoktur. Karşılıklıdır: iki taraf da açıksa görünür.
   rpc: list_friends_presence, set_share_master. Bu RPC'ler yoksa ya da başarısızsa Paylaşım kartı ve
   çevrimiçi yazısı hiç görünmez, liste eskisi gibi çalışır.
   Bugünkü yemekler (7. adım): iki genel anahtar (yemekler, kaloriler; varsayılan kapalı, karşılıklı). rpc:
   get_share_settings, set_share_today, get_friend_today. Arkadaşlarım'daki satıra basınca salt okunur
   arkadaş penceresi açılır (build 102-104): ad soyad, @kullanıcıadı ve arkadaşlık tarihi (list_friends_overview'dan,
   yeni sorgu yok) her zaman görünür; "Çıkar" düğmesi satırda değil bu pencerededir (onay penceresi aynı); altındaki "Bugün" bölümü yalnızca bugünün kaydını sunucudan ister (tarih
   parametresi yoktur) ve pencere açılınca otomatik yüklenir. Karşı tarafın iznini istemci bilmez; sunucu "not_shared" döner ve mesaj hangi tarafın
   kapalı olduğunu belli etmez. RPC'ler yoksa/hatalıysa yeni anahtarlar ve düğme görünmez.
   Su ve kahve (build 106): "yemek" açıksa öğünlerin altında "Su ve kahve" kartı (water_ml litre, coffee_large/coffee_small bardak);
   kahve+süt kcal'ı (drink_calories) yalnızca "kalori" de açıksa yazılır. "Su ve kahve" başlığı görünür; girilmeyen satır (su ya da kahve) "Girilmemiş" yazar, ikisi de yoksa iki boş kart; gün tamamen boşsa bölüm yok (build 107-109). Yeni anahtar/SQL yok; metinler textContent ile basılır.
========================================================================== */
(function (global) {
    "use strict";

    var sb = global.DiyetistanSupabase;
    var doc = global.document;
    var main = doc.querySelector(".app-main");
    if (!sb || !sb.client || !main || main.querySelector('[data-page-section="friends"]')) {
        return;
    }

    // RPC parametre adları (veritabanındaki fonksiyon imzalarıyla aynı olmalı).
    var ARGS = {
        send: "p_username",
        respondId: "p_id",
        respondAccept: "p_accept",
        cancelId: "p_id",
        removeId: "p_id",
        masterOnline: "p_online",
        shareCalories: "p_calories",
        shareMeals: "p_meals",
        todayId: "p_friendship_id",
    };
    var GENERIC = "İşlem tamamlanamadı. Lütfen tekrar dene.";
    var LOAD_ERROR = "Liste yüklenemedi. Lütfen tekrar dene.";
    var MAX_NAME = 40;

    var SVG_NS = "http://www.w3.org/2000/svg";
    var ICON_SPRITE = "assets/icons/sprite.svg?v=5";

    var data = null; // { incoming: [], outgoing: [], friends: [] }; null: henüz yüklenmedi
    var loadFailed = false;
    var busy = false;
    var seq = 0; // eski cevapların yeni veriyi ezmemesi için
    var section = null;
    var inputEl = null;
    var sendBtn = null;
    var statusEl = null;
    var listsEl = null;
    var topEl = null;
    var badgeEl = null; // menüdeki sayı rozeti
    var dotEl = null; // mobil menü düğmesindeki nokta
    var navLink = null;
    var countSeq = 0;
    var COUNT_MS = 60 * 1000;
    var presence = null; // { master: bool, byId: { "<arkadaşlık id>": { online } } }; null: yok
    var presenceKey = "";
    var presenceSeq = 0;
    var shareBusy = false;
    var shareSet = null; // { calories: bool, meals: bool }; null: yok (anahtarlar gizli; arkadaş penceresinde kendi-durum ipucu çıkmaz)
    var shareSetSeq = 0;
    var todayDlg = null;
    var todayTitleEl = null;
    var todayBodyEl = null;
    var friendInfoEl = null;
    var friendRemoveBtn = null;
    var friendCur = null; // arkadaş penceresinde açık olan arkadaş (Çıkar için)
    var todaySeq = 0;
    var privacyBtn = null;
    var privacyDlg = null;
    var privacyBodyEl = null;

    /* ---------- Yardımcılar ---------- */
    function el(tag, cls, text) {
        var n = doc.createElement(tag);
        if (cls) {
            n.className = cls;
        }
        if (text !== undefined && text !== null) {
            n.textContent = text;
        }
        return n;
    }

    function svgIcon(cls, id) {
        var svg = doc.createElementNS(SVG_NS, "svg");
        svg.setAttribute("class", (cls ? cls + " " : "") + "icon");
        svg.setAttribute("aria-hidden", "true");
        var use = doc.createElementNS(SVG_NS, "use");
        use.setAttribute("href", ICON_SPRITE + "#" + id);
        svg.appendChild(use);
        return svg;
    }

    function toast(message, kind) {
        var area = doc.querySelector(".toast-area");
        if (!area) {
            return;
        }
        var error = kind === "error";
        var node = el("div", "toast " + (error ? "toast--error" : "toast--success"));
        node.setAttribute("role", error ? "alert" : "status");
        node.appendChild(svgIcon("toast-icon", error ? "hi-alert-circle" : "hi-checkmark-circle-02"));
        node.appendChild(el("p", "toast-message", message));
        area.appendChild(node);
        global.setTimeout(function () {
            node.remove();
        }, 3500);
    }

    function setStatus(text, isError) {
        statusEl.textContent = text || "";
        statusEl.hidden = !text;
        statusEl.classList.toggle("feedback-status--error", !!isError);
    }

    // Ortak onay penceresi (index.html'deki .confirm-dialog).
    function confirmRemove(name) {
        return new Promise(function (resolve) {
            var dialog = doc.querySelector(".confirm-dialog");
            var title = "Arkadaşlıktan çıkar";
            var message = name + " arkadaş listenden çıkarılacak. Karşı tarafa bildirim gitmez.";
            if (!dialog || typeof dialog.showModal !== "function") {
                resolve(global.confirm(title + "\n\n" + message));
                return;
            }
            dialog.querySelector(".confirm-dialog-title").textContent = title;
            dialog.querySelector(".confirm-dialog-message").textContent = message;
            var ok = dialog.querySelector('[value="confirm"]');
            ok.querySelector(".button-label").textContent = "Çıkar";
            ok.className = "button button--danger";
            dialog.returnValue = "";
            function onClose() {
                dialog.removeEventListener("close", onClose);
                resolve(dialog.returnValue === "confirm");
            }
            dialog.addEventListener("close", onClose);
            dialog.showModal();
        });
    }

    // Arkadaş satırı için ad soyad (yalnızca kabul edilmiş arkadaşlarda sunucudan gelir; boşsa kullanıcı adı).
    function fullNameOf(item) {
        return String((item && item.full_name) || "").trim();
    }

    // Onay penceresi gibi yerlerde: "Ad Soyad (@kullanıcıadı)" ya da yalnızca kullanıcı adı.
    function personLabel(item) {
        var user = String((item && item.username) || "").trim();
        var full = fullNameOf(item);
        if (full && user) {
            return full + " (@" + user + ")";
        }
        return full || user || "Bu kullanıcı";
    }

    function formatDate(value) {
        if (value === null || value === undefined || value === "") {
            return ""; // new Date(null) 1970 olur; boş tarih hiç gösterilmez
        }
        var d = new Date(value);
        if (isNaN(d.getTime())) {
            return "";
        }
        return d.toLocaleDateString("tr-TR", { day: "numeric", month: "long", year: "numeric" });
    }

    function list(value) {
        return Array.isArray(value) ? value : [];
    }

    // rpc sonucundan nesne al (jsonb nesne ya da tek elemanlı dizi gelebilir).
    function unwrap(res) {
        var d = res && res.data;
        if (Array.isArray(d)) {
            d = d[0];
        }
        return d && typeof d === "object" ? d : null;
    }

    /* ---------- Yeni istek göstergesi ---------- */
    function setCount(n) {
        n = Math.max(0, Math.floor(Number(n) || 0));
        if (badgeEl) {
            badgeEl.textContent = n > 99 ? "99+" : String(n);
            badgeEl.hidden = n === 0;
        }
        if (dotEl) {
            dotEl.hidden = n === 0;
        }
        if (navLink) {
            navLink.setAttribute("aria-label", n ? "Arkadaşlar, " + n + " yeni istek" : "Arkadaşlar");
        }
    }

    function refreshCount() {
        var mine = ++countSeq;
        try {
            sb.client.rpc("count_incoming_requests").then(
                function (res) {
                    if (mine !== countSeq || !res || res.error || typeof res.data !== "number") {
                        return;
                    }
                    setCount(res.data);
                },
                function () {}
            );
        } catch (e) {
            /* eski sayı kalır */
        }
    }

    /* ---------- Sunucu çağrıları ---------- */
    function load() {
        var mine = ++seq;
        loadPresence();
        loadShareSettings();
        sb.client.rpc("list_friends_overview").then(
            function (res) {
                if (mine !== seq) {
                    return;
                }
                var d = res && !res.error ? unwrap(res) : null;
                if (!d) {
                    loadFailed = true;
                } else {
                    loadFailed = false;
                    data = { incoming: list(d.incoming), outgoing: list(d.outgoing), friends: list(d.friends) };
                    countSeq++; // uçuştaki eski sayı cevabı bunu ezmesin
                    setCount(data.incoming.length);
                }
                draw();
            },
            function () {
                if (mine !== seq) {
                    return;
                }
                loadFailed = true;
                draw();
            }
        );
    }

    function setBusy(on) {
        busy = on;
        sendBtn.disabled = on;
        inputEl.disabled = on;
        var buttons = section.querySelectorAll("[data-friend-act]");
        for (var i = 0; i < buttons.length; i++) {
            buttons[i].disabled = on;
        }
    }

    // Tek işlem çalıştırır; başarıda listeyi yeniler. okText: başarı bildirimi (boşsa sunucu durumuna göre).
    function run(fn, params, okText, onOk) {
        if (busy) {
            return;
        }
        setBusy(true);
        setStatus("", false);
        var done = false;
        function finish(result, failed) {
            if (done) {
                return;
            }
            done = true;
            setBusy(false);
            if (failed || !result || result.ok !== true) {
                var msg = (result && result.message && String(result.message)) || GENERIC;
                toast(msg, "error");
                if (fn === "send_friend_request") {
                    setStatus(msg, true);
                }
                load();
                return;
            }
            var text = typeof okText === "function" ? okText(result) : okText;
            if (text) {
                toast(text, "success");
            }
            if (onOk) {
                onOk(result);
            }
            load();
        }
        try {
            sb.client.rpc(fn, params).then(
                function (res) {
                    if (res && res.error) {
                        finish(null, true);
                        return;
                    }
                    finish(unwrap(res), false);
                },
                function () {
                    finish(null, true);
                }
            );
        } catch (e) {
            finish(null, true);
        }
    }

    function sendRequest() {
        var name = inputEl.value.trim();
        if (!name) {
            setStatus("Kullanıcı adı boş olamaz.", true);
            return;
        }
        var params = {};
        params[ARGS.send] = name;
        run(
            "send_friend_request",
            params,
            function (r) {
                return r.status === "accepted" ? "Arkadaş oldunuz." : "İstek gönderildi.";
            },
            function () {
                inputEl.value = "";
            }
        );
    }

    function respond(item, accept) {
        var params = {};
        params[ARGS.respondId] = item.id;
        params[ARGS.respondAccept] = accept;
        run("respond_friend_request", params, accept ? "Arkadaş oldunuz." : "");
    }

    function cancel(item) {
        var params = {};
        params[ARGS.cancelId] = item.id;
        run("cancel_friend_request", params, "İstek geri çekildi.");
    }

    // onYes: onay verilince (işlem başlamadan) çağrılır; arkadaş penceresi bununla kapatılır. Vazgeçilirse çağrılmaz.
    function remove(item, onYes) {
        confirmRemove(personLabel(item)).then(function (yes) {
            if (!yes) {
                return;
            }
            if (onYes) {
                onYes();
            }
            var params = {};
            params[ARGS.removeId] = item.id;
            run("remove_friend", params, "Arkadaşlıktan çıkarıldı.");
        });
    }

    /* ---------- Paylaşım (çevrimiçi durumu) ---------- */
    function presenceOf(item) {
        return (presence && presence.byId[String(item.id)]) || null;
    }

    function loadPresence() {
        var mine = ++presenceSeq;
        try {
            sb.client.rpc("list_friends_presence").then(
                function (res) {
                    if (mine !== presenceSeq) {
                        return;
                    }
                    var d = res && !res.error ? unwrap(res) : null;
                    if (!d || typeof d.master_online !== "boolean") {
                        return; // eski bilgi kalır; hiç gelmediyse paylaşım alanları gizli kalır
                    }
                    var byId = {};
                    list(d.friends).forEach(function (p) {
                        if (p && p.id !== undefined && p.id !== null) {
                            byId[String(p.id)] = p;
                        }
                    });
                    var key = JSON.stringify([d.master_online, byId]);
                    var changed = key !== presenceKey;
                    presenceKey = key;
                    presence = { master: d.master_online, byId: byId };
                    if (changed) {
                        draw();
                    }
                },
                function () {}
            );
        } catch (e) {
            /* eski bilgi kalır */
        }
    }

    function loadShareSettings() {
        var mine = ++shareSetSeq;
        try {
            sb.client.rpc("get_share_settings").then(
                function (res) {
                    if (mine !== shareSetSeq) {
                        return;
                    }
                    var d = res && !res.error ? unwrap(res) : null;
                    if (!d || d.ok !== true || typeof d.share_calories !== "boolean" || typeof d.share_meals !== "boolean") {
                        return; // eski bilgi kalır; hiç gelmediyse yeni alanlar gizli kalır
                    }
                    var changed = !shareSet || shareSet.calories !== d.share_calories || shareSet.meals !== d.share_meals;
                    shareSet = { calories: d.share_calories, meals: d.share_meals };
                    if (changed) {
                        draw();
                    }
                },
                function () {}
            );
        } catch (e) {
            /* eski bilgi kalır */
        }
    }

    // Paylaşım ayarı kaydeder; done(ok) sonucu bildirir, ardından durum sunucudan tazelenir.
    function callShare(fn, params, done) {
        if (shareBusy) {
            return;
        }
        shareBusy = true;
        var finished = false;
        function fin(result, failed) {
            if (finished) {
                return;
            }
            finished = true;
            shareBusy = false;
            var ok = !failed && !!result && result.ok === true;
            if (!ok) {
                toast((result && result.message && String(result.message)) || GENERIC, "error");
            }
            done(ok);
            loadPresence();
            loadShareSettings();
        }
        try {
            sb.client.rpc(fn, params).then(
                function (res) {
                    if (res && res.error) {
                        fin(null, true);
                        return;
                    }
                    fin(unwrap(res), false);
                },
                function () {
                    fin(null, true);
                }
            );
        } catch (e) {
            fin(null, true);
        }
    }

    function makeSwitch(text) {
        var label = el("label", "share-switch");
        var input = el("input", "share-switch-input");
        input.type = "checkbox";
        input.setAttribute("role", "switch");
        label.appendChild(input);
        label.appendChild(el("span", "share-switch-track"));
        label.appendChild(el("span", "share-switch-text", text));
        return { root: label, input: input };
    }

    // Gizlilik Ayarları modalının içeriği (eski Paylaşım kartının gövdesiyle aynı metinler).
    function renderPrivacyDialog() {
        if (!privacyBodyEl) {
            return;
        }
        privacyBodyEl.textContent = "";
        if (presence) {
            privacyBodyEl.appendChild(
                el(
                    "p",
                    "card-note",
                    "Çevrimiçi durumun varsayılan olarak kapalıdır. Açarsan arkadaşların çevrimiçi olup olmadığını görür. Karşılıklıdır: durumunu paylaşmayan, arkadaşlarının durumunu da göremez."
                )
            );
            var sw = makeSwitch("Çevrimiçi durum");
            sw.input.checked = presence.master;
            sw.input.disabled = shareBusy;
            sw.input.addEventListener("change", function () {
                var on = sw.input.checked;
                if (shareBusy) {
                    sw.input.checked = !on;
                    return;
                }
                sw.input.disabled = true;
                var params = {};
                params[ARGS.masterOnline] = on;
                callShare("set_share_master", params, function (ok) {
                    if (!ok) {
                        sw.input.checked = !on;
                    } else {
                        toast(on ? "Çevrimiçi durumun arkadaşlarına görünür." : "Çevrimiçi durumun kimseye görünmez.", "success");
                    }
                    sw.input.disabled = false;
                });
            });
            privacyBodyEl.appendChild(sw.root);
        }
        if (shareSet) {
            var box = el("div", "share-group");
            box.appendChild(
                el(
                    "p",
                    "card-note",
                    "Beslenme ve kalori için iki ayrı anahtar vardır; ikisi de varsayılan olarak kapalıdır. Karşılıklıdır: ikiniz de açıksa görünür. Yalnızca bugünün kaydı paylaşılır, geçmiş günler asla."
                )
            );
            box.appendChild(todaySwitch("Günlük beslenme", "meals", "Açarsan arkadaşların bugünkü öğünlerini, su ve kahve miktarını görür."));
            box.appendChild(
                todaySwitch(
                    "Günlük kalori",
                    "calories",
                    "Açarsan arkadaşların günlük toplam kaloriyi görür. Beslenmeyi de paylaşıyorsan öğün başına kaloriyi de görür."
                )
            );
            privacyBodyEl.appendChild(box);
        }
    }

    function ensurePrivacyDialog() {
        if (privacyDlg) {
            return privacyDlg;
        }
        var d = el("dialog", "confirm-dialog privacy-dialog");
        var form = el("form", "confirm-dialog-form");
        form.method = "dialog";
        form.appendChild(el("h2", "confirm-dialog-title", "Gizlilik Ayarları"));
        privacyBodyEl = el("div", "privacy-body");
        form.appendChild(privacyBodyEl);
        var actions = el("div", "confirm-dialog-actions");
        var close = el("button", "button button--secondary");
        close.type = "submit";
        close.value = "close";
        close.appendChild(el("span", "button-label", "Kapat"));
        actions.appendChild(close);
        form.appendChild(actions);
        d.appendChild(form);
        // Kapanınca durum sunucudan tazelenir (anahtarların güncel değeri arkadaş penceresindeki ipucu için de kullanılır).
        d.addEventListener("close", function () {
            loadPresence();
            loadShareSettings();
        });
        doc.body.appendChild(d);
        privacyDlg = d;
        return d;
    }

    function openPrivacyDialog() {
        var d = ensurePrivacyDialog();
        renderPrivacyDialog();
        if (typeof d.showModal === "function") {
            if (!d.open) {
                d.showModal();
            }
        } else {
            d.setAttribute("open", "");
        }
    }

    // Düğme yalnızca ilgili RPC'lerden en az biri çalışıyorsa (presence ya da shareSet dolu) görünür.
    function updatePrivacyButton() {
        if (privacyBtn) {
            privacyBtn.hidden = !(presence || shareSet);
        }
    }

    // Bugünkü paylaşım anahtarı. key: "meals" | "calories". Her değişiklikte iki değer birlikte yazılır.
    function todaySwitch(text, key, note) {
        var wrap = el("div", "share-item");
        var sw = makeSwitch(text);
        sw.input.checked = !!shareSet[key];
        sw.input.disabled = shareBusy;
        sw.input.addEventListener("change", function () {
            var on = sw.input.checked;
            if (shareBusy) {
                sw.input.checked = !on;
                return;
            }
            sw.input.disabled = true;
            var next = { calories: shareSet.calories, meals: shareSet.meals };
            next[key] = on;
            var params = {};
            params[ARGS.shareCalories] = next.calories;
            params[ARGS.shareMeals] = next.meals;
            callShare("set_share_today", params, function (ok) {
                if (!ok) {
                    sw.input.checked = !on;
                    sw.input.disabled = false;
                    return;
                }
                shareSet = next;
                toast(
                    key === "meals"
                        ? on ? "Günlük beslenme paylaşıma açıldı." : "Günlük beslenme paylaşılmıyor."
                        : on ? "Günlük kalori paylaşıma açıldı." : "Günlük kalori paylaşılmıyor.",
                    "success"
                );
                draw();
            });
        });
        wrap.appendChild(sw.root);
        wrap.appendChild(el("p", "share-item-note", note));
        return wrap;
    }

    /* ---------- Bugün penceresi (salt okunur) ---------- */
    function fmtKcal(n) {
        return Number(n).toLocaleString("tr-TR", { maximumFractionDigits: 0 }) + " kcal";
    }

    function isNum(v) {
        return typeof v === "number" && isFinite(v);
    }

    function ensureTodayDialog() {
        if (todayDlg) {
            return todayDlg;
        }
        var d = el("dialog", "confirm-dialog today-dialog");
        var form = el("form", "confirm-dialog-form");
        form.method = "dialog";
        todayTitleEl = el("h2", "confirm-dialog-title", "Arkadaş");
        // Arkadaşlık bilgisi (ad soyad başlıkta; altında @kullanıcıadı ve tarih). Her zaman görünür.
        friendInfoEl = el("div", "friend-info");
        // Bugün bölümü: paylaşım izinlerine göre sunucudan gelir.
        var todayWrap = el("section", "friend-today");
        todayWrap.appendChild(el("h3", "friend-today-title", "Bugün"));
        todayBodyEl = el("div", "today-body");
        todayWrap.appendChild(todayBodyEl);
        var actions = el("div", "confirm-dialog-actions");
        // Çıkar solda (ikincil stil; kırmızı yalnızca onay penceresinde), Kapat sağda.
        friendRemoveBtn = el("button", "button button--secondary friend-remove-btn");
        friendRemoveBtn.type = "button";
        friendRemoveBtn.appendChild(svgIcon("button-icon", "hi-cancel-01"));
        friendRemoveBtn.appendChild(el("span", "button-label", "Çıkar"));
        friendRemoveBtn.addEventListener("click", function () {
            if (!friendCur || busy) {
                return;
            }
            remove(friendCur, function () {
                if (todayDlg && todayDlg.open) {
                    todayDlg.close();
                }
            });
        });
        actions.appendChild(friendRemoveBtn);
        var close = el("button", "button button--secondary");
        close.type = "submit";
        close.value = "close";
        close.appendChild(el("span", "button-label", "Kapat"));
        actions.appendChild(close);
        form.appendChild(todayTitleEl);
        form.appendChild(friendInfoEl);
        form.appendChild(todayWrap);
        form.appendChild(actions);
        d.appendChild(form);
        d.addEventListener("close", function () {
            todaySeq++; // uçuştaki cevap kapanmış pencereyi çizmesin
            todayBodyEl.textContent = "";
            friendInfoEl.textContent = "";
            friendCur = null;
        });
        doc.body.appendChild(d);
        todayDlg = d;
        return d;
    }

    function todayNote(text) {
        todayBodyEl.textContent = "";
        todayBodyEl.appendChild(el("p", "card-note today-note", text));
    }

    function foodsList(foods, showCal) {
        var ul = el("ul", "today-foods");
        list(foods).forEach(function (f) {
            var name = String((f && f.name) || "").trim() || "Adsız";
            var li = el("li", "today-food");
            li.appendChild(el("span", "today-food-name", name));
            if (showCal && f && isNum(f.calories)) {
                li.appendChild(el("span", "today-kcal", fmtKcal(f.calories)));
            }
            ul.appendChild(li);
        });
        return ul;
    }

    function fmtNum(n, max) {
        return Number(n).toLocaleString("tr-TR", { maximumFractionDigits: max });
    }

    // Su ve kahve bölümü (build 106, düzen build 109): "Su ve kahve" grup başlığı her zaman görünür.
    // Su ve kahve satırlarından girilmeyen "Girilmemiş" yazar; ikisi de yoksa iki ayrı boş kart çıkar.
    // Alan hiç gelmezse (eski RPC) ya da gün tamamen boşsa (gerçek yemek yok) bölüm çizilmez.
    function drinksSection(r, showCal, hasFood) {
        var hasWater = isNum(r.water_ml);
        var large = isNum(r.coffee_large) && r.coffee_large > 0 ? r.coffee_large : 0;
        var small = isNum(r.coffee_small) && r.coffee_small > 0 ? r.coffee_small : 0;
        if (!hasWater && !large && !small) {
            return null;
        }
        var water = hasWater ? Math.max(0, r.water_ml) : 0;
        var hasCoffee = large > 0 || small > 0;
        if (!(water > 0) && !hasCoffee && !hasFood) {
            return null;
        }
        var sec = el("section", "today-section");
        sec.appendChild(el("h3", "today-heading", "Su ve kahve"));
        function emptyCard(title) {
            var c = el("div", "today-meal today-meal--empty");
            var h = el("div", "today-meal-head");
            h.appendChild(el("span", "today-meal-title", title));
            h.appendChild(el("span", "today-empty", "Girilmemiş"));
            c.appendChild(h);
            return c;
        }
        if (!(water > 0) && !hasCoffee) {
            sec.appendChild(emptyCard("Su"));
            sec.appendChild(emptyCard("Kahve"));
            return sec;
        }
        var box = el("div", "today-meal today-drinks");
        var w = el("div", "today-drink");
        w.appendChild(el("span", "today-drink-label", "Su"));
        w.appendChild(
            water > 0
                ? el("span", "today-drink-value", fmtNum(water / 1000, 2) + " L")
                : el("span", "today-drink-value today-drink-value--empty", "Girilmemiş")
        );
        box.appendChild(w);
        var c = el("div", "today-drink");
        c.appendChild(el("span", "today-drink-label", "Kahve"));
        if (hasCoffee) {
            var parts = [];
            if (large) {
                parts.push(fmtNum(large, 2) + " bardak");
            }
            if (small) {
                parts.push(fmtNum(small, 2) + " küçük bardak");
            }
            var val = el("span", "today-drink-value", parts.join(" + "));
            if (showCal && isNum(r.drink_calories)) {
                val.appendChild(el("span", "today-kcal", fmtKcal(r.drink_calories)));
            }
            c.appendChild(val);
        } else {
            c.appendChild(el("span", "today-drink-value today-drink-value--empty", "Girilmemiş"));
        }
        box.appendChild(c);
        sec.appendChild(box);
        return sec;
    }

    function renderToday(r) {
        if (!r) {
            todayNote("Yüklenemedi. Lütfen tekrar dene.");
            return;
        }
        if (r.ok !== true) {
            todayNote(String(r.message || "Bulunamadı."));
            return;
        }
        if (r.code === "not_shared") {
            todayNote("Bugünü görmek için ikinizin de ilgili paylaşımı açması gerekir.");
            // İpucu yalnızca kullanıcının KENDİ durumuna dayanır; karşı tarafın durumu hakkında bir şey söylemez.
            if (shareSet && !shareSet.meals && !shareSet.calories) {
                todayBodyEl.appendChild(
                    el("p", "card-note today-note today-hint", "Kendi paylaşımların kapalı. Gizlilik Ayarları’ndan açabilirsin.")
                );
            }
            return;
        }
        var showMeals = r.show_meals === true;
        var showCal = r.show_calories === true;
        todayBodyEl.textContent = "";
        if (showMeals) {
            var groups = [
                ["Öğünler", "Öğün", list(r.meals)],
                ["Ara öğünler", "Ara öğün", list(r.snacks)],
            ];
            var any = false;
            var hasFood = false;
            groups.forEach(function (g) {
                if (!g[2].length) {
                    return;
                }
                any = true;
                g[2].forEach(function (m) {
                    if (list(m && m.foods).length) {
                        hasFood = true;
                    }
                });
                var sec = el("section", "today-section");
                sec.appendChild(el("h3", "today-heading", g[0]));
                g[2].forEach(function (m, i) {
                    var foods = list(m && m.foods);
                    var empty = !foods.length;
                    // Boş öğün: tek satırlık hafif kart (ad solda, "Girilmemiş" sağda); kalori gösterilmez.
                    var box = el("div", "today-meal" + (empty ? " today-meal--empty" : ""));
                    var head = el("div", "today-meal-head");
                    head.appendChild(el("span", "today-meal-title", g[1] + " " + (i + 1)));
                    if (empty) {
                        head.appendChild(el("span", "today-empty", "Girilmemiş"));
                    } else if (showCal && m && isNum(m.calories)) {
                        head.appendChild(el("span", "today-kcal today-meal-kcal", fmtKcal(m.calories)));
                    }
                    box.appendChild(head);
                    if (!empty) {
                        box.appendChild(foodsList(foods, showCal));
                    }
                    sec.appendChild(box);
                });
                todayBodyEl.appendChild(sec);
            });
            if (!any) {
                todayBodyEl.appendChild(el("p", "card-note today-note", "Bugün henüz yemek girilmemiş."));
            }
            var drinks = drinksSection(r, showCal, hasFood);
            if (drinks) {
                todayBodyEl.appendChild(drinks);
            }
        }
        if (showCal) {
            var total = el("div", "today-total");
            total.appendChild(el("span", "today-total-label", "Günlük toplam"));
            total.appendChild(el("span", "today-kcal", fmtKcal(isNum(r.total_calories) ? r.total_calories : 0)));
            todayBodyEl.appendChild(total);
        }
        todayBodyEl.appendChild(el("p", "card-note today-foot", "Yalnızca bugünün kaydı gösterilir. Arkadaşının verisi cihazı buluta gönderdikçe güncellenir."));
    }

    function openFriend(item) {
        var d = ensureTodayDialog();
        var mine = ++todaySeq;
        var full = fullNameOf(item);
        var user = String(item.username || "");
        todayTitleEl.textContent = full || user || "Arkadaş";
        friendCur = item;
        friendRemoveBtn.setAttribute("aria-label", personLabel(item) + " arkadaşlıktan çıkar");
        friendInfoEl.textContent = "";
        if (full && user) {
            friendInfoEl.appendChild(el("p", "friend-info-user", "@" + user));
        }
        var since = formatDate(item.since);
        if (since) {
            friendInfoEl.appendChild(el("p", "friend-info-since", since + " tarihinden beri arkadaşsınız."));
        }
        todayNote("Yükleniyor…");
        if (typeof d.showModal === "function") {
            if (!d.open) {
                d.showModal();
            }
        } else {
            d.setAttribute("open", "");
        }
        var params = {};
        params[ARGS.todayId] = item.id;
        function show(r) {
            if (mine !== todaySeq) {
                return;
            }
            renderToday(r);
        }
        try {
            sb.client.rpc("get_friend_today", params).then(
                function (res) {
                    show(res && !res.error ? unwrap(res) : null);
                },
                function () {
                    show(null);
                }
            );
        } catch (e) {
            show(null);
        }
    }

    /* ---------- Çizim ---------- */
    function actionButton(label, cls, iconId, onClick) {
        var b = el("button", "button button--small " + cls);
        b.type = "button";
        b.setAttribute("data-friend-act", "");
        if (iconId) {
            b.appendChild(svgIcon("button-icon", iconId));
        }
        b.appendChild(el("span", "button-label", label));
        b.disabled = busy;
        b.addEventListener("click", onClick);
        return b;
    }

    function row(item, sub, buttons, title) {
        var li = el("li", "friends-row");
        var info = el("div", "friends-row-info");
        info.appendChild(el("span", "friends-row-name", title !== undefined ? title : String(item.username || "")));
        if (sub) {
            info.appendChild(el("span", "friends-row-sub", sub));
        }
        li.appendChild(info);
        var actions = el("div", "friends-row-actions");
        buttons.forEach(function (b) {
            actions.appendChild(b);
        });
        li.appendChild(actions);
        return li;
    }

    // Arkadaşlarım satırı: solda tek satırda ad soyad (yoksa kullanıcı adı) • @kullanıcıadı; sağda (görünürse) çevrimiçi durumu ve ok.
    // Satırın tamamı tıklanabilir: arkadaş penceresini açar ("Çıkar" o pencerededir). Klavye/ekran okuyucu için
    // sol taraf gerçek bir düğmedir; sağ taraf süslemedir (tıklama satıra gider).
    function friendRow(item) {
        var full = fullNameOf(item);
        var user = String(item.username || "");
        var p = presenceOf(item);
        var li = el("li", "friends-row friends-row--friend");
        var info = el("button", "friends-row-info friends-row-main");
        info.type = "button";
        info.setAttribute("aria-haspopup", "dialog");
        // Tek satır: Ad Soyad • @kullanıcıadı. Sığmazsa önce @kullanıcıadı, ad soyad ancak çok uzunsa kısalır (CSS, üç nokta).
        var line = el("span", "friends-row-line");
        line.appendChild(el("span", "friends-row-name", full || user));
        if (full && user) {
            var dot = el("span", "friends-row-dot");
            dot.setAttribute("aria-hidden", "true");
            line.appendChild(dot);
            line.appendChild(el("span", "friends-row-sub friends-row-user", "@" + user));
        }
        info.appendChild(line);
        li.appendChild(info);
        var end = el("div", "friends-row-end");
        if (p && typeof p.online === "boolean") {
            var st = el("span", "friends-presence" + (p.online ? " friends-presence--on" : ""));
            st.appendChild(el("span", "friends-presence-dot"));
            st.appendChild(doc.createTextNode(p.online ? "Çevrimiçi" : "Çevrimdışı"));
            end.appendChild(st);
        }
        end.appendChild(svgIcon("friends-row-chevron", "hi-arrow-right-01"));
        li.appendChild(end);
        li.addEventListener("click", function () {
            if (busy) {
                return;
            }
            openFriend(item);
        });
        return li;
    }

    function card(title, count) {
        var c = el("section", "card friends-card");
        var h = el("header", "card-header");
        h.appendChild(el("h2", "card-header-title", title));
        if (count) {
            h.appendChild(el("span", "friends-count", String(count)));
        }
        c.appendChild(h);
        var body = el("div", "card-body");
        c.appendChild(body);
        return { root: c, body: body };
    }

    function listCard(title, items, emptyText, makeRow) {
        var c = card(title, items.length);
        if (!items.length) {
            c.body.appendChild(el("p", "card-note friends-empty", emptyText));
        } else {
            var ul = el("ul", "friends-list");
            items.forEach(function (item) {
                ul.appendChild(makeRow(item));
            });
            c.body.appendChild(ul);
        }
        return c.root;
    }

    function drawLists() {
        listsEl.textContent = "";
        topEl.textContent = "";
        if (!data) {
            if (loadFailed) {
                var fail = el("div", "empty-state");
                fail.appendChild(el("p", "empty-state-title", LOAD_ERROR));
                var retry = el("button", "button button--secondary");
                retry.type = "button";
                retry.appendChild(el("span", "button-label", "Tekrar dene"));
                retry.addEventListener("click", function () {
                    loadFailed = false;
                    draw();
                    load();
                });
                fail.appendChild(retry);
                listsEl.appendChild(fail);
            } else {
                var sk = el("p", "card-note friends-empty", "Yükleniyor…");
                sk.setAttribute("role", "status");
                listsEl.appendChild(sk);
            }
            return;
        }
        // Gelen istekler yalnızca varsa gösterilir (Arkadaş ekle kartının üstünde).
        if (data.incoming.length) {
            var incomingCard = listCard("Gelen istekler", data.incoming, "", function (item) {
                return row(item, formatDate(item.created_at), [
                    actionButton("Kabul et", "button--primary", "hi-checkmark-circle-02", function () {
                        respond(item, true);
                    }),
                    actionButton("Reddet", "button--secondary", "hi-cancel-01", function () {
                        respond(item, false);
                    }),
                ]);
            });
            // Kabul etmeden önce bilgi: arkadaş olunca ad soyad karşı tarafa görünür.
            var incomingBody = incomingCard.querySelector(".card-body");
            if (incomingBody) {
                incomingBody.insertBefore(
                    el("p", "card-note", "Kabul edersen ad soyadın bu kişiye görünür."),
                    incomingBody.firstChild
                );
            }
            topEl.appendChild(incomingCard);
        }
        // Giden istekler yalnızca varsa gösterilir; Arkadaşlarım her zaman.
        if (data.outgoing.length) {
            listsEl.appendChild(
                listCard("Giden istekler", data.outgoing, "", function (item) {
                    return row(item, formatDate(item.created_at), [
                        actionButton("Geri çek", "button--secondary", "hi-cancel-01", function () {
                            cancel(item);
                        }),
                    ]);
                })
            );
        }
        // Arkadaşlarım: 1. satır ad soyad (yoksa kullanıcı adı), 2. satır @kullanıcıadı; tarih gösterilmez.
        var sortedFriends = data.friends.slice().sort(function (a, b) {
            var an = fullNameOf(a) || String(a.username || "");
            var bn = fullNameOf(b) || String(b.username || "");
            return an.localeCompare(bn, "tr");
        });
        listsEl.appendChild(
            listCard("Arkadaşlarım", sortedFriends, "Henüz arkadaşın yok. Kullanıcı adını yazarak istek gönderebilirsin.", friendRow)
        );
    }

    function draw() {
        if (!section) {
            return;
        }
        drawLists();
        updatePrivacyButton();
        // Modal açıkken anahtar değişince içeriği yerinde güncellenir; modal kapanmaz ya da boşalmaz.
        if (privacyDlg && privacyDlg.open) {
            renderPrivacyDialog();
        }
    }

    /* ---------- Kurulum ---------- */
    function buildSection() {
        section = el("section", "friends-page");
        section.setAttribute("data-page-section", "friends");
        section.hidden = true;

        var header = el("header", "page-header");
        var text = el("div", "page-header-text");
        text.appendChild(el("h1", "page-header-title", "Arkadaşlar"));
        text.appendChild(el("p", "page-header-description", "Kullanıcı adıyla arkadaş ekle ve isteklerini yönet."));
        header.appendChild(text);

        var tools = el("div", "page-header-tools");
        privacyBtn = el("button", "button button--secondary friends-privacy-btn");
        privacyBtn.type = "button";
        privacyBtn.hidden = true;
        privacyBtn.setAttribute("aria-label", "Gizlilik Ayarları");
        privacyBtn.appendChild(svgIcon("button-icon", "hi-anonymous"));
        privacyBtn.appendChild(el("span", "button-label", "Gizlilik Ayarları"));
        privacyBtn.addEventListener("click", openPrivacyDialog);
        tools.appendChild(privacyBtn);
        header.appendChild(tools);

        section.appendChild(header);

        var wrap = el("div", "friends-stack");
        section.appendChild(wrap);

        // Sıra: Gelen istekler -> Arkadaş ekle -> Giden istekler -> Arkadaşlarım.
        // Dinamik kartlar iki ayrı kapta tutulur; ekleme kartı ikisinin arasındadır.
        topEl = el("div", "friends-slot");
        var addCard = card("Arkadaş ekle");
        addCard.root.setAttribute("data-friend-add", "");
        addCard.body.appendChild(
            el("p", "card-note", "Eklemek istediğin kişinin kullanıcı adını tam olarak yaz. Büyük/küçük harf fark etmez. İstek kabul edilirse ad soyadın karşı tarafa görünür.")
        );
        var form = el("div", "friends-add");
        var field = el("label", "field");
        field.appendChild(el("span", "field-label", "Kullanıcı adı"));
        inputEl = el("input", "field-input");
        inputEl.type = "text";
        inputEl.placeholder = "Tam kullanıcı adını girin";
        inputEl.maxLength = MAX_NAME;
        inputEl.autocomplete = "off";
        inputEl.setAttribute("autocapitalize", "none");
        inputEl.setAttribute("autocorrect", "off");
        inputEl.spellcheck = false;
        field.appendChild(inputEl);
        form.appendChild(field);
        statusEl = el("p", "feedback-status", "");
        statusEl.setAttribute("role", "status");
        statusEl.hidden = true;
        form.appendChild(statusEl);
        var actions = el("div", "feedback-actions");
        sendBtn = el("button", "button button--primary");
        sendBtn.type = "button";
        sendBtn.appendChild(svgIcon("button-icon", "hi-user-add-01"));
        sendBtn.appendChild(el("span", "button-label", "İstek gönder"));
        actions.appendChild(sendBtn);
        form.appendChild(actions);
        addCard.body.appendChild(form);

        listsEl = el("div", "friends-slot");
        wrap.appendChild(topEl);
        wrap.appendChild(addCard.root);
        wrap.appendChild(listsEl);

        sendBtn.addEventListener("click", sendRequest);
        inputEl.addEventListener("keydown", function (e) {
            if (e.key === "Enter") {
                e.preventDefault();
                sendRequest();
            }
        });
        inputEl.addEventListener("input", function () {
            if (!statusEl.hidden) {
                setStatus("", false);
            }
        });

        main.appendChild(section);

        // Sayfa her açıldığında liste sunucudan tazelenir (render() sık çağrıldığı için yükleme burada).
        new MutationObserver(function () {
            if (!section.hidden) {
                load();
            }
        }).observe(section, { attributes: true, attributeFilter: ["hidden"] });
    }

    function buildNavLink() {
        var nav = doc.querySelector(".app-sidebar-nav");
        if (!nav || nav.querySelector('[data-nav="friends"]')) {
            return;
        }
        var a = el("a", "app-sidebar-nav-link");
        a.href = "#friends";
        a.setAttribute("data-nav", "friends");
        a.appendChild(svgIcon("app-sidebar-nav-link-icon", "hi-user-multiple-02"));
        a.appendChild(el("span", "app-sidebar-nav-link-label", "Arkadaşlar"));
        badgeEl = el("span", "app-sidebar-nav-link-badge", "0");
        badgeEl.hidden = true;
        a.appendChild(badgeEl);
        navLink = a;
        var toggle = doc.querySelector(".app-topbar-toggle");
        if (toggle) {
            dotEl = el("span", "app-topbar-toggle-dot");
            dotEl.hidden = true;
            dotEl.setAttribute("aria-hidden", "true");
            toggle.appendChild(dotEl);
        }
        var settings = nav.querySelector('[data-nav="settings"]');
        nav.insertBefore(a, settings || null);
    }

    buildSection();
    buildNavLink();
    refreshCount();
    function refreshPresenceIfOpen() {
        if (section && !section.hidden) {
            loadPresence();
            loadShareSettings();
        }
    }
    global.setInterval(function () {
        if (!doc.hidden) {
            refreshCount();
            refreshPresenceIfOpen();
        }
    }, COUNT_MS);
    doc.addEventListener("visibilitychange", function () {
        if (!doc.hidden) {
            refreshCount();
            refreshPresenceIfOpen();
        }
    });

    global.DiyetistanFriends = {
        // app.js render() her çağrıldığında: eldeki listeyi çizer (sunucudan yükleme sayfa açılınca yapılır).
        render: function () {
            draw();
        },
    };
})(window);
