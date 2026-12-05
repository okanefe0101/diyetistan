/* ==========================================================================
   presence.js
   Çevrimiçi durumu (heartbeat) ve ad-soyad eşitlemesi. Her kullanıcıda çalışır.
   Yalnızca rpc('heartbeat') ve rpc('set_full_name') kullanır; tabloya doğrudan yazmaz.
   Hatalar sessizce yutulur, uygulamayı bozmaz.
========================================================================== */
(function (global) {
    "use strict";

    var INTERVAL = 60 * 1000;
    var sb = global.DiyetistanSupabase;
    var timer = null;
    var lastName = null;

    function beat(opened) {
        if (!sb || !sb.client) {
            return;
        }
        try {
            var args = opened ? { p_opened: true } : {};
            Promise.resolve(sb.client.rpc("heartbeat", args)).then(
                function (res) {
                    if (res && res.error) {
                        console.error("Heartbeat başarısız:", res.error.message);
                    }
                },
                function (e) {
                    console.error("Heartbeat başarısız:", e);
                }
            );
        } catch (e) {
            console.error("Heartbeat başarısız:", e);
        }
    }

    function stop() {
        if (timer) {
            clearInterval(timer);
            timer = null;
        }
    }

    function start() {
        if (timer) {
            return;
        }
        timer = setInterval(function () {
            if (document.visibilityState === "visible") {
                beat(false);
            }
        }, INTERVAL);
    }

    function fullName() {
        try {
            var p = global.DiyetistanStore && global.DiyetistanStore.get().profile;
            if (!p) {
                return "";
            }
            return [p.name, p.surname]
                .map(function (x) {
                    return String(x || "").trim();
                })
                .filter(Boolean)
                .join(" ");
        } catch (e) {
            return "";
        }
    }

    // Ad-soyad boşsa ya da son gönderilenle aynıysa göndermez.
    function syncName() {
        if (!sb || !sb.client) {
            return;
        }
        var full = fullName();
        if (!full || full === lastName) {
            return;
        }
        var sent = full;
        lastName = sent;
        try {
            Promise.resolve(sb.client.rpc("set_full_name", { p_full_name: sent })).then(
                function (res) {
                    if (res && res.error) {
                        lastName = null;
                        console.error("Ad-soyad eşitlenemedi:", res.error.message);
                    }
                },
                function (e) {
                    lastName = null;
                    console.error("Ad-soyad eşitlenemedi:", e);
                }
            );
        } catch (e) {
            lastName = null;
            console.error("Ad-soyad eşitlenemedi:", e);
        }
    }

    global.DiyetistanPresence = { syncName: syncName };

    if (!sb || !sb.client) {
        return;
    }

    // Açılışta bir kez "açıldı" bilgisiyle; sonra yalnızca sekme görünürken periyodik.
    beat(true);
    syncName();
    if (document.visibilityState === "visible") {
        start();
    }
    document.addEventListener("visibilitychange", function () {
        if (document.visibilityState === "visible") {
            beat(false);
            start();
        } else {
            stop();
        }
    });
})(window);
