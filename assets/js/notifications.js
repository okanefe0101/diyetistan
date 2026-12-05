/* ==========================================================================
   notifications.js
   Yöneticinin gönderdiği pop-up bildirimleri gösterir. Her kullanıcıda çalışır.
   Tabloya doğrudan erişmez: rpc('list_pending_notifications') ve rpc('dismiss_notification') kullanır.
   Kontrol presence.js'in döngüsünden (açılış + sekme görünürken ~60 sn) check() ile tetiklenir.
   Metinler textContent ile yazılır (HTML çalışmaz). Hatalar sessizce yutulur, uygulamayı bozmaz.
========================================================================== */
(function (global) {
    "use strict";

    var sb = global.DiyetistanSupabase;
    var queue = []; // gösterilmeyi bekleyen bildirimler (eskisi önce)
    var known = {}; // bu sayfa ömrü boyunca görülen kimlikler: aynı bildirim iki kez kuyruğa girmez
    var retry = {}; // kapatma bilgisi sunucuya gidemeyen kimlikler: sonraki turda yeniden denenir
    var current = null;
    var fetching = false;
    var dlg = null;
    var titleEl = null;
    var messageEl = null;

    // Pop-up şu durumlarda açılmaz, bir sonraki tura kalır: sekme görünür değil, bu sekme yazabilen (sahip)
    // sekme değil, başka bir pencere/menü/tur açık.
    function blocked() {
        if (global.document.visibilityState !== "visible") {
            return true;
        }
        var app = global.DiyetistanApp;
        if (app && typeof app.canWrite === "function" && !app.canWrite()) {
            return true;
        }
        var doc = global.document;
        if (doc.querySelector("dialog[open]")) {
            return true;
        }
        var tour = doc.querySelector(".tour");
        if (tour && !tour.hidden) {
            return true;
        }
        if (doc.querySelector(".row-menu:not([hidden])")) {
            return true;
        }
        return false;
    }

    function build() {
        dlg = global.document.createElement("dialog");
        dlg.className = "confirm-dialog notification-dialog";
        var form = global.document.createElement("form");
        form.className = "confirm-dialog-form";
        form.method = "dialog";
        titleEl = global.document.createElement("h2");
        titleEl.className = "confirm-dialog-title";
        messageEl = global.document.createElement("p");
        messageEl.className = "confirm-dialog-message";
        var actions = global.document.createElement("div");
        actions.className = "confirm-dialog-actions";
        var ok = global.document.createElement("button");
        ok.className = "button button--primary";
        ok.type = "submit";
        ok.value = "close";
        var label = global.document.createElement("span");
        label.className = "button-label";
        label.textContent = "Kapat";
        ok.appendChild(label);
        actions.appendChild(ok);
        form.appendChild(titleEl);
        form.appendChild(messageEl);
        form.appendChild(actions);
        dlg.appendChild(form);
        global.document.body.appendChild(dlg);
        // Kapat düğmesi, Esc ya da başka bir yolla kapanınca bildirim sunucuda kapatılır ve sıradaki gösterilir.
        dlg.addEventListener("close", function () {
            var item = current;
            current = null;
            if (item) {
                dismiss(item.id);
            }
            show();
        });
    }

    function dismiss(id) {
        try {
            Promise.resolve(sb.client.rpc("dismiss_notification", { p_notification_id: id })).then(
                function (res) {
                    if (res && res.error) {
                        retry[id] = true;
                        console.error("Bildirim kapatılamadı:", res.error.message);
                        return;
                    }
                    delete retry[id];
                },
                function (e) {
                    retry[id] = true;
                    console.error("Bildirim kapatılamadı:", e);
                }
            );
        } catch (e) {
            retry[id] = true;
            console.error("Bildirim kapatılamadı:", e);
        }
    }

    function show() {
        if (current || !queue.length || blocked()) {
            return;
        }
        if (!dlg) {
            build();
        }
        var item = queue.shift();
        current = item;
        titleEl.textContent = item.title;
        messageEl.textContent = item.message;
        dlg.showModal();
    }

    function fetchPending() {
        if (fetching) {
            return;
        }
        fetching = true;
        try {
            Promise.resolve(sb.client.rpc("list_pending_notifications")).then(
                function (res) {
                    fetching = false;
                    if (!res || res.error || !Array.isArray(res.data)) {
                        if (res && res.error) {
                            console.error("Bildirimler alınamadı:", res.error.message);
                        }
                        return;
                    }
                    res.data.forEach(function (n) {
                        if (
                            !n ||
                            typeof n.id !== "string" ||
                            typeof n.title !== "string" ||
                            typeof n.message !== "string" ||
                            known[n.id]
                        ) {
                            return;
                        }
                        known[n.id] = true;
                        queue.push({ id: n.id, title: n.title, message: n.message });
                    });
                    show();
                },
                function (e) {
                    fetching = false;
                    console.error("Bildirimler alınamadı:", e);
                }
            );
        } catch (e) {
            fetching = false;
            console.error("Bildirimler alınamadı:", e);
        }
    }

    // presence.js açılışta ve her turda çağırır.
    function check() {
        if (!sb || !sb.client) {
            return;
        }
        Object.keys(retry).forEach(function (id) {
            dismiss(id);
        });
        if (current) {
            return;
        }
        if (queue.length) {
            show();
            return;
        }
        fetchPending();
    }

    global.DiyetistanNotifications = { check: check };
})(window);
