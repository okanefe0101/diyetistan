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
   Paylaşım (6. adım): çevrimiçi durumu varsayılan olarak kimseye gösterilmez. rpc: list_friends_presence,
   set_share_master (ana anahtar), set_friend_share (arkadaş bazlı). Karşılıklıdır: iki taraf da paylaşıyorsa görünür.
   Bu RPC'ler yoksa ya da başarısızsa paylaşım alanları hiç görünmez, liste eskisi gibi çalışır.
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
        shareId: "p_id",
        shareOnline: "p_online",
        masterOnline: "p_online",
    };
    var GENERIC = "İşlem tamamlanamadı. Lütfen tekrar dene.";
    var LOAD_ERROR = "Liste yüklenemedi. Lütfen tekrar dene.";
    var MAX_NAME = 40;

    var SVG_NS = "http://www.w3.org/2000/svg";
    var ICON_SPRITE = "assets/icons/sprite.svg?v=4";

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
    var presence = null; // { master: bool, byId: { "<arkadaşlık id>": { pref, they_share, online } } }; null: yok
    var presenceKey = "";
    var presenceSeq = 0;
    var shareBusy = false;
    var shareDialog = null;
    var shareEls = null;
    var shareItem = null;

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

    function remove(item) {
        confirmRemove(personLabel(item)).then(function (yes) {
            if (!yes) {
                return;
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
                    renderShare();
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

    function shareCard() {
        var c = card("Paylaşım");
        c.body.appendChild(
            el(
                "p",
                "card-note",
                "Çevrimiçi durumun varsayılan olarak kimseye gösterilmez. Ana anahtarı açıp göstermek istediğin arkadaşları kendin seç. Karşılıklıdır: durumunu paylaşmayan, arkadaşlarının durumunu da göremez."
            )
        );
        var sw = makeSwitch("Çevrimiçi durumumu paylaş");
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
                    toast(on ? "Paylaşım açıldı. Göstermek istediğin arkadaşları seç." : "Paylaşım kapatıldı.", "success");
                }
                sw.input.disabled = false;
            });
        });
        c.body.appendChild(sw.root);
        return c.root;
    }

    function ensureShareDialog() {
        if (shareDialog) {
            return shareDialog;
        }
        var d = el("dialog", "confirm-dialog share-dialog");
        var form = el("form", "confirm-dialog-form");
        form.method = "dialog";
        var title = el("h2", "confirm-dialog-title");
        var sw = makeSwitch("Çevrimiçi durumumu bu arkadaşıma göster");
        var note = el("p", "confirm-dialog-message");
        var theirs = el("p", "confirm-dialog-message");
        var actions = el("div", "confirm-dialog-actions");
        var close = el("button", "button button--secondary");
        close.type = "submit";
        close.value = "close";
        close.appendChild(el("span", "button-label", "Kapat"));
        actions.appendChild(close);
        form.appendChild(title);
        form.appendChild(sw.root);
        form.appendChild(note);
        form.appendChild(theirs);
        form.appendChild(actions);
        d.appendChild(form);
        doc.body.appendChild(d);
        sw.input.addEventListener("change", function () {
            var on = sw.input.checked;
            if (!shareItem || !presence || shareBusy) {
                sw.input.checked = !on;
                return;
            }
            sw.input.disabled = true;
            var params = {};
            params[ARGS.shareId] = shareItem.id;
            params[ARGS.shareOnline] = on;
            callShare("set_friend_share", params, function (ok) {
                if (!ok) {
                    sw.input.checked = !on;
                }
                sw.input.disabled = false;
            });
        });
        d.addEventListener("close", function () {
            shareItem = null;
        });
        shareDialog = d;
        shareEls = { title: title, sw: sw, note: note, theirs: theirs };
        return d;
    }

    function renderShare() {
        if (!shareDialog || !shareDialog.open || !shareItem || !presence) {
            return;
        }
        var p = presenceOf(shareItem) || {};
        shareEls.title.textContent = personLabel(shareItem);
        shareEls.sw.input.checked = p.pref === true;
        shareEls.sw.input.disabled = !presence.master || shareBusy;
        shareEls.note.textContent = presence.master
            ? "Karşılıklıdır: sen göstermezsen onun durumunu da göremezsin."
            : "Önce bu sayfadaki Paylaşım kartından ana anahtarı aç.";
        var line =
            p.they_share === true
                ? "Arkadaşın çevrimiçi durumunu seninle paylaşıyor."
                : "Arkadaşın çevrimiçi durumunu seninle paylaşmıyor.";
        if (p.online === true) {
            line += " Şu an çevrimiçi.";
        } else if (p.online === false) {
            line += " Şu an çevrimdışı.";
        }
        shareEls.theirs.textContent = line;
    }

    function openShare(item) {
        if (!presence) {
            return;
        }
        var d = ensureShareDialog();
        if (typeof d.showModal !== "function") {
            toast("Bu cihazda paylaşım penceresi açılamadı.", "error");
            return;
        }
        shareItem = item;
        d.returnValue = "";
        d.showModal();
        renderShare();
        loadPresence();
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

    // Arkadaşlarım satırı: ad soyad (yoksa kullanıcı adı), 2. satırda @kullanıcıadı ve (görünürse) çevrimiçi durumu.
    function friendRow(item) {
        var full = fullNameOf(item);
        var user = String(item.username || "");
        var p = presenceOf(item);
        var li = el("li", "friends-row");
        var info = el(p ? "button" : "div", "friends-row-info" + (p ? " friends-row-open" : ""));
        if (p) {
            info.type = "button";
            info.setAttribute("aria-label", "Paylaşım ayarları: " + (full || user));
            info.addEventListener("click", function () {
                openShare(item);
            });
        }
        info.appendChild(el("span", "friends-row-name", full || user));
        var sub = el("span", "friends-row-sub");
        var hasSub = false;
        if (full && user) {
            sub.appendChild(doc.createTextNode("@" + user));
            hasSub = true;
        }
        if (p && typeof p.online === "boolean") {
            if (hasSub) {
                sub.appendChild(doc.createTextNode(" · "));
            }
            var st = el("span", "friends-presence" + (p.online ? " friends-presence--on" : ""));
            st.appendChild(el("span", "friends-presence-dot"));
            st.appendChild(doc.createTextNode(p.online ? "Çevrimiçi" : "Çevrimdışı"));
            sub.appendChild(st);
            hasSub = true;
        }
        if (hasSub) {
            info.appendChild(sub);
        }
        li.appendChild(info);
        var actions = el("div", "friends-row-actions");
        if (p) {
            actions.appendChild(
                actionButton("Paylaşım", "button--secondary", null, function () {
                    openShare(item);
                })
            );
        }
        actions.appendChild(
            actionButton("Çıkar", "button--secondary", "hi-cancel-01", function () {
                remove(item);
            })
        );
        li.appendChild(actions);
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
        // Paylaşım kartı yalnızca sunucu RPC'leri çalışıyorsa görünür.
        if (presence) {
            listsEl.appendChild(shareCard());
        }
        listsEl.appendChild(
            listCard("Arkadaşlarım", sortedFriends, "Henüz arkadaşın yok. Kullanıcı adını yazarak istek gönderebilirsin.", friendRow)
        );
    }

    function draw() {
        if (!section) {
            return;
        }
        drawLists();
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
