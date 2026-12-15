/* ==========================================================================
   update.js
   "Yeni sürüm hazır" penceresi.
   Ana ekran kısayolunda sayfayı yenilemenin yolu olmadığı için uygulama, sunucudaki
   version.json'a bakar. Sunucudaki yayın numarası (build) bu sayfanınkinden büyükse
   kapatılamayan bir "Yenile" penceresi gösterir.

   - Bu dosya auth.js'e bağlı değildir; giriş ekranında da çalışır.
   - İnternet yoksa, dosya okunamazsa ya da bozuksa hiçbir şey gösterilmez (sessiz geçilir).
   - Sayfa kendiliğinden yenilenmez; yalnızca kullanıcı "Yenile"ye basınca yenilenir.
   - Yenilemeden önce bekleyen veri buluta gönderilmeye çalışılır; olmazsa beklenmez, veri yerelde kalır.
   - Yenileme sonrası sürüm hâlâ uyuşmuyorsa döngüye girilmez; tek seferlik uyarı verilir.
   Yayın numarası iki yerde AYNI olmalıdır: index.html (DIYETISTAN_BUILD) ve version.json.
   !!! YAPAY ZEKA VE GELİŞTİRİCİ İÇİN: Projede her değişiklikte (küçük de olsa) bu iki sayıyı 1 artır ve değişen dosyaların ?v=N numarasını artır.
   Artırılmazsa kullanıcılar güncellemeyi göremez; ana ekran kısayolunda yenileme yolu yoktur.
   WEBVIEW / ANA EKRAN UYGULAMASI: Sayfa yenileme yolu kapalıdır, bu yüzden yayın tamamlanır tamamlanmaz uygulama açıksa pencere
   KENDİLİĞİNDEN açılmalıdır. Bunun için uygulama öndeyken her INTERVAL (20 sn) version.json kontrol edilir; olay tabanlı
   tetikleyiciler (öne gelme, odak, dokunma) yalnızca yedektir, çünkü webview'de güvenilir değildir. INTERVAL'ı büyütme (ör. dakikalar).
   Pencere YALNIZCA sunucudaki version.json "build" > sayfadaki DIYETISTAN_BUILD ise çıkar. Aynı build ile yeniden yayın yapılırsa
   (içerik değişse bile) bu cihazlarda pencere çıkmaz. Ayrıca auth.js değişince index.html'deki auth.js?v de artmalıdır
   (index.html > auth.js > buildScripts zinciri). Ayrıntı ve zorunlu kontrol listesi: index.html başındaki yorum.
========================================================================== */
(function (global) {
    "use strict";

    var doc = global.document;
    var local = Number(global.DIYETISTAN_BUILD);
    if (!isFinite(local)) {
        return;
    }

    var VERSION_URL = "version.json";
    var ATTEMPT_KEY = "diyetistan.update.attempt";
    var LAST_OK_KEY = "diyetistan.update.lastOk";
    var SEEN_KEY = "diyetistan.update.seen"; // bu cihazda açılmış en yüksek sürüm
    var STALE_KEY = "diyetistan.update.stale"; // bayat sayfa için son otomatik tazeleme
    var FETCH_TIMEOUT = 8000;
    var FLUSH_WAIT = 3000;
    var MIN_GAP = 10 * 1000; // iki kontrol arası en az süre
    var MIN_GAP_STALE = 5 * 1000; // uzun süredir başarılı kontrol yoksa
    var STALE_AFTER = 6 * 60 * 60 * 1000;
    var INTERVAL = 20 * 1000; // uygulama öndeyken düzenli kontrol (webview'de "öne gelme" olayı güvenilmez; asıl güvence bu zamanlayıcıdır)
    // Başarısız kontrolde tekrar. iPhone'da uygulama öne gelir gelmez internet hazır olmayabilir; bu yüzden ilk denemeler hızlı.
    var RETRY_STEPS = [3 * 1000, 10 * 1000, 30 * 1000, 60 * 1000, 120 * 1000, 300 * 1000];
    var STUCK_AFTER = FETCH_TIMEOUT + 2000; // bu süreyi aşan istek "donmuş" sayılır (iPhone uygulamayı dondurunca olabilir)
    var TICK = 5 * 1000; // uyku/dondurma algılayıcı: iPhone sayfayı dondurunca zamanlayıcı durur, uyanınca arada büyük boşluk görülür
    var SLEEP_GAP = 20 * 1000;
    var INTERACTION_GAP = 20 * 1000; // ekrana dokunulunca son başarılı kontrol bundan eskiyse kontrol edilir
    // TEST YARDIMCISI (normalde KAPALI; 08.12.2026'da açılıp doğrulandı, ayrıntı README bölüm 13): açılırsa sol altta küçük "Sürüm N · sunucu M · saat ✓" yazısı gösterir; bayat sayfa tazelemesinden gelindiyse sürümün yanında ↻ görünür. Teşhis gerekirse true yapılıp yeni build yüklenir.
    var SHOW_STATUS = false;
    var CACHE_WINDOW = 10 * 60 * 1000; // GitHub Pages sayfa önbelleği (~10 dk): bu süre içindeki başarısız deneme "tamamlanamadı" sayılır

    var checking = false;
    var checkSeq = 0;
    var checkStartedAt = 0;
    var currentCtrl = null;
    var lastOkAt = 0;
    var lastAttempt = 0;
    var retryIndex = 0;
    var retryTimer = null;
    var remoteBuild = null; // gösterilen/bilinen sunucu numarası
    var softDismissed = null; // "Devam et" denen numara (yalnızca bu oturum)
    var lossConfirmed = false;
    var dlg = null;
    var titleEl = null;
    var messageEl = null;
    var primaryBtn = null;
    var primaryLabel = null;
    var secondaryBtn = null;
    var mode = null; // "update" | "loss" | "failed"

    /* ---------- Yerel depolama (hata verirse yok sayılır) ---------- */
    function lsGet(key) {
        try {
            return global.localStorage.getItem(key);
        } catch (e) {
            return null;
        }
    }
    function lsSet(key, value) {
        try {
            global.localStorage.setItem(key, value);
        } catch (e) {
            /* yok say */
        }
    }
    function lsRemove(key) {
        try {
            global.localStorage.removeItem(key);
        } catch (e) {
            /* yok say */
        }
    }
    function readAttempt() {
        try {
            var a = JSON.parse(lsGet(ATTEMPT_KEY));
            if (a && typeof a.to === "number" && typeof a.ts === "number") {
                return a;
            }
        } catch (e) {
            /* yok say */
        }
        return null;
    }

    /* ---------- Test yardımcısı: küçük durum yazısı ---------- */
    var statusEl = null;
    var refreshedAt = 0; // bayat sayfa tazelemesinden gelindiyse o anın zamanı (yalnızca durum yazısı için)
    function pad(n) {
        return (n < 10 ? "0" : "") + n;
    }
    function setStatus(ok) {
        if (!SHOW_STATUS || !doc.body) {
            return;
        }
        if (!statusEl) {
            statusEl = doc.createElement("div");
            statusEl.setAttribute("aria-hidden", "true");
            statusEl.style.cssText =
                "position:fixed;left:8px;bottom:calc(4px + env(safe-area-inset-bottom, 0px));z-index:9999;" +
                "font:10px/1.3 system-ui,sans-serif;color:#7a7a7a;opacity:.85;pointer-events:none;";
            doc.body.appendChild(statusEl);
        }
        var text = "Sürüm " + local;
        if (refreshedAt && Date.now() - refreshedAt < 10 * 60 * 1000) {
            text += " ↻"; // bu açılış, bayat sayfa algılanıp otomatik tazelendikten sonra geldi
        }
        if (ok !== null) {
            var d = new Date();
            if (ok && remoteBuild !== null) {
                text += " · sunucu " + remoteBuild;
            }
            text += " · " + pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds()) + (ok ? " ✓" : " ✗");
        }
        statusEl.textContent = text;
    }

    /* ---------- Adres temizliği: önceki yenilemeden kalan ?r= eki kaldırılır ---------- */
    function cleanUrl() {
        try {
            var u = new global.URL(global.location.href);
            if (u.searchParams.has("r")) {
                u.searchParams.delete("r");
                global.history.replaceState(null, "", u.pathname + u.search + u.hash);
            }
        } catch (e) {
            /* yok say */
        }
    }

    /* ---------- Pencere ---------- */
    function build() {
        dlg = doc.createElement("dialog");
        dlg.className = "confirm-dialog update-dialog";
        dlg.setAttribute("aria-live", "assertive");
        var form = doc.createElement("div");
        form.className = "confirm-dialog-form";
        titleEl = doc.createElement("h2");
        titleEl.className = "confirm-dialog-title";
        messageEl = doc.createElement("p");
        messageEl.className = "confirm-dialog-message";
        var actions = doc.createElement("div");
        actions.className = "confirm-dialog-actions";

        secondaryBtn = doc.createElement("button");
        secondaryBtn.type = "button";
        secondaryBtn.className = "button button--secondary";
        var secLabel = doc.createElement("span");
        secLabel.className = "button-label";
        secLabel.textContent = "Devam et";
        secondaryBtn.appendChild(secLabel);
        secondaryBtn.hidden = true;

        primaryBtn = doc.createElement("button");
        primaryBtn.type = "button";
        primaryBtn.className = "button button--primary";
        primaryLabel = doc.createElement("span");
        primaryLabel.className = "button-label";
        primaryBtn.appendChild(primaryLabel);

        actions.appendChild(secondaryBtn);
        actions.appendChild(primaryBtn);
        form.appendChild(titleEl);
        form.appendChild(messageEl);
        form.appendChild(actions);
        dlg.appendChild(form);
        doc.body.appendChild(dlg);

        // Esc ile kapanmaz: güncelleme yapılmadan uygulama kullanılamaz.
        dlg.addEventListener("cancel", function (e) {
            e.preventDefault();
        });
        // Başka bir yolla kapanırsa (tarayıcı zorlarsa) engel sürdüğü sürece yeniden açılır.
        dlg.addEventListener("close", function () {
            if (mode === "update" || mode === "loss") {
                open();
            }
        });
        primaryBtn.addEventListener("click", onPrimary);
        secondaryBtn.addEventListener("click", onSecondary);
    }

    function open() {
        if (!dlg || dlg.open) {
            return;
        }
        try {
            dlg.showModal();
        } catch (e) {
            dlg.setAttribute("open", "");
        }
    }

    function close() {
        mode = null;
        if (dlg && dlg.open) {
            dlg.close();
        }
    }

    function setMode(next) {
        mode = next;
        primaryBtn.disabled = false;
        secondaryBtn.hidden = true;
        if (next === "update") {
            titleEl.textContent = "Yeni sürüm hazır";
            messageEl.textContent = "Uygulamayı kullanmaya devam etmek için güncelleyin. Girdiğiniz veriler kaybolmaz.";
            primaryLabel.textContent = "Yenile";
        } else if (next === "loss") {
            titleEl.textContent = "Kaydedilmemiş alanlar var";
            messageEl.textContent =
                "Formda hatalı ya da eksik alanlar var. Şimdi yenilerseniz bu alanlara yazdıklarınız kaydedilmez.";
            primaryLabel.textContent = "Yine de yenile";
        } else if (next === "failed") {
            titleEl.textContent = "Güncelleme tamamlanamadı";
            messageEl.textContent =
                "Sayfa yenilendi ama yeni sürüm henüz açılamadı. Birkaç dakika sonra tekrar deneyin ya da şimdilik devam edin.";
            primaryLabel.textContent = "Tekrar dene";
            secondaryBtn.hidden = false;
        }
    }

    function show(next) {
        if (!dlg) {
            if (!doc.body) {
                return;
            }
            build();
        }
        if (mode !== next) {
            lossConfirmed = false;
            setMode(next);
        }
        open();
    }

    /* ---------- Yenile ---------- */
    function onSecondary() {
        // "Devam et": yalnızca bu oturumda bu sürüm için pencere gösterilmez.
        softDismissed = remoteBuild;
        close();
    }

    function onPrimary() {
        if (primaryBtn.disabled) {
            return;
        }
        // 1) Açık günlük formu yerele yazılır. Hatalı alan varsa kullanıcı bir kez uyarılır.
        var prep = { errors: false };
        try {
            if (global.DiyetistanReload && typeof global.DiyetistanReload.prepare === "function") {
                prep = global.DiyetistanReload.prepare() || prep;
            }
        } catch (e) {
            prep = { errors: false };
        }
        if (prep.errors && !lossConfirmed) {
            lossConfirmed = true;
            setMode("loss");
            return;
        }
        primaryBtn.disabled = true;
        primaryLabel.textContent = "Hazırlanıyor…";

        // 2) Bekleyen veri buluta gönderilmeye çalışılır; olmazsa beklenmez (veri yerelde güvende kalır).
        var go = once(function () {
            reload();
        });
        try {
            var sync = global.DiyetistanSync;
            if (sync && typeof sync.flushWait === "function") {
                sync.flushWait(FLUSH_WAIT).then(go, go);
            } else {
                go();
            }
        } catch (e) {
            go();
        }
        // Ne olursa olsun yenilemeyi engelleme.
        setTimeout(go, FLUSH_WAIT + 500);
    }

    function once(fn) {
        var done = false;
        return function () {
            if (!done) {
                done = true;
                fn();
            }
        };
    }

    function reload() {
        var to = remoteBuild;
        lsSet(ATTEMPT_KEY, JSON.stringify({ to: to, ts: Date.now() }));
        // Adres her seferinde farklı olur; böylece önbellekteki eski index.html yerine sunucudan taze sayfa istenir.
        var url = global.location.pathname + "?r=" + to + "." + Date.now() + global.location.hash;
        try {
            global.location.replace(url);
        } catch (e) {
            global.location.reload();
        }
    }

    /* ---------- Sürüm kontrolü ---------- */
    function applyRemote(build) {
        remoteBuild = build;
        if (build > local) {
            var a = readAttempt();
            if (a && a.to === build && Date.now() - a.ts < CACHE_WINDOW) {
                // Bu sürüme yenileme az önce denendi ve hâlâ eski sayfa geliyor: döngüye girmeden tek seferlik uyarı.
                if (softDismissed === build) {
                    return;
                }
                show("failed");
                return;
            }
            if (softDismissed === build) {
                softDismissed = null;
            }
            show(mode === "loss" ? "loss" : "update");
        } else {
            // Güncel (ya da sunucudaki not geride): pencere varsa kaldırılır.
            lsRemove(ATTEMPT_KEY);
            softDismissed = null;
            if (dlg && mode) {
                close();
            }
        }
    }

    function scheduleRetry() {
        if (retryTimer) {
            return;
        }
        var wait = RETRY_STEPS[Math.min(retryIndex, RETRY_STEPS.length - 1)];
        retryIndex++;
        retryTimer = setTimeout(function () {
            retryTimer = null;
            check(true);
        }, wait);
    }

    function check(force) {
        if (doc.hidden) {
            return;
        }
        var now = Date.now();
        if (checking) {
            if (now - checkStartedAt <= STUCK_AFTER) {
                return;
            }
            // Önceki istek donmuş (iPhone uygulamayı dondurmuş olabilir): iptal edilip yenisi başlatılır.
            if (currentCtrl) {
                try {
                    currentCtrl.abort();
                } catch (e) {
                    /* yok say */
                }
            }
            checking = false;
        }
        var gap = now - lastOkAt > STALE_AFTER ? MIN_GAP_STALE : MIN_GAP;
        if (!force && now - lastAttempt < gap) {
            return;
        }
        checking = true;
        lastAttempt = now;
        checkStartedAt = now;
        var seq = ++checkSeq;

        var ctrl = typeof global.AbortController === "function" ? new global.AbortController() : null;
        currentCtrl = ctrl;
        var timer = setTimeout(function () {
            if (ctrl) {
                ctrl.abort();
            }
        }, FETCH_TIMEOUT);

        var url = VERSION_URL + "?t=" + now;
        var opts = { cache: "no-store" };
        if (ctrl) {
            opts.signal = ctrl.signal;
        }
        global
            .fetch(url, opts)
            .then(function (res) {
                if (!res.ok) {
                    throw new Error("http " + res.status);
                }
                return res.json();
            })
            .then(function (data) {
                clearTimeout(timer);
                if (seq !== checkSeq) {
                    return; // eskimiş istek
                }
                var build = data && data.build;
                if (typeof build !== "number" || !isFinite(build)) {
                    throw new Error("bozuk sürüm dosyası");
                }
                checking = false;
                retryIndex = 0;
                lastOkAt = Date.now();
                lsSet(LAST_OK_KEY, String(lastOkAt));
                remoteBuild = build;
                setStatus(true);
                applyRemote(build);
            })
            .catch(function () {
                // İnternet yok / dosya okunamadı / bozuk: kullanıcıya hiçbir şey gösterilmez, sonra tekrar denenir.
                clearTimeout(timer);
                if (seq !== checkSeq) {
                    return;
                }
                checking = false;
                setStatus(false);
                scheduleRetry();
            });
    }

    /* ---------- Tetikleyiciler ---------- */
    function trigger() {
        check(false);
    }

    lastOkAt = Number(lsGet(LAST_OK_KEY)) || 0;

    /* ---------- Bayat sayfa algılama ----------
       Ana ekran kısayolu başlangıç adresi için eski index.html'i önbellekten verebilir.
       Bu cihazda daha yüksek bir sürüm daha önce açıldıysa şu anki sayfa bayattır:
       pencere göstermeden bir kez taze sayfa (?r= ekiyle) istenir. Döngüye girmemek için
       CACHE_WINDOW içinde en fazla bir kez denenir; olmazsa normal pencere akışı sürer. */
    var seen = Number(lsGet(SEEN_KEY)) || 0;
    if (local >= seen) {
        lsSet(SEEN_KEY, String(local));
        try {
            var stOld = JSON.parse(lsGet(STALE_KEY));
            if (stOld && typeof stOld.ts === "number") {
                refreshedAt = stOld.ts;
            }
        } catch (e) {
            /* yok say */
        }
        lsRemove(STALE_KEY);
    } else {
        var st0 = null;
        try {
            st0 = JSON.parse(lsGet(STALE_KEY));
        } catch (e) {
            st0 = null;
        }
        if (!(st0 && typeof st0.ts === "number" && Date.now() - st0.ts < CACHE_WINDOW)) {
            lsSet(STALE_KEY, JSON.stringify({ to: seen, ts: Date.now() }));
            try {
                global.location.replace(global.location.pathname + "?r=" + seen + "." + Date.now() + global.location.hash);
                return; // yönlendirme başladı; bu sayfada başka bir şey yapılmaz
            } catch (e) {
                /* yönlendirilemezse normal akış sürer */
            }
        }
    }
    cleanUrl();
    // Açılışta
    if (doc.readyState === "loading") {
        doc.addEventListener("DOMContentLoaded", trigger);
    } else {
        trigger();
    }
    // Arka plandan öne gelince (iPhone ana ekran dahil) ve yedekleri
    doc.addEventListener("visibilitychange", function () {
        if (doc.visibilityState === "visible") {
            trigger();
        }
    });
    global.addEventListener("pageshow", trigger);
    global.addEventListener("focus", trigger);
    // İnternet geri gelince (iPhone'da güvenilmez; asıl güvence yukarıdaki tekrar denemedir)
    global.addEventListener("online", function () {
        retryIndex = 0;
        check(true);
    });
    // Uygulama öndeyken düzenli kontrol
    setInterval(trigger, INTERVAL);
    // iPhone yedeği 1: uyku/dondurma algılayıcı. Sayfa dondurulup uyandırılınca olay gelmese bile arada büyük boşluk görülür.
    var lastTick = Date.now();
    setInterval(function () {
        var n = Date.now();
        var jump = n - lastTick;
        lastTick = n;
        if (jump > SLEEP_GAP) {
            check(true);
        }
    }, TICK);
    // iPhone yedeği 2: ekrana dokunulunca son başarılı kontrol eskiyse kontrol edilir (hiçbir yaşam döngüsü olayına bağlı değil).
    var onTouch = function () {
        if (Date.now() - lastOkAt > INTERACTION_GAP) {
            check(false);
        }
    };
    ["pointerdown", "touchstart", "keydown"].forEach(function (t) {
        doc.addEventListener(t, onTouch, { passive: true, capture: true });
    });
    setStatus(null);
})(window);
