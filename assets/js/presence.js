/* ==========================================================================
   presence.js
   Çevrimiçi durumu (heartbeat) ve ad-soyad eşitlemesi. Her kullanıcıda çalışır.
   Tabloya doğrudan yazmaz: rpc('heartbeat') ve rpc('set_full_name') kullanır.
   İki yönlü ad-soyad: kullanıcı Ayarlar'dan değiştirirse set_full_name ile sunucuya gider;
   yönetici değiştirirse auth user_metadata.admin_name (sürüm işareti) üzerinden yerele işlenir.
   Hatalar sessizce yutulur, uygulamayı bozmaz.
   Aynı döngü, yönetici bildirimlerinin kontrolünü de tetikler (notifications.js).
========================================================================== */
(function (global) {
    "use strict";

    var INTERVAL = 60 * 1000;
    var sb = global.DiyetistanSupabase;
    var timer = null;
    var lastName = null;
    var lastAdminAt = null; // sunucudaki son yönetici ad değişikliği işareti (admin_name.at)
    var lastAck = null; // bu kullanıcının işlenmiş saydığı işaret (user_metadata.name_ack)
    var reconciling = false;
    var startDone = false;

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

    // Yönetici bildirimlerini kontrol eder (notifications.js yüklüyse).
    function notify() {
        var n = global.DiyetistanNotifications;
        if (n && typeof n.check === "function") {
            n.check();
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
                reconcileName();
                notify();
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

    function canWrite() {
        var app = global.DiyetistanApp;
        return !app || typeof app.canWrite !== "function" || app.canWrite();
    }

    // Ayarlar sayfası görünürken yerel ad değiştirilmez (açık formdaki yazılanlar silinmesin).
    function settingsOpen() {
        var sec = global.document.querySelector('[data-page-section="settings"]');
        return !!sec && !sec.hidden;
    }

    // Yönetici değişikliği var ama bu kullanıcı henüz işlenmiş saymamış.
    function pending() {
        return lastAdminAt !== null && lastAdminAt !== lastAck;
    }

    function ack(at) {
        try {
            Promise.resolve(sb.client.auth.updateUser({ data: { name_ack: at } })).then(
                function (res) {
                    if (res && res.error) {
                        console.error("Ad değişikliği işareti kaydedilemedi:", res.error.message);
                        return;
                    }
                    lastAck = at;
                },
                function (e) {
                    console.error("Ad değişikliği işareti kaydedilemedi:", e);
                }
            );
        } catch (e) {
            console.error("Ad değişikliği işareti kaydedilemedi:", e);
        }
    }

    // Yöneticinin yaptığı ad-soyad değişikliğini (auth user_metadata.admin_name) yerele işler.
    // Çözüm: true = sunucuya soruldu (işaret olsun ya da olmasın), false = sorulamadı.
    // Yalnızca yazabilen (sahip) sekmede ve Ayarlar formu açık değilken uygulanır; aksi halde sonraki tura kalır.
    function reconcileName() {
        if (!sb || !sb.client || reconciling) {
            return Promise.resolve(false);
        }
        reconciling = true;
        return Promise.resolve(sb.client.auth.getUser())
            .then(function (res) {
                var user = res && res.data && res.data.user;
                if (!user) {
                    return false;
                }
                var meta = user.user_metadata || {};
                var an = meta.admin_name;
                lastAck = typeof meta.name_ack === "string" ? meta.name_ack : null;
                if (
                    !an ||
                    typeof an !== "object" ||
                    typeof an.at !== "string" ||
                    typeof an.name !== "string" ||
                    typeof an.surname !== "string"
                ) {
                    lastAdminAt = null;
                    return true;
                }
                lastAdminAt = an.at;
                if (!pending() || !canWrite() || settingsOpen()) {
                    return true;
                }
                var store = global.DiyetistanStore;
                if (!store || typeof store.setProfileName !== "function") {
                    return true;
                }
                var r = store.setProfileName(an.name, an.surname);
                if (!r || r.ok === false) {
                    console.error("Yönetici ad değişikliği uygulanamadı:", r && r.message);
                    return true;
                }
                // Sunucudaki ad zaten yöneticinin yazdığıdır; yeniden göndermeye gerek yok.
                lastName = fullName();
                ack(an.at);
                lastAck = an.at;
                return true;
            })
            .catch(function (e) {
                console.error("Ad-soyad kontrolü başarısız:", e);
                return false;
            })
            .then(function (ok) {
                reconciling = false;
                afterReconcile(ok);
                return ok;
            });
    }

    // Açılıştaki ilk eşitleme: yönetici değişikliği bekliyorsa yerel (eski) adı sunucuya yazmaz.
    function afterReconcile(ok) {
        if (startDone || ok !== true) {
            return;
        }
        startDone = true;
        if (pending()) {
            lastName = fullName();
            return;
        }
        syncName();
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
                        return;
                    }
                    // Kullanıcının kendi değişikliği, bilinen yönetici işaretinden yenidir: işlenmiş say.
                    if (pending()) {
                        ack(lastAdminAt);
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
    reconcileName(); // ilk eşitleme (syncName) bu kontrolden sonra, afterReconcile içinde yapılır
    notify();
    if (document.visibilityState === "visible") {
        start();
    }
    document.addEventListener("visibilitychange", function () {
        if (document.visibilityState === "visible") {
            beat(false);
            reconcileName();
            notify();
            start();
        } else {
            stop();
        }
    });
})(window);
